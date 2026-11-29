/**
 * Netlify Function: analyze-flyer
 * チラシ・レシート画像を Gemini API (gemini-3.8-flash) で解析し、
 * 商品名・価格などを構造化JSONで返す。
 *
 * POST /.netlify/functions/analyze-flyer
 * Body: { "image": "<Base64 または dataURL>", "mimeType": "image/jpeg" }
 */

const GEMINI_MODEL = 'gemini-3.8-flash';
const GEMINI_ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;
const MAX_BASE64_LENGTH = 8 * 1024 * 1024; // 約6MB画像相当

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

const PROMPT = `画像（チラシまたはレシート）から店舗名と商品一覧（商品名・価格）を読み取り、以下のJSONフォーマットのみを返してください。思考プロセスや説明文は不要です。

{
  "store_name": "店舗名",
  "items": [
    { "item_name": "商品名", "price": 0 }
  ]
}

ルール:
- price は円単位の整数数値（カンマや記号不要）。
- 合計、小計、消費税、割引合計、お預り等の計算行は items に含めない。
- 有効な商品名と価格の組み合わせのみを抽出する。`;

function jsonResponse(statusCode, body) {
  return {
    statusCode,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body)
  };
}

/**
 * Gemini の出力を正規化（型崩れ・不正値の除去）
 */
function normalizeResult(raw) {
  const storeName = String(raw?.store_name ?? '').trim().slice(0, 100);
  const items = Array.isArray(raw?.items)
    ? raw.items
        .map((it) => {
          const name = String(it?.item_name || it?.product_name || '').trim().slice(0, 100);
          const price = Math.round(Number(String(it?.price ?? '').replace(/[^\d.]/g, '')));
          return {
            item_name: name,
            product_name: name,
            price: Number.isFinite(price) ? price : 0
          };
        })
        .filter((it) => it.product_name && it.price >= 1)
    : [];

  return {
    store_name: storeName,
    items
  };
}

export const handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: CORS_HEADERS, body: '' };
  }
  if (event.httpMethod !== 'POST') {
    return jsonResponse(405, { error: 'Method Not Allowed' });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return jsonResponse(500, { error: 'GEMINI_API_KEY が設定されていません' });
  }

  let payload;
  try {
    payload = JSON.parse(event.body || '{}');
  } catch {
    return jsonResponse(400, { error: 'リクエストボディが不正なJSONです' });
  }

  let { image, mimeType } = payload;
  if (!image || typeof image !== 'string') {
    return jsonResponse(400, { error: '画像データ(image)が必要です' });
  }

  // dataURL 形式 (data:image/jpeg;base64,...) にも対応
  const dataUrlMatch = image.match(/^data:([^;]+);base64,(.*)$/s);
  if (dataUrlMatch) {
    mimeType = mimeType || dataUrlMatch[1];
    image = dataUrlMatch[2];
  }
  mimeType = mimeType || 'image/jpeg';

  if (!/^image\/(jpeg|png|webp|heic|heif)$/.test(mimeType)) {
    return jsonResponse(400, { error: `未対応の画像形式です: ${mimeType}` });
  }
  if (image.length > MAX_BASE64_LENGTH) {
    return jsonResponse(413, { error: '画像サイズが大きすぎます' });
  }

  try {
    const res = await fetch(`${GEMINI_ENDPOINT}?key=${encodeURIComponent(apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              { text: PROMPT },
              { inline_data: { mime_type: mimeType, data: image } }
            ]
          }
        ],
        generationConfig: {
          thinkingConfig: {
            thinkingBudget: 0
          },
          responseMimeType: 'application/json'
        }
      })
    });

    if (!res.ok) {
      const errText = await res.text();
      console.error('Gemini API error:', res.status, errText);
      return jsonResponse(502, { error: 'AI解析に失敗しました', status: res.status });
    }

    const data = await res.json();
    const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
    if (!text) {
      return jsonResponse(502, { error: 'AIから応答がありませんでした' });
    }

    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      console.error('Invalid JSON from Gemini:', text);
      return jsonResponse(502, { error: 'AIの応答を解析できませんでした' });
    }

    return jsonResponse(200, normalizeResult(parsed));
  } catch (err) {
    console.error('analyze-flyer error:', err);
    return jsonResponse(500, { error: 'サーバーエラーが発生しました' });
  }
};

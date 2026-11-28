/**
 * Netlify Function: analyze-flyer
 * チラシ・レシート画像を Gemini API (gemini-2.5-flash) で解析し、
 * 商品名・価格などを構造化JSONで返す。
 *
 * POST /.netlify/functions/analyze-flyer
 * Body: { "image": "<Base64 または dataURL>", "mimeType": "image/jpeg" }
 */

const GEMINI_MODEL = 'gemini-2.5-flash';
const GEMINI_ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;
const MAX_BASE64_LENGTH = 8 * 1024 * 1024; // 約6MB画像相当

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

const PROMPT = `あなたは日本のスーパーマーケットのチラシ・レシートを読み取るアシスタントです。
画像が「チラシ(flyer)」か「レシート(receipt)」かを判別し、以下のJSON構造のみを返してください。説明文は不要です。

{
  "document_type": "flyer または receipt",
  "store_name": "店舗名（支店名までわかれば記載、不明なら空文字）",
  "purchase_date": "購入日（YYYY-MM-DD形式、チラシや不明なら空文字）",
  "items": [
    { "product_name": "商品名（内容量や規格がわかれば含める）", "price": 198 }
  ]
}

ルール:
- price は円単位の整数（カンマ・円記号なし）。割引がある場合は割引後の実際の価格。
- レシートの小計・合計・税・ポイント・値引き行・お預り・お釣りは items に含めない。
- 価格が読み取れない商品は除外する。
- 商品名はレシートの略称でも、わかる範囲で一般的な名称に補正する。`;

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    document_type: { type: 'STRING', enum: ['flyer', 'receipt'] },
    store_name: { type: 'STRING' },
    purchase_date: { type: 'STRING' },
    items: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          product_name: { type: 'STRING' },
          price: { type: 'INTEGER' }
        },
        required: ['product_name', 'price']
      }
    }
  },
  required: ['document_type', 'store_name', 'purchase_date', 'items']
};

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
  const docType = raw?.document_type === 'receipt' ? 'receipt' : 'flyer';
  const date = typeof raw?.purchase_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.purchase_date)
    ? raw.purchase_date
    : '';

  const items = Array.isArray(raw?.items)
    ? raw.items
        .map((it) => ({
          product_name: String(it?.product_name ?? '').trim().slice(0, 100),
          price: Math.round(Number(String(it?.price ?? '').replace(/[^\d.]/g, '')))
        }))
        .filter((it) => it.product_name && Number.isFinite(it.price) && it.price >= 1)
    : [];

  return {
    document_type: docType,
    store_name: String(raw?.store_name ?? '').trim().slice(0, 100),
    purchase_date: docType === 'receipt' ? date : '',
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
          response_mime_type: 'application/json',
          response_schema: RESPONSE_SCHEMA,
          temperature: 0.1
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

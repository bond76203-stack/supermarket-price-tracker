const TOTAL_TIMEOUT_MS = 25000; // 1回目・リトライ含めて全体で最大25秒（Netlify Functions上限26秒ギリギリまで待機）
const PER_REQUEST_TIMEOUT_MS = 25000; // 1回の fetch も最大25秒まで待機
const RETRY_DELAY_MS = 1000;

export const handler = async (event) => {
  const deadline = Date.now() + TOTAL_TIMEOUT_MS;

  // CORS プリフライト対応
  if (event.httpMethod === 'OPTIONS') {
    return {
      statusCode: 200,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Allow-Methods': 'POST, OPTIONS'
      },
      body: ''
    };
  }

  if (event.httpMethod !== 'POST') {
    return {
      statusCode: 405,
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: JSON.stringify({ error: 'Method Not Allowed' })
    };
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    console.error('Missing GEMINI_API_KEY');
    return {
      statusCode: 500,
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: JSON.stringify({ error: 'サーバー側のAPIキーが未設定です' })
    };
  }

  try {
    const body = JSON.parse(event.body || '{}');
    const imageBase64 = body.imageBase64 || body.image;
    const mimeType = body.mimeType || 'image/jpeg';

    if (!imageBase64) {
      return {
        statusCode: 400,
        headers: { 'Access-Control-Allow-Origin': '*' },
        body: JSON.stringify({ error: '画像データが提供されていません' })
      };
    }

    const cleanBase64 = imageBase64.replace(/^data:image\/\w+;base64,/, '');

    const representativeNames = [
      '卵', '牛乳', '島豆腐', '食パン', '天然水', 'お茶', 'コーラ',
      '洗濯洗剤', '食器洗剤詰替用', 'パックごはん', 'カップ麺', 'ポテトチップス',
      '歯磨き粉', 'ティッシュ', 'バタークッキー', '沖縄黒糖', 'トイレットペーパー',
      'ハンドソープ', 'とろけるチーズ', '冷凍チャーハン', 'じゅーしー', '沖縄そば', 'ポークたまご'
    ].join('、');

    const promptText = `画像（チラシまたはレシート）から店名・書類種別・購入日・商品情報を抽出し、JSONのみを高速に出力してください。説明不要。1回の解析で抽出する商品は最大20件まで。

各商品オブジェクトの項目:
- product_name: 画像に記載された具体的な商品名（例: "元気牛乳 1000ml", "豚こま切れ肉 200g"）
- standard_name: 表記ゆれを統一し、メーカー・ブランド・容量を除いた一般的な基本品名（例: "牛乳", "豚こま切れ肉"）
- needs_review: 基本品名の分類に迷う場合（略称で判別しづらい、複数の分類が考えられる等）は true、自信がある場合は false
- standard_name_candidates: 判断に迷う場合の基本品名候補の配列（最大3件。迷わない場合は空配列 []）
- price: 価格（円・半角整数）
- amount: 内容量の数値（例: 250g なら 250、1.5kg なら 1.5。記載がない場合は null）
- unit: 単位の文字列（例: "g", "kg", "個", "本", "ml", "L", "パック" など。記載がない場合は null）

内容量(amount)・単位(unit)・価格(price)の抽出ルール:
1. 「200g 298円」のように内容量と総額が書かれている場合は price: 298, amount: 200, unit: "g" として抽出する。
2. 「100gあたり 128円」のように単価表示のみの場合は price: 128, amount: 100, unit: "g" として抽出する。
3. 内容量や単位の記載がない場合は amount: null, unit: null とする。

基本品名(standard_name)の統一ルール:
1. ひらがな・カタカナ・漢字・全角/半角のゆれを揃える（例: 「ぎゅうにゅう」「ミルク」→「牛乳」、「たまご」「玉子」→「卵」）。
2. メーカー・ブランド名や容量を除いた一般的な基本品名にまとめる（例: 「元気牛乳」「おいしい牛乳」→「牛乳」）。
3. 次の代表品名に該当する場合は優先してその表記に揃える: ${representativeNames}

出力JSON形式:
{"store_name":"店名","document_type":"receiptまたはflyer","purchase_date":"YYYY-MM-DDまたは空文字","items":[{"product_name":"元気牛乳 1000ml","standard_name":"牛乳","needs_review":false,"standard_name_candidates":[],"price":198,"amount":1000,"unit":"ml"}]}`;

    const requestBody = {
      contents: [
        {
          parts: [
            { text: promptText },
            {
              inlineData: {
                mimeType: mimeType,
                data: cleanBase64
              }
            }
          ]
        }
      ],
      generationConfig: {
        thinkingConfig: {
          thinkingBudget: 0
        },
        responseMimeType: 'application/json',
        temperature: 0,
        maxOutputTokens: 4096
      }
    };

    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key=${apiKey}`;

    const callGemini = async () => {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        const timeoutErr = new Error('Gemini API total timeout exceeded');
        timeoutErr.name = 'AbortError';
        throw timeoutErr;
      }

      const timeoutMs = Math.min(PER_REQUEST_TIMEOUT_MS, remainingMs);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(requestBody),
          signal: controller.signal
        });
        const rawText = await res.text();
        return { ok: res.ok, status: res.status, rawText };
      } finally {
        clearTimeout(timer);
      }
    };

    let response = await callGemini();
    let retried = false;

    // 503 の場合のみ、全体タイムアウトに余裕があれば 1000ms 待機して1回だけ再試行する
    if (response.status === 503) {
      const remainingBeforeRetry = deadline - Date.now();
      if (remainingBeforeRetry > RETRY_DELAY_MS + 1000) {
        console.warn('Gemini API returned 503. Retrying once after 1000ms...');
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
        response = await callGemini();
        retried = true;
      }
    }

    if (!response.ok) {
      console.error(`Gemini API error: ${response.status} ${response.rawText}`);
      const errorMessage =
        response.status === 503 || retried
          ? 'AIサーバーが混み合っています。少し待ってから再度お試しください（503）'
          : `Gemini APIエラー: ${response.status}`;
      return {
        statusCode: response.status,
        headers: {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*'
        },
        body: JSON.stringify({ error: errorMessage })
      };
    }

    const data = JSON.parse(response.rawText);
    const candidate = data.candidates?.[0]?.content?.parts?.[0]?.text;

    if (!candidate) {
      return {
        statusCode: 500,
        headers: {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*'
        },
        body: JSON.stringify({ error: 'AIから有効な応答が得られませんでした' })
      };
    }

    const parsedResult = JSON.parse(candidate);
    const normalizedItems = Array.isArray(parsedResult.items)
      ? parsedResult.items.slice(0, 20).map((item) => {
          const productName = String(item?.product_name ?? item?.item_name ?? '').trim();
          const standardName = String(item?.standard_name ?? '').trim();
          const rawCandidates = Array.isArray(item?.standard_name_candidates)
            ? item.standard_name_candidates
            : [];
          const candidates = rawCandidates
            .map((c) => String(c ?? '').trim())
            .filter(Boolean)
            .slice(0, 3);
          const needsReview = Boolean(item?.needs_review) || !standardName;

          let amount = null;
          if (item?.amount !== null && item?.amount !== undefined && String(item.amount).trim() !== '') {
            const parsedAmount = Number(String(item.amount).normalize('NFKC').trim());
            if (Number.isFinite(parsedAmount) && parsedAmount > 0) {
              amount = parsedAmount;
            }
          }

          let unit = null;
          if (item?.unit !== null && item?.unit !== undefined) {
            const trimmedUnit = String(item.unit).trim();
            if (trimmedUnit) {
              unit = trimmedUnit;
            }
          }

          return {
            product_name: productName,
            standard_name: standardName,
            needs_review: needsReview,
            standard_name_candidates: needsReview ? candidates : [],
            price: item?.price ?? '',
            amount,
            unit
          };
        })
      : [];

    const responsePayload = {
      store_name: String(parsedResult.store_name ?? '').trim(),
      document_type:
        parsedResult.document_type === 'receipt' || parsedResult.document_type === 'flyer'
          ? parsedResult.document_type
          : 'flyer',
      purchase_date: String(parsedResult.purchase_date ?? '').trim(),
      items: normalizedItems
    };

    return {
      statusCode: 200,
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*'
      },
      body: JSON.stringify(responsePayload)
    };
  } catch (err) {
    if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
      console.error('Gemini API request timed out:', err);
      return {
        statusCode: 504,
        headers: {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*'
        },
        body: JSON.stringify({
          error: 'AIの解析がタイムアウトしました。少し時間をおいて再度お試しください'
        })
      };
    }

    console.error('Handler execution error:', err);
    return {
      statusCode: 500,
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*'
      },
      body: JSON.stringify({ error: `解析処理エラー: ${err.message}` })
    };
  }
};

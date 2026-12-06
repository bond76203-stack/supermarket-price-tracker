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

    const promptText = `画像から店名と商品名・価格(円・半角整数)を抽出してください。1回の解析で抽出する商品は最大20件までとし、簡潔なJSONのみを高速に出力してください。説明不要:
{"store_name":"店名","items":[{"item_name":"商品名","price":198}]}`;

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
        maxOutputTokens: 2048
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

    return {
      statusCode: 200,
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*'
      },
      body: JSON.stringify(parsedResult)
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

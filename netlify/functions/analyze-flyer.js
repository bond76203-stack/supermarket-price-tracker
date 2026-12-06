export const handler = async (event) => {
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

    const promptText = `レシートまたはチラシ画像から店名、商品名、価格（円単位の半角数値）を読み取り、以下のJSON形式のみを出力してください。余計な解説やマークダウン記法は一切含めないでください。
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
        responseMimeType: 'application/json',
        temperature: 0.1,
        maxOutputTokens: 2048
      }
    };

    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key=${apiKey}`;

    const callGemini = () =>
      fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody)
      });

    let response = await callGemini();
    let retried = false;

    // 503 の場合のみ、1000ms 待機して1回だけ再試行する
    if (response.status === 503) {
      console.warn('Gemini API returned 503. Retrying once after 1000ms...');
      await new Promise((resolve) => setTimeout(resolve, 1000));
      response = await callGemini();
      retried = true;
    }

    if (!response.ok) {
      const errText = await response.text();
      console.error(`Gemini API error: ${response.status} ${errText}`);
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

    const data = await response.json();
    const candidate = data.candidates?.[0]?.content?.parts?.[0]?.text;

    if (!candidate) {
      return {
        statusCode: 500,
        headers: { 'Access-Control-Allow-Origin': '*' },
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
    console.error('Handler execution error:', err);
    return {
      statusCode: 500,
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: JSON.stringify({ error: `解析処理エラー: ${err.message}` })
    };
  }
};

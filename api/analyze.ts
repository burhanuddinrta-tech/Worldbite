type ApiRequest = {
  method?: string;
  body?: { image?: unknown };
};
type ApiResponse = {
  status: (code: number) => ApiResponse;
  json: (value: unknown) => void;
  setHeader: (name: string, value: string) => void;
  end: () => void;
};

function sendJson(res: ApiResponse, status: number, body: unknown) {
  return res.status(status).json(body);
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept');

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Use POST for image analysis.' });

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return sendJson(res, 503, {
      error: 'Snap AI is not configured yet. Add GEMINI_API_KEY to the WorldBite Vercel Production environment variables and redeploy.'
    });
  }

  const image = req.body?.image;
  if (typeof image !== 'string') {
    return sendJson(res, 400, { error: 'Please send a food photo as an image.' });
  }

  const match = image.match(/^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return sendJson(res, 400, { error: 'Please send a JPG, PNG or WebP food photo.' });
  if (image.length > 4_200_000) return sendJson(res, 413, { error: 'The prepared photo is too large. Please choose a smaller image.' });

  const mimeType = match[1] === 'jpg' ? 'image/jpeg' : `image/${match[1]}`;
  const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

  try {
    const upstream = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{
            role: 'user',
            parts: [
              { text: 'Identify the main prepared food or drink in this photo. Estimate calories per 100 grams and a typical portion weight in grams. Return ONLY valid JSON with exactly these keys: name (string), region (string), kcalPer100g (number), portionGrams (number). Do not use markdown fences. If the image is not food, return JSON with name "Unrecognized food", region "Everywhere", kcalPer100g 0, portionGrams 150.' },
              { inline_data: { mime_type: mimeType, data: match[2] } }
            ]
          }],
          generationConfig: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: 'OBJECT',
              properties: {
                name: { type: 'STRING' },
                region: { type: 'STRING' },
                kcalPer100g: { type: 'NUMBER' },
                portionGrams: { type: 'NUMBER' }
              },
              required: ['name', 'region', 'kcalPer100g', 'portionGrams']
            },
            temperature: 0.2
          }
        }),
        signal: AbortSignal.timeout(28000)
      }
    );

    const payload = await upstream.json().catch(() => null) as any;
    if (!upstream.ok) {
      const message = payload?.error?.message;
      console.error('Gemini Snap API error:', upstream.status, message || 'Unknown upstream error');
      if (upstream.status === 429) return sendJson(res, 429, { error: 'Snap AI is busy or the Gemini API quota has been reached. Please try again later.' });
      if (upstream.status === 400 || upstream.status === 404) return sendJson(res, 502, { error: 'Gemini could not process this photo. Check the Gemini model setting and try again.' });
      if (upstream.status === 401 || upstream.status === 403) return sendJson(res, 503, { error: 'The Gemini API key is invalid or does not have access. Check GEMINI_API_KEY in WorldBite Vercel settings.' });
      return sendJson(res, 502, { error: 'Gemini could not analyze this photo right now. Please try again.' });
    }

    const text = payload?.candidates?.[0]?.content?.parts
      ?.map((part: any) => typeof part.text === 'string' ? part.text : '')
      .join('')
      .trim();
    if (!text) return sendJson(res, 502, { error: 'Gemini returned no food analysis. Please try a clearer photo.' });

    let result: any;
    try {
      result = JSON.parse(text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim());
    } catch {
      console.error('Gemini Snap response was not valid JSON:', text.slice(0, 300));
      return sendJson(res, 502, { error: 'Gemini returned an unreadable food analysis. Please try again.' });
    }

    const name = typeof result.name === 'string' ? result.name.trim() : '';
    const kcalPer100g = Number(result.kcalPer100g);
    const portionGrams = Number(result.portionGrams);
    if (!name || !Number.isFinite(kcalPer100g) || kcalPer100g <= 0 || kcalPer100g > 1000 ||
        !Number.isFinite(portionGrams) || portionGrams <= 0 || portionGrams > 3000) {
      return sendJson(res, 422, { error: 'The photo did not produce a reliable food estimate. Try a clearer photo with the food visible.' });
    }

    return sendJson(res, 200, {
      name,
      region: typeof result.region === 'string' && result.region.trim() ? result.region.trim() : 'Everywhere',
      kcalPer100g: Math.round(kcalPer100g),
      portionGrams: Math.round(portionGrams)
    });
  } catch (error) {
    console.error('WorldBite Gemini Snap request failed:', error);
    return sendJson(res, 502, { error: 'Could not reach Gemini Snap AI. Please try again shortly.' });
  }
}

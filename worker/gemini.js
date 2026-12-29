const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

function thinkingConfig(model) {
  return /^gemini-2\.5-flash(?:-lite)?$/.test(model) ? { thinkingConfig: { thinkingBudget: 0 } } : {};
}

async function generateText(prompt, asJson, { key, model = DEFAULT_GEMINI_MODEL }) {
  if (!/^gemini-[\w.-]+$/.test(model)) throw new Error('Invalid Gemini model');
  const generationConfig = { temperature: asJson ? 0.2 : 0.7, maxOutputTokens: 4096, ...thinkingConfig(model) };
  if (asJson) generationConfig.responseMimeType = 'application/json';
  const response = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    signal: AbortSignal.timeout(30000),
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig }),
  });
  if (!response.ok) {
    const error = new Error('Gemini returned HTTP ' + response.status);
    error.status = response.status;
    if (response.status === 429) {
      const data = await response.json().catch(() => ({}));
      const retry = data.error?.details?.find(d => typeof d.retryDelay === 'string')?.retryDelay;
      const seconds = /^(\d+)(?:\.\d+)?s$/.exec(retry || '')?.[1] ?? response.headers.get('retry-after');
      error.retrySeconds = seconds && Number.isFinite(Number(seconds)) ? Math.max(1, Math.ceil(Number(seconds))) : 12;
    }
    throw error;
  }
  const candidate = (await response.json()).candidates?.[0];
  const text = candidate?.content?.parts?.filter(part => !part.thought).map(part => part.text || '').join('').trim();
  if (!text || (candidate.finishReason && candidate.finishReason !== 'STOP')) throw new Error('Gemini did not return a complete answer');
  return text;
}

module.exports = { DEFAULT_GEMINI_MODEL, thinkingConfig, generateText };

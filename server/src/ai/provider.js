// Pluggable LLM provider. Set AI_PROVIDER to anthropic | openai | ollama | none.
// "none" (the default) uses the built-in template decomposer, so the app works without a key.
import { AppError } from '../engine/errors.js';

const DEFAULT_MODELS = {
  anthropic: 'claude-sonnet-4-5',
  openai: 'gpt-4o-mini',
  ollama: 'llama3.1',
};

export function aiConfig() {
  const provider = (process.env.AI_PROVIDER || 'none').toLowerCase();
  return {
    provider,
    model: process.env.AI_MODEL || DEFAULT_MODELS[provider] || null,
    apiKey: process.env.AI_API_KEY || '',
    ollamaUrl: (process.env.OLLAMA_URL || 'http://localhost:11434').replace(/\/$/, ''),
    timeoutMs: Number(process.env.AI_TIMEOUT_MS || 90000),
    // Ollama's default context (2048 tokens) is too small for a workspace snapshot.
    ollamaCtx: Number(process.env.OLLAMA_NUM_CTX || 16384),
  };
}

export function aiStatus() {
  const c = aiConfig();
  const needsKey = c.provider === 'anthropic' || c.provider === 'openai';
  return {
    provider: c.provider,
    model: c.model,
    ready: c.provider === 'none' || c.provider === 'ollama' || (needsKey && Boolean(c.apiKey)),
    mode: c.provider === 'none' ? 'template' : 'llm',
  };
}

/** Pull the first JSON object out of a model reply (tolerates code fences and chatter). */
export function extractJson(text) {
  const cleaned = String(text).replace(/```(?:json)?/gi, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end <= start) throw new AppError(502, 'ai_bad_output', 'the AI reply had no JSON object');
  try {
    return JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    throw new AppError(502, 'ai_bad_output', 'the AI reply was not valid JSON');
  }
}

async function post(url, headers, body, timeoutMs) {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new AppError(
      502,
      'ai_unreachable',
      `could not reach the AI provider: ${err.cause?.code || err.name || err.message}`,
    );
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = data?.error?.message || data?.error || `HTTP ${res.status}`;
    throw new AppError(502, 'ai_error', `AI provider error: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`);
  }
  return data;
}

/** Ask the configured model for a JSON object. */
export function completeJson({ system, prompt }) {
  return completeJsonChat({ system, messages: [{ role: 'user', content: prompt }] });
}

/** Same, for a conversation: messages are [{ role: 'user' | 'assistant', content }], oldest first. */
export async function completeJsonChat({ system, messages, maxTokens = 4096 }) {
  const c = aiConfig();
  if (c.provider === 'anthropic') {
    if (!c.apiKey) throw new AppError(400, 'ai_not_configured', 'set AI_API_KEY in server/.env');
    const data = await post(
      'https://api.anthropic.com/v1/messages',
      { 'x-api-key': c.apiKey, 'anthropic-version': '2023-06-01' },
      { model: c.model, max_tokens: maxTokens, system, messages },
      c.timeoutMs,
    );
    return extractJson((data.content || []).map((b) => b.text || '').join(''));
  }
  if (c.provider === 'openai') {
    if (!c.apiKey) throw new AppError(400, 'ai_not_configured', 'set AI_API_KEY in server/.env');
    const data = await post(
      'https://api.openai.com/v1/chat/completions',
      { authorization: `Bearer ${c.apiKey}` },
      { model: c.model, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: system }, ...messages] },
      c.timeoutMs,
    );
    return extractJson(data.choices?.[0]?.message?.content ?? '');
  }
  if (c.provider === 'ollama') {
    let data;
    try {
      data = await post(
        `${c.ollamaUrl}/api/chat`,
        {},
        { model: c.model, stream: false, format: 'json', options: { num_ctx: c.ollamaCtx }, messages: [{ role: 'system', content: system }, ...messages] },
        c.timeoutMs,
      );
    } catch (err) {
      if (err.code === 'ai_unreachable') {
        err.message = `Ollama is not running at ${c.ollamaUrl}. Start the Ollama app, then try again.`;
      } else if (/not found/i.test(err.message)) {
        err.message = `Ollama does not have the model "${c.model}". Run: ollama pull ${c.model}`;
      }
      throw err;
    }
    return extractJson(data.message?.content ?? '');
  }
  throw new AppError(400, 'ai_not_configured', `unknown AI_PROVIDER "${c.provider}"`);
}

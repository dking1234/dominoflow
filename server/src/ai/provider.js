// Pluggable LLM provider. Set AI_PROVIDER to anthropic | openai | openrouter | nvidia | groq | ollama | none.
// "none" (the default) uses the built-in template decomposer, so the app works without a key.
// openrouter / nvidia / groq (and anything else with AI_BASE_URL) speak the OpenAI chat API.
import { AppError } from '../engine/errors.js';
import { ensureOllama, keepAlive, ollamaHealth } from './ollama.js';

const DEFAULT_MODELS = {
  anthropic: 'claude-sonnet-4-5',
  openai: 'gpt-4o-mini',
  openrouter: 'openrouter/free', // OpenRouter picks an available free model
  nvidia: 'meta/llama-3.3-70b-instruct',
  groq: 'llama-3.3-70b-versatile',
  ollama: 'llama3.1',
};
// OpenAI-compatible services and their endpoints (AI_BASE_URL overrides).
export const COMPAT_URLS = {
  openai: 'https://api.openai.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  nvidia: 'https://integrate.api.nvidia.com/v1',
  groq: 'https://api.groq.com/openai/v1',
};
export const isCompat = (provider) => provider in COMPAT_URLS || provider === 'compatible';

export function aiConfig({ fallback = false } = {}) {
  const v = (name) => (fallback ? process.env[`AI_FALLBACK_${name}`] : process.env[`AI_${name}`]);
  const provider = (v('PROVIDER') || (fallback ? '' : 'none')).toLowerCase();
  return {
    provider,
    model: v('MODEL') || DEFAULT_MODELS[provider] || null,
    apiKey: v('API_KEY') || '',
    baseUrl: (v('BASE_URL') || COMPAT_URLS[provider] || '').replace(/\/$/, ''),
    ollamaUrl: (process.env.OLLAMA_URL || 'http://localhost:11434').replace(/\/$/, ''),
    timeoutMs: Number(process.env.AI_TIMEOUT_MS || 90000),
    // Ollama's default context (2048 tokens) is too small for a workspace snapshot.
    ollamaCtx: Number(process.env.OLLAMA_NUM_CTX || 16384),
    // Reasoning models (qwen3, deepseek-r1…) think out loud before answering, which is slow on a laptop.
    // Off by default; OLLAMA_THINK=true turns it back on.
    ollamaThink: /^(1|true|yes|on)$/i.test(process.env.OLLAMA_THINK || ''),
  };
}

export function aiStatus() {
  const c = aiConfig();
  const needsKey = c.provider === 'anthropic' || isCompat(c.provider);
  return {
    provider: c.provider,
    model: c.model,
    ready: c.provider === 'none' || c.provider === 'ollama' || (needsKey && Boolean(c.apiKey)),
    mode: c.provider === 'none' ? 'template' : 'llm',
  };
}

/** Pull the first JSON object out of a model reply (tolerates code fences and chatter). */
export function extractJson(text) {
  // Reasoning models (Qwen3, DeepSeek R1…) may think out loud first; drop that part.
  const cleaned = String(text)
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^[\s\S]*<\/think>/i, '')
    .replace(/```(?:json)?/gi, '');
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
export async function completeJsonChat({ system, messages, maxTokens = 4096, json = true }) {
  try {
    return await completeWith(aiConfig(), { system, messages, maxTokens, json });
  } catch (err) {
    // A second provider (for example a hosted free model) takes over when the main one is down.
    const fb = aiConfig({ fallback: true });
    if (!fb.provider || fb.provider === 'none' || err.code === 'ai_bad_output') throw err;
    try {
      return await completeWith(fb, { system, messages, maxTokens, json });
    } catch (err2) {
      throw new AppError(502, err2.code || 'ai_error', `${err.message}; the fallback (${fb.provider}) also failed: ${err2.message}`);
    }
  }
}

const finish = (text, json) => {
  if (json) return extractJson(text);
  // Plain text: drop any thinking a reasoning model wrote first.
  return String(text).replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*<\/think>/i, '').trim();
};

/** Plain-text answer (for outlines and other non-JSON output). */
export function completeText({ system, prompt, maxTokens = 3000 }) {
  return completeJsonChat({ system, messages: [{ role: 'user', content: prompt }], maxTokens, json: false });
}

async function completeWith(c, { system, messages, maxTokens, json = true }) {
  if (c.provider === 'anthropic') {
    if (!c.apiKey) throw new AppError(400, 'ai_not_configured', 'set AI_API_KEY in server/.env');
    const data = await post(
      'https://api.anthropic.com/v1/messages',
      { 'x-api-key': c.apiKey, 'anthropic-version': '2023-06-01' },
      { model: c.model, max_tokens: maxTokens, system, messages },
      c.timeoutMs,
    );
    return finish((data.content || []).map((b) => b.text || '').join(''), json);
  }
  if (isCompat(c.provider)) {
    if (!c.apiKey) throw new AppError(400, 'ai_not_configured', 'set AI_API_KEY in server/.env');
    if (!c.baseUrl) throw new AppError(400, 'ai_not_configured', 'set AI_BASE_URL in server/.env');
    const headers = {
      authorization: `Bearer ${c.apiKey}`,
      ...(c.provider === 'openrouter' ? { 'HTTP-Referer': 'https://dominoflow.local', 'X-Title': 'DominoFlow' } : {}),
    };
    const body = { model: c.model, max_tokens: maxTokens, messages: [{ role: 'system', content: system }, ...messages] };
    let data;
    try {
      data = await post(`${c.baseUrl}/chat/completions`, headers, json ? { ...body, response_format: { type: 'json_object' } } : body, c.timeoutMs);
    } catch (err) {
      // Not every hosted model accepts JSON mode; ask again without it (the prompt still asks for JSON).
      if (!/response_format|json_object|json mode|not supported|unsupported|400/i.test(err.message)) throw err;
      data = await post(`${c.baseUrl}/chat/completions`, headers, body, c.timeoutMs);
    }
    return finish(data.choices?.[0]?.message?.content ?? '', json);
  }
  if (c.provider === 'ollama') {
    let data;
    try {
      const body = { model: c.model, stream: false, ...(json ? { format: 'json' } : {}), keep_alive: keepAlive(), options: { num_ctx: c.ollamaCtx, num_predict: maxTokens, temperature: Number(process.env.AI_TEMPERATURE || 0.4), repeat_penalty: 1.15 }, messages: [{ role: 'system', content: system }, ...messages] };
      const send = () => post(`${c.ollamaUrl}/api/chat`, {}, { ...body, think: c.ollamaThink }, c.timeoutMs);
      try {
        try {
          data = await send();
        } catch (err) {
          if (err.code !== 'ai_unreachable') throw err;
          // Not running: start it and try once more.
          const h = await ensureOllama();
          if (!h.running) throw err;
          data = await send();
        }
      } catch (err) {
        // Models without a thinking mode (llama3…) reject the "think" option on some Ollama versions.
        if (!/think/i.test(err.message)) throw err;
        data = await post(`${c.ollamaUrl}/api/chat`, {}, body, c.timeoutMs);
      }
    } catch (err) {
      if (err.code === 'ai_unreachable') {
        err.message = `Ollama is not running at ${c.ollamaUrl}. Start the Ollama app, then try again.`;
      } else if (/not found/i.test(err.message)) {
        err.message = `Ollama does not have the model "${c.model}". Run: ollama pull ${c.model}`;
      }
      throw err;
    }
    return finish(data.message?.content ?? '', json);
  }
  throw new AppError(400, 'ai_not_configured', `unknown AI_PROVIDER "${c.provider}"`);
}

/** Is the AI actually usable right now (not just configured)? Starts Ollama when it isn't running. */
export async function aiHealth() {
  const st = aiStatus();
  if (st.mode !== 'llm') return { ...st, available: false, detail: null };
  if (!st.ready) return { ...st, available: false, detail: 'AI_API_KEY is not set in server/.env' };
  if (st.provider === 'ollama') {
    const cached = await ollamaHealth();
    const h = cached.running ? cached : await ensureOllama();
    const fallback = aiConfig({ fallback: true }).provider || null;
    const local = h.running && h.ok;
    return { ...st, available: local || Boolean(fallback), local, detail: local ? h.detail : fallback ? `${h.detail}; answering with ${fallback} meanwhile` : h.detail, fallback };
  }
  return { ...st, available: true, detail: null, fallback: aiConfig({ fallback: true }).provider || null };
}

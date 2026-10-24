// Embeddings for Domino Brain. EMBED_PROVIDER = ollama | openai | nvidia | openrouter | compatible | none.
// Default: Ollama's nomic-embed-text when AI_PROVIDER is ollama, otherwise none (the brain then
// searches by keywords only, which still works, just less cleverly).
import { AppError } from '../engine/errors.js';
import { COMPAT_URLS } from '../ai/provider.js';
import { ensureOllama } from '../ai/ollama.js';

const DEFAULT_MODELS = { ollama: 'nomic-embed-text', openai: 'text-embedding-3-small', nvidia: 'nvidia/nv-embedqa-e5-v5' };

export function embedConfig() {
  const ai = (process.env.AI_PROVIDER || 'none').toLowerCase();
  const provider = (process.env.EMBED_PROVIDER || (ai === 'ollama' ? 'ollama' : 'none')).toLowerCase();
  return {
    provider,
    model: process.env.EMBED_MODEL || DEFAULT_MODELS[provider] || null,
    apiKey: process.env.EMBED_API_KEY || process.env.AI_API_KEY || '',
    baseUrl: (process.env.EMBED_BASE_URL || COMPAT_URLS[provider] || process.env.AI_BASE_URL || '').replace(/\/$/, ''),
    ollamaUrl: (process.env.OLLAMA_URL || 'http://localhost:11434').replace(/\/$/, ''),
    timeoutMs: Number(process.env.EMBED_TIMEOUT_MS || 60000),
    batch: Number(process.env.EMBED_BATCH || 32),
  };
}

let override = null;
/** Tests plug in their own embedder: fn(texts, kind) => number[][]. Pass null to reset. */
export function setEmbedder(fn, model = 'test') {
  override = fn ? { fn, model } : null;
}

/** The model name stored with each vector (a different model means re-embedding). */
export function embedModel() {
  if (override) return override.model;
  const c = embedConfig();
  return c.provider === 'none' ? null : `${c.provider}:${c.model}`;
}

// nomic-embed-text and e5 models expect a task prefix.
function prefixed(model, texts, kind) {
  if (/nomic/i.test(model)) return texts.map((t) => `${kind === 'query' ? 'search_query' : 'search_document'}: ${t}`);
  if (/e5/i.test(model)) return texts.map((t) => `${kind === 'query' ? 'query' : 'passage'}: ${t}`);
  return texts;
}

async function post(url, headers, body, timeoutMs) {
  let res;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    throw new AppError(502, 'embed_unreachable', `could not reach the embedding model: ${err.cause?.code || err.name}`);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = data?.error?.message || data?.error || `HTTP ${res.status}`;
    throw new AppError(502, 'embed_error', `embedding error: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`);
  }
  return data;
}

/** Normalised vectors (unit length), so cosine similarity is a plain dot product. */
export function normalise(v) {
  const out = Float32Array.from(v);
  let n = 0;
  for (let i = 0; i < out.length; i++) n += out[i] * out[i];
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < out.length; i++) out[i] /= n;
  return out;
}

/** Embed texts. kind = 'doc' | 'query'. Returns Float32Array[] (normalised), or null when no model is set. */
export async function embedTexts(texts, kind = 'doc') {
  if (!texts.length) return [];
  if (override) return (await override.fn(texts, kind)).map(normalise);
  const c = embedConfig();
  if (c.provider === 'none') return null;
  const out = [];
  const timeout = kind === 'query' ? Math.min(c.timeoutMs, 15000) : c.timeoutMs;
  for (let i = 0; i < texts.length; i += c.batch) {
    const part = prefixed(c.model, texts.slice(i, i + c.batch), kind);
    let vecs;
    if (c.provider === 'ollama') {
      try {
        const call = () => post(`${c.ollamaUrl}/api/embed`, {}, { model: c.model, input: part, truncate: true, keep_alive: process.env.OLLAMA_KEEP_ALIVE || '30m' }, timeout);
        let data;
        try {
          data = await call();
        } catch (err) {
          if (err.code !== 'embed_unreachable' || !(await ensureOllama()).running) throw err;
          data = await call();
        }
        vecs = data.embeddings;
      } catch (err) {
        if (err.code === 'embed_unreachable') err.message = `Ollama is not running at ${c.ollamaUrl}`;
        else if (/not found/i.test(err.message)) err.message = `Ollama does not have "${c.model}". Run: ollama pull ${c.model}`;
        throw err;
      }
    } else {
      if (!c.apiKey) throw new AppError(400, 'embed_not_configured', 'set EMBED_API_KEY (or AI_API_KEY) in server/.env');
      if (!c.baseUrl) throw new AppError(400, 'embed_not_configured', 'set EMBED_BASE_URL in server/.env');
      const extra = c.provider === 'nvidia' ? { input_type: kind === 'query' ? 'query' : 'passage', truncate: 'END' } : {};
      const data = await post(`${c.baseUrl}/embeddings`, { authorization: `Bearer ${c.apiKey}` }, { model: c.model, input: part, ...extra }, timeout);
      vecs = (data.data || []).sort((a, b) => a.index - b.index).map((d) => d.embedding);
    }
    if (!Array.isArray(vecs) || vecs.length !== part.length) throw new AppError(502, 'embed_bad_output', 'the embedding model returned the wrong number of vectors');
    out.push(...vecs.map(normalise));
  }
  return out;
}

export const toBytes = (vec) => Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
export const fromBytes = (buf) => new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));

/** Doctor check: can the embedding model be reached? */
export async function checkEmbeddings() {
  const c = embedConfig();
  if (c.provider === 'none') {
    return { level: 'info', label: 'Domino Brain: keyword search', note: 'set EMBED_PROVIDER=ollama (and run: ollama pull nomic-embed-text) to also search by meaning' };
  }
  try {
    const [v] = await embedTexts(['DominoFlow memory check'], 'query');
    return { level: 'pass', label: `Domino Brain: ${c.provider} ${c.model}`, note: `${v.length}-dimension embeddings, searches by meaning and keywords` };
  } catch (err) {
    return { level: 'warn', label: `Domino Brain embeddings (${c.provider} ${c.model})`, note: `${err.message}. Memory still works with keyword search.` };
  }
}

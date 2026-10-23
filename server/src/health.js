// Connectivity checks shared by GET /health and `npm run doctor`.
import { pool } from './db/pool.js';
import { isCompat, aiConfig } from './ai/provider.js';
import { describeDbError } from './db/migrator.js';

const ms = (t0) => Math.round(performance.now() - t0);

export async function checkDb() {
  const t0 = performance.now();
  try {
    const { rows } = await pool.query('SELECT max(name) AS latest FROM schema_migrations');
    return { ok: true, latencyMs: ms(t0), latestMigration: rows[0]?.latest ?? null };
  } catch (err) {
    return { ok: false, latencyMs: ms(t0), error: describeDbError(err) };
  }
}

/** Can the configured AI provider be reached (and, for Ollama, is the model pulled)? */
export async function checkAi({ timeoutMs = 4000 } = {}) {
  const c = aiConfig();
  const base = { provider: c.provider, model: c.model };
  if (c.provider === 'none') return { ...base, ok: true, note: 'template mode, no AI provider needed' };
  if (c.provider === 'anthropic' || isCompat(c.provider)) {
    if (!c.apiKey) return { ...base, ok: false, error: 'AI_API_KEY is not set in server/.env' };
    const url = c.provider === 'anthropic' ? 'https://api.anthropic.com/v1/models' : `${c.baseUrl}/models`;
    const headers =
      c.provider === 'anthropic'
        ? { 'x-api-key': c.apiKey, 'anthropic-version': '2023-06-01' }
        : { authorization: `Bearer ${c.apiKey}` };
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
      if (res.status === 401) return { ...base, ok: false, error: 'the API key was rejected' };
      return { ...base, ok: res.ok, error: res.ok ? undefined : `HTTP ${res.status}` };
    } catch (err) {
      return { ...base, ok: false, error: `cannot reach ${new URL(url).host}: ${err.cause?.code || err.name}` };
    }
  }
  if (c.provider === 'ollama') {
    try {
      const res = await fetch(`${c.ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(timeoutMs) });
      const data = await res.json();
      const names = (data.models || []).map((m) => m.name);
      const want = c.model.includes(':') ? c.model : `${c.model}:latest`;
      const pulled = names.includes(want) || names.includes(c.model);
      return {
        ...base,
        url: c.ollamaUrl,
        ok: pulled,
        error: pulled ? undefined : `model "${c.model}" is not pulled; run: ollama pull ${c.model}`,
        available: names,
        models: (data.models || []).map((m) => ({ name: m.name, sizeGb: Math.round((m.size / 1e9) * 10) / 10, params: m.details?.parameter_size ?? null })),
      };
    } catch (err) {
      return { ...base, url: c.ollamaUrl, ok: false, error: `Ollama is not reachable at ${c.ollamaUrl} (${err.cause?.code || err.name}); start it with: ollama serve` };
    }
  }
  return { ...base, ok: false, error: `unknown AI_PROVIDER "${c.provider}"` };
}

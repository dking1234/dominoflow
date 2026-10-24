// Keep the local AI available: find Ollama, start it when it isn't running, keep the model loaded,
// and report plainly when something is missing (not running, model not pulled).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { aiConfig } from './provider.js';

const KEEP_ALIVE = () => process.env.OLLAMA_KEEP_ALIVE || '30m';
const autostartOn = () => process.env.OLLAMA_AUTOSTART !== 'false';
const isLocal = (url) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?/i.test(url);

let cache = { at: 0, value: null };
let starting = null;
let lastStartAttempt = 0;

/** Where the ollama program is: OLLAMA_BIN, the usual install folders, or just "ollama" on the PATH. */
export function ollamaBinary() {
  if (process.env.OLLAMA_BIN) return process.env.OLLAMA_BIN;
  const candidates = [
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Ollama', 'ollama.exe'),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Ollama', 'ollama.exe'),
    '/usr/local/bin/ollama',
    '/opt/homebrew/bin/ollama',
    '/usr/bin/ollama',
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p)) ?? 'ollama';
}

const wantName = (model) => (model.includes(':') ? model : `${model}:latest`);

/** Is Ollama answering, and does it have the models we use? Cached for 15 s. */
export async function ollamaHealth({ force = false, timeoutMs = 2500 } = {}) {
  if (!force && cache.value && Date.now() - cache.at < 15_000) return cache.value;
  const c = aiConfig();
  let value;
  try {
    const res = await fetch(`${c.ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(timeoutMs) });
    const names = ((await res.json()).models || []).map((m) => m.name);
    const has = (m) => names.includes(wantName(m)) || names.includes(m);
    const chat = c.model;
    const embed = process.env.EMBED_MODEL || 'nomic-embed-text';
    const missing = [chat, ...(process.env.EMBED_PROVIDER && process.env.EMBED_PROVIDER !== 'ollama' ? [] : [embed])].filter((m) => !has(m));
    value = {
      running: true,
      models: names,
      missing,
      ok: !missing.includes(chat),
      detail: missing.length ? `missing model${missing.length > 1 ? 's' : ''}: ${missing.join(', ')} (run: ${missing.map((m) => `ollama pull ${m}`).join(' && ')})` : null,
    };
  } catch (err) {
    value = { running: false, models: [], missing: [], ok: false, detail: `Ollama is not running at ${c.ollamaUrl} (${err.cause?.code || err.name})` };
  }
  cache = { at: Date.now(), value };
  return value;
}

/** Start `ollama serve` in the background (detached, survives API restarts) and wait until it answers. */
export async function ensureOllama({ waitMs = 20_000 } = {}) {
  const c = aiConfig();
  if (c.provider !== 'ollama' && (process.env.EMBED_PROVIDER || 'ollama') !== 'ollama') return { running: false, detail: 'Ollama is not used' };
  let h = await ollamaHealth({ force: true });
  if (h.running) return h;
  if (!autostartOn() || !isLocal(c.ollamaUrl)) return h;
  if (starting) return starting;
  if (Date.now() - lastStartAttempt < 60_000) return h; // don't hammer a broken install
  lastStartAttempt = Date.now();
  starting = (async () => {
    const bin = ollamaBinary();
    try {
      const child = spawn(bin, ['serve'], { detached: true, stdio: 'ignore', windowsHide: true, env: process.env });
      child.on('error', () => {});
      child.unref();
      console.log(`[ai] Ollama was not running; started "${bin} serve"`);
    } catch (err) {
      return { ...h, detail: `${h.detail}; could not start it (${err.message}). Install Ollama from https://ollama.com or set OLLAMA_BIN` };
    }
    const until = Date.now() + waitMs;
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, 700));
      h = await ollamaHealth({ force: true, timeoutMs: 1500 });
      if (h.running) return h;
    }
    return { ...h, detail: `${h.detail}; tried to start it but it did not answer within ${Math.round(waitMs / 1000)} s. Open the Ollama app, or install it from https://ollama.com` };
  })();
  try {
    return await starting;
  } finally {
    starting = null;
  }
}

/** Load the chat model into memory now, so the first question isn't slow. */
export async function preload() {
  const c = aiConfig();
  if (c.provider !== 'ollama') return;
  const h = await ensureOllama();
  if (!h.running) return console.log(`[ai] ${h.detail}`);
  if (h.detail) console.log(`[ai] ${h.detail}`);
  if (!h.ok) return;
  try {
    await fetch(`${c.ollamaUrl}/api/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: c.model, keep_alive: KEEP_ALIVE(), prompt: '' }),
      signal: AbortSignal.timeout(120_000),
    });
    console.log(`[ai] ${c.model} is loaded and kept in memory for ${KEEP_ALIVE()} between uses`);
  } catch (err) {
    console.log(`[ai] could not preload ${c.model}: ${err.message}`);
  }
}

export const keepAlive = KEEP_ALIVE;
export function resetOllamaCache() {
  cache = { at: 0, value: null };
  lastStartAttempt = 0;
}

// The AI stays available: Ollama is started when it isn't running, missing models are named,
// and a fallback provider answers when the main one is down.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { aiHealth, completeJsonChat } from '../src/ai/provider.js';
import { resetOllamaCache } from '../src/ai/ollama.js';

const env = { ...process.env };
after(() => {
  process.env = env;
  fetch(`${process.env.OLLAMA_URL ?? ''}/quit`).catch(() => {});
});

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

/** A stand-in "ollama" program: `ollama serve` starts a tiny server with the given models. */
function fakeOllama(port, models) {
  const dir = mkdtempSync(path.join(tmpdir(), 'fake-ollama-'));
  const js = path.join(dir, 'server.mjs');
  writeFileSync(
    js,
    `import http from 'node:http';
const models = ${JSON.stringify(models)};
const srv = http.createServer((req, res) => {
  if (req.url === '/quit') { res.end('bye'); return process.exit(0); }
  if (req.url === '/api/tags') return res.end(JSON.stringify({ models: models.map((name) => ({ name, size: 1 })) }));
  if (req.url === '/api/chat') { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => res.end(JSON.stringify({ message: { content: JSON.stringify({ reply: 'from fake ollama', keep: JSON.parse(b).keep_alive }) } }))); return; }
  res.statusCode = 404; res.end('{}');
});
srv.listen(${port}, '127.0.0.1');
setTimeout(() => process.exit(0), 20000);
`,
  );
  const bin = path.join(dir, 'ollama');
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${js}"\n`);
  chmodSync(bin, 0o755);
  return bin;
}

test('not running: it is started, then answers (and the model is kept loaded)', async () => {
  const port = await freePort();
  Object.assign(process.env, { AI_PROVIDER: 'ollama', AI_MODEL: 'qwen3:8b', OLLAMA_URL: `http://127.0.0.1:${port}`, OLLAMA_BIN: fakeOllama(port, ['qwen3:8b', 'nomic-embed-text:latest']), OLLAMA_AUTOSTART: 'true' });
  resetOllamaCache();
  const h = await aiHealth();
  assert.equal(h.available, true, JSON.stringify(h));
  const out = await completeJsonChat({ system: 's', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(out.reply, 'from fake ollama');
  assert.equal(out.keep, '30m');
  await fetch(`http://127.0.0.1:${port}/quit`).catch(() => {});
});

test('a missing model is named with the command to fix it', async () => {
  const port = await freePort();
  Object.assign(process.env, { OLLAMA_URL: `http://127.0.0.1:${port}`, OLLAMA_BIN: fakeOllama(port, ['llama3:latest']) });
  resetOllamaCache();
  const h = await aiHealth();
  assert.equal(h.available, false);
  assert.match(h.detail, /ollama pull qwen3:8b/);
  await fetch(`http://127.0.0.1:${port}/quit`).catch(() => {});
});

test('main provider down and not startable: the fallback answers', async () => {
  const port = await freePort();
  Object.assign(process.env, { OLLAMA_URL: `http://127.0.0.1:${port}`, OLLAMA_AUTOSTART: 'false', AI_FALLBACK_PROVIDER: 'anthropic', AI_FALLBACK_API_KEY: 'k' });
  resetOllamaCache();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) =>
    String(url).startsWith('https://api.anthropic.com')
      ? new Response(JSON.stringify({ content: [{ type: 'text', text: '{"reply":"from fallback"}' }] }), { status: 200 })
      : realFetch(url, init);
  try {
    const h = await aiHealth();
    assert.equal(h.available, true, 'the fallback keeps it available');
    assert.equal(h.local, false);
    assert.equal(h.fallback, 'anthropic');
    assert.match(h.detail, /not running/);
    const out = await completeJsonChat({ system: 's', messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(out.reply, 'from fallback');
  } finally {
    globalThis.fetch = realFetch;
  }
});

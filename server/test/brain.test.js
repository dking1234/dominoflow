// Domino Brain: workspace memory, hybrid search, citations in the assistant, workspace isolation.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { pool } from '../src/db/pool.js';
import { migrate } from '../src/db/migrator.js';
import { createApp } from '../src/app.js';
import { chunkText } from '../src/brain/collect.js';
import { keywords, search, syncOrg } from '../src/brain/index.js';
import { setEmbedder } from '../src/brain/embed.js';
import { answer, snapshot } from '../src/ai/assistant.js';

let server;
let origin;
before(async () => {
  await migrate({ quiet: true });
  server = http.createServer(createApp()).listen(0);
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  setEmbedder(null);
  server.close();
  await pool.end();
});

const call = async (method, path, token, body, headers = {}) => {
  const raw = body instanceof Uint8Array;
  const r = await fetch(`${origin}/api/v1${path}`, {
    method,
    headers: { ...(raw ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  });
  return { status: r.status, data: r.status === 204 ? null : await r.json() };
};

async function workspace(name) {
  const reg = await call('POST', '/auth/register', null, { name, email: `${name}-${Date.now()}-${Math.random()}@t.io`, password: 'Tester-pass-2026', orgName: name });
  const t = reg.data.token;
  const mk = async (body) => {
    const r = await call('POST', '/dominoes', t, body);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    return r.data.domino;
  };
  return { t, user: reg.data.user, mk };
}

// A tiny "meaning" model for tests: words with the same meaning land in the same dimension.
const SAME = { invoice: 'money', billing: 'money', payment: 'money', pay: 'money', malipo: 'money', delayed: 'late', slipped: 'late', late: 'late', behind: 'late' };
function fakeEmbed(texts) {
  return texts.map((t) => {
    const v = new Array(64).fill(0);
    for (const w of String(t).toLowerCase().match(/[a-z]+/g) ?? []) {
      const key = SAME[w] ?? w;
      let h = 0;
      for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
      v[h % 64] += SAME[w] ? 3 : 1;
    }
    return v;
  });
}

test('chunking keeps short text whole and splits long text with overlap', () => {
  assert.deepEqual(chunkText('hello'), ['hello']);
  const long = Array.from({ length: 60 }, (_, i) => `Sentence number ${i} talks about the dashboard.`).join(' ');
  const parts = chunkText(long, 400, 80);
  assert.ok(parts.length > 3);
  assert.ok(parts.every((p) => p.length <= 400));
  assert.deepEqual(keywords('Why was the Kilimo dashboard delayed?'), ['kilimo', 'dashboard', 'delayed']);
});

test('remembers tasks, comments, work notes, history and text files; keyword search finds them', async () => {
  setEmbedder(null);
  const ws = await workspace('Brainy');
  const proj = await ws.mk({ title: 'Kilimo dashboard', level: 'project', description: 'GPS tracking map for tractors, built on Wialon.' });
  const task = await ws.mk({ title: 'Connect Wialon API', parentId: proj.id });
  const c = await call('POST', `/dominoes/${task.id}/comments`, ws.t, { body: 'We are waiting for the ministry to send the Wialon token, so this slipped a week.' });
  assert.equal(c.status, 201, JSON.stringify(c.data));
  await call('POST', `/dominoes/${task.id}/start`, ws.t, {});
  await call('POST', `/dominoes/${task.id}/block`, ws.t, {});
  const up = await call('POST', `/dominoes/${proj.id}/attachments`, ws.t, new TextEncoder().encode('Meeting notes: the client wants weekly fuel reports by region.'), {
    'x-filename': 'notes.md',
    'x-content-type': 'text/markdown',
  });
  assert.equal(up.status, 201, JSON.stringify(up.data));
  const orgId = (await pool.query('SELECT org_id FROM dominoes WHERE id = $1', [proj.id])).rows[0].org_id;

  const first = await syncOrg(orgId);
  assert.ok(first.changed >= 4, JSON.stringify(first));
  const again = await syncOrg(orgId);
  assert.equal(again.changed, 0, 'unchanged content is not rewritten');

  const types = (await pool.query('SELECT DISTINCT source_type FROM brain_chunks WHERE org_id = $1 ORDER BY 1', [orgId])).rows.map((r) => r.source_type);
  assert.deepEqual(types, ['comment', 'domino', 'file', 'history']);

  const token = await search(orgId, 'wialon token ministry');
  assert.equal(token.mode, 'keywords');
  assert.equal(token.hits[0].type, 'comment');
  assert.equal(token.hits[0].dominoId, task.id);
  assert.equal(token.hits[0].title, 'Connect Wialon API');

  const fuel = await search(orgId, 'fuel reports');
  assert.equal(fuel.hits[0].type, 'file');

  // Editing a comment updates memory; deleting it forgets it.
  await call('PATCH', `/comments/${c.data.comment.id}`, ws.t, { body: 'Token arrived from the ministry today.' });
  await syncOrg(orgId);
  assert.match((await search(orgId, 'token arrived')).hits[0].text, /arrived/);
  await call('DELETE', `/comments/${c.data.comment.id}`, ws.t);
  await syncOrg(orgId);
  assert.equal((await search(orgId, 'token arrived')).hits.filter((h) => h.type === 'comment').length, 0);

  // The search endpoint works and is limited to the caller's workspace.
  const other = await workspace('Other');
  await other.mk({ title: 'Secret plan', description: 'wialon token stuff' });
  const mine = await call('GET', '/brain/search?q=wialon', ws.t);
  assert.equal(mine.status, 200);
  assert.ok(mine.data.hits.length >= 1);
  assert.ok(mine.data.hits.every((h) => h.title !== 'Secret plan'));
  const theirs = await call('GET', '/brain/search?q=wialon', other.t);
  assert.ok(theirs.data.hits.every((h) => h.title === 'Secret plan'));

  const st = await call('GET', '/brain/status', ws.t);
  assert.equal(st.data.brain.mode, 'keywords');
  assert.ok(st.data.brain.chunks >= 3);
});

test('with an embedding model, search finds by meaning, not just words', async () => {
  setEmbedder(fakeEmbed, 'test-meaning');
  try {
    const ws = await workspace('Meaning');
    const d = await ws.mk({ title: 'Client onboarding' });
    await call('POST', `/dominoes/${d.id}/comments`, ws.t, { body: 'The invoice was sent twice by mistake.' });
    await ws.mk({ title: 'Office plants', description: 'Water them on Fridays.' });
    const orgId = (await pool.query('SELECT org_id FROM dominoes WHERE id = $1', [d.id])).rows[0].org_id;
    const s1 = await syncOrg(orgId);
    assert.ok(s1.embedded >= 3, JSON.stringify(s1));
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM brain_chunks WHERE org_id = $1 AND embedding IS NULL', [orgId])).rows[0].n, 0);

    const r = await search(orgId, 'billing problem');
    assert.equal(r.mode, 'hybrid');
    assert.equal(r.hits[0].type, 'comment', 'no shared words, found by meaning');
    assert.deepEqual(r.hits[0].via, ['meaning']);

    const st = await call('GET', '/brain/status', ws.t);
    assert.equal(st.data.brain.mode, 'hybrid');
    assert.equal(st.data.brain.pending, 0);
  } finally {
    setEmbedder(null);
  }
});

test('the assistant answers "why" questions from memory and cites its sources', async () => {
  setEmbedder(null);
  const ws = await workspace('Cite');
  const d = await ws.mk({ title: 'Kilimo dashboard', level: 'project' });
  await call('POST', `/dominoes/${d.id}/comments`, ws.t, { body: 'Delayed because the GPS supplier changed their API.' });
  const r = await call('POST', '/assistant/chat', ws.t, { message: 'Why was the Kilimo dashboard delayed?' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const a = r.data.messages[1];
  assert.equal(a.mode, 'rules');
  assert.match(a.content, /GPS supplier/);
  assert.match(a.content, /\[1\]/);
  assert.ok(a.sources?.length >= 1);
  assert.equal(a.sources[0].dominoId, d.id);
  assert.equal(a.sources[0].type, 'comment');
  assert.ok(a.refs.includes(d.id));

  // Ordinary questions still get the normal answers.
  const n = await call('POST', '/assistant/chat', ws.t, { message: "what's next?" });
  assert.equal(n.data.messages[1].sources, undefined);
});

test('model mode: memory goes into the prompt, citations become sources, made-up numbers are dropped', async () => {
  setEmbedder(null);
  const ws = await workspace('Model');
  const d = await ws.mk({ title: 'Fuel report' });
  await call('POST', `/dominoes/${d.id}/comments`, ws.t, { body: 'Region totals come from the Wialon export every Monday.' });
  const orgId = (await pool.query('SELECT org_id FROM dominoes WHERE id = $1', [d.id])).rows[0].org_id;
  await syncOrg(orgId);
  const memory = await search(orgId, 'where do region totals come from');
  assert.ok(memory.hits.length >= 1);

  const realFetch = globalThis.fetch;
  const env = { ...process.env };
  process.env.AI_PROVIDER = 'anthropic';
  process.env.AI_API_KEY = 'test-key';
  let sent;
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith('https://api.anthropic.com')) return realFetch(url, init);
    sent = JSON.parse(init.body);
    const reply = { reply: 'From the Wialon export every Monday [1].', refs: [d.id], actions: [], sources: [1, 7] };
    return new Response(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(reply) }] }), { status: 200 });
  };
  const client = await pool.connect();
  try {
    const snap = await snapshot(client, { orgId, userId: ws.user.id });
    const out = await answer(snap, [], 'Where do region totals come from?', memory);
    assert.match(sent.system, /MEMORY:/);
    assert.match(sent.system, /Wialon export every Monday/);
    assert.equal(out.mode, 'llm');
    assert.deepEqual(out.sources.map((x) => x.n), [1], 'citation 7 does not exist');
    assert.equal(out.sources[0].dominoId, d.id);
  } finally {
    client.release();
    globalThis.fetch = realFetch;
    process.env = env;
  }
});

test('reads PDF and Word attachments once, then keeps them without re-reading', async () => {
  setEmbedder(null);
  const { readFile } = await import('node:fs/promises');
  const ws = await workspace('Files');
  const d = await ws.mk({ title: 'Operations handbook' });
  const send = async (name, mime) =>
    call('POST', `/dominoes/${d.id}/attachments`, ws.t, new Uint8Array(await readFile(new URL(`./fixtures/${name}`, import.meta.url))), {
      'x-filename': name,
      'x-content-type': mime,
    });
  assert.equal((await send('brain.pdf', 'application/pdf')).status, 201);
  assert.equal((await send('brain.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')).status, 201);
  const orgId = (await pool.query('SELECT org_id FROM dominoes WHERE id = $1', [d.id])).rows[0].org_id;
  await syncOrg(orgId);

  const pdf = await search(orgId, 'Wialon licence renewal');
  assert.equal(pdf.hits[0].type, 'file');
  assert.match(pdf.hits[0].text, /every March for 120 units/);
  assert.match((await search(orgId, 'irrigation Iringa')).hits[0].text, /page 2/);
  assert.match((await search(orgId, 'refuel depots Dodoma')).hits[0].text, /approved depots/);

  const before = (await pool.query("SELECT max(updated_at) AS t FROM brain_chunks WHERE org_id = $1 AND source_type = 'file'", [orgId])).rows[0].t;
  const again = await syncOrg(orgId);
  assert.equal(again.changed, 0);
  const after = (await pool.query("SELECT max(updated_at) AS t FROM brain_chunks WHERE org_id = $1 AND source_type = 'file'", [orgId])).rows[0].t;
  assert.equal(after.getTime(), before.getTime(), 'file chunks are kept, not rewritten');
});

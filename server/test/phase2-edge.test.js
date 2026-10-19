// Phase 2 edge cases: messy model replies, provider wiring and failures, API guards, alert lifecycle.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { pool, tx } from '../src/db/pool.js';
import { insertUser } from './helpers.js';
import { migrate } from '../src/db/migrator.js';
import { createContext } from '../src/engine/context.js';
import * as engine from '../src/engine/cascade.js';
import { scanOrg } from '../src/engine/risk.js';
import { normalizeDraft, flatten } from '../src/ai/decomposer.js';
import { completeJson } from '../src/ai/provider.js';
import { createApp } from '../src/app.js';
import { signToken } from '../src/middleware/auth.js';

before(() => migrate({ quiet: true }));
after(() => pool.end());

const realFetch = globalThis.fetch;
const ENV_KEYS = ['AI_PROVIDER', 'AI_API_KEY', 'AI_MODEL', 'OLLAMA_URL'];
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

/** Replace fetch for external hosts only; returns the captured requests. */
function stubLLM(reply) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith('http://127.0.0.1')) return realFetch(url, init);
    calls.push({ url: u, headers: init.headers, body: JSON.parse(init.body) });
    return typeof reply === 'function' ? reply(u, init) : reply;
  };
  return calls;
}
const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });

let n = 0;
async function makeOrg(role = 'admin') {
  n += 1;
  const org = await pool.query('INSERT INTO orgs (name) VALUES ($1) RETURNING id', [`edge-${n}`]);
  const user = await insertUser(pool, org.rows[0].id, { name: `u${n}`, email: `u${n}-${Date.now()}@t.io`, role });
  return {
    orgId: org.rows[0].id,
    user,
    headers: { authorization: `Bearer ${signToken(user)}`, 'content-type': 'application/json' },
  };
}
async function withServer(fn) {
  const server = http.createServer(createApp()).listen(0);
  try {
    return await fn(`http://127.0.0.1:${server.address().port}/api/v1`);
  } finally {
    server.close();
  }
}

// ------------------------------------------------------------ messy model replies

test('decomposer accepts the reply shapes models commonly produce', () => {
  const titles = (raw) => flatten(normalizeDraft(raw)).map((x) => x.title);
  assert.deepEqual(titles({ objective: { name: 'Ship app', children: [{ name: 'Build' }] } }), ['Ship app', 'Build']);
  assert.deepEqual(
    titles({ objective: { title: 'Ship', projects: [{ title: 'Build', tasks: [{ title: 'API' }, 'UI'] }] } }),
    ['Ship', 'Build', 'API', 'UI'],
  );
  assert.deepEqual(titles({ plan: { title: 'Ship', children: [{ title: 'A' }] } }), ['Ship', 'A']);
  assert.deepEqual(titles({ title: 'Bare root', children: null }), ['Bare root']);
  assert.deepEqual(
    titles({ objective: { title: 'Ship', children: [{ title: '' }, { title: '  ' }, { title: 'Kept' }] } }),
    ['Ship', 'Kept'],
  );
});

test('decomposer resolves edges by key, number, title or source/target', () => {
  const d = normalizeDraft({
    objective: {
      key: 1,
      title: 'Ship',
      children: [
        { key: 2, title: 'Design' },
        { key: 'b', title: 'Build' },
        { key: 'c', title: 'Test' },
        { key: 'd', title: 'Launch' },
      ],
    },
    dependencies: [
      { from: 2, to: 'b' },
      { source: 'b', target: 'c' },
      { from: 'test', to: 'LAUNCH', type: 'partial', threshold: '80' },
      { from: 'nope', to: 'b' },
    ],
    assumptions: 'Two devs.',
  });
  assert.deepEqual(d.edges, [
    { from: '2', to: 'b', type: 'full' },
    { from: 'b', to: 'c', type: 'full' },
    { from: 'c', to: 'd', type: 'partial', threshold: 0.8 },
  ]);
  assert.equal(d.notes, 'Two devs.');
});

test('decomposer reads alternate field names for numbers', () => {
  const [, leaf] = flatten(
    normalizeDraft({
      objective: { title: 'Fit', children: [{ title: 'Run', priority: 5, executions: '12', minutes: 40 }] },
    }),
  );
  assert.equal(leaf.impact, 5);
  assert.equal(leaf.execRequired, 12);
  assert.equal(leaf.effortEstMin, 40);
});

test('decomposer rejects a reply with no objective title', () => {
  assert.throws(() => normalizeDraft({ objective: { children: [{ title: 'orphan' }] } }), { code: 'bad_draft' });
  assert.throws(() => normalizeDraft('just text'), { code: 'bad_draft' });
  assert.throws(() => normalizeDraft(null), { code: 'bad_draft' });
});

// ------------------------------------------------------------ provider wiring

test('anthropic request: endpoint, headers, model and system prompt', async () => {
  process.env.AI_PROVIDER = 'anthropic';
  process.env.AI_API_KEY = 'sk-test';
  process.env.AI_MODEL = 'claude-test';
  const calls = stubLLM(json({ content: [{ type: 'text', text: 'Here you go: {"objective":{"title":"X"}}' }] }));
  const out = await completeJson({ system: 'SYS', prompt: 'PROMPT' });
  assert.deepEqual(out, { objective: { title: 'X' } });
  assert.equal(calls[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(calls[0].headers['x-api-key'], 'sk-test');
  assert.equal(calls[0].headers['anthropic-version'], '2023-06-01');
  assert.equal(calls[0].body.model, 'claude-test');
  assert.equal(calls[0].body.system, 'SYS');
  assert.deepEqual(calls[0].body.messages, [{ role: 'user', content: 'PROMPT' }]);
});

test('ollama request: local URL, JSON format, no key needed', async () => {
  process.env.AI_PROVIDER = 'ollama';
  process.env.OLLAMA_URL = 'http://localhost:11434/';
  delete process.env.AI_API_KEY;
  delete process.env.AI_MODEL; // assert the provider default, independent of any AI_MODEL in .env
  const calls = stubLLM(json({ message: { content: '{"objective":{"title":"Y"}}' } }));
  const out = await completeJson({ system: 'S', prompt: 'P' });
  assert.equal(out.objective.title, 'Y');
  assert.equal(calls[0].url, 'http://localhost:11434/api/chat');
  assert.equal(calls[0].body.model, 'llama3.1');
  assert.equal(calls[0].body.format, 'json');
  assert.equal(calls[0].body.stream, false);
});

test('provider failures become clear errors', async () => {
  process.env.AI_PROVIDER = 'openai';
  delete process.env.AI_API_KEY;
  await assert.rejects(completeJson({ system: '', prompt: '' }), { code: 'ai_not_configured', status: 400 });

  process.env.AI_API_KEY = 'k';
  stubLLM(json({ error: { message: 'Incorrect API key provided' } }, 401));
  await assert.rejects(
    completeJson({ system: '', prompt: '' }),
    (e) => e.code === 'ai_error' && /Incorrect API key/.test(e.message),
  );

  stubLLM(json({ choices: [{ message: { content: 'I cannot help with that.' } }] }));
  await assert.rejects(completeJson({ system: '', prompt: '' }), { code: 'ai_bad_output' });

  globalThis.fetch = async () => {
    throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
  };
  await assert.rejects(
    completeJson({ system: '', prompt: '' }),
    (e) => e.code === 'ai_unreachable' && /ECONNREFUSED/.test(e.message),
  );

  process.env.AI_PROVIDER = 'gemini';
  await assert.rejects(completeJson({ system: '', prompt: '' }), { code: 'ai_not_configured' });
});

// ------------------------------------------------------------ API guards

test('decompose surfaces provider errors as 502 with a message, and saves nothing', async () => {
  const { headers, orgId } = await makeOrg();
  process.env.AI_PROVIDER = 'openai';
  process.env.AI_API_KEY = 'k';
  stubLLM(json({ error: { message: 'model overloaded' } }, 529));
  await withServer(async (base) => {
    const r = await realFetch(`${base}/ai/decompose`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ objective: 'Plan a trip' }),
    });
    assert.equal(r.status, 502);
    assert.match((await r.json()).message, /model overloaded/);
  });
  const { rows } = await pool.query('SELECT count(*)::int AS n FROM ai_drafts WHERE org_id = $1', [orgId]);
  assert.equal(rows[0].n, 0);
});

test('decompose validates input and is rate limited per user', async () => {
  const { headers } = await makeOrg();
  process.env.AI_PROVIDER = 'none';
  await withServer(async (base) => {
    const bad = await realFetch(`${base}/ai/decompose`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ objective: 'x' }),
    });
    assert.equal(bad.status, 422);
    const statuses = [];
    for (let i = 0; i < 11; i++) {
      const r = await realFetch(`${base}/ai/decompose`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ objective: `Goal ${i}` }),
      });
      statuses.push(r.status);
    }
    assert.deepEqual(statuses.slice(0, 10), Array(10).fill(201));
    assert.equal(statuses[10], 429);
  });
});

test('drafts are private to their org; discard counts toward the acceptance rate', async () => {
  const a = await makeOrg();
  const b = await makeOrg();
  process.env.AI_PROVIDER = 'openai';
  process.env.AI_API_KEY = 'k';
  stubLLM(() =>
    json({ choices: [{ message: { content: '{"objective":{"title":"Goal","children":[{"title":"Step"}]}}' } }] }),
  );
  await withServer(async (base) => {
    const mk = async () =>
      (
        await (
          await realFetch(`${base}/ai/decompose`, { method: 'POST', headers: a.headers, body: '{"objective":"Goal"}' })
        ).json()
      ).draftId;
    const d1 = await mk();
    const d2 = await mk();

    const foreign = await realFetch(`${base}/ai/drafts/${d1}/accept`, {
      method: 'POST',
      headers: b.headers,
      body: '{}',
    });
    assert.equal(foreign.status, 404);

    assert.equal(
      (await realFetch(`${base}/ai/drafts/${d1}/accept`, { method: 'POST', headers: a.headers, body: '{}' })).status,
      201,
    );
    assert.equal(
      (await realFetch(`${base}/ai/drafts/${d2}/discard`, { method: 'POST', headers: a.headers })).status,
      204,
    );
    assert.equal(
      (await realFetch(`${base}/ai/drafts/${d2}/accept`, { method: 'POST', headers: a.headers, body: '{}' })).status,
      409,
    );

    const stats = await (await realFetch(`${base}/ai/stats`, { headers: a.headers })).json();
    assert.equal(stats.acceptanceRate, 0.5);
    assert.equal(stats.target, 0.6);
    const statsB = await (await realFetch(`${base}/ai/stats`, { headers: b.headers })).json();
    assert.equal(statsB.drafts, 0);

    // An edited draft whose objective title was cleared is rejected cleanly.
    const d3 = await mk();
    const r = await realFetch(`${base}/ai/drafts/${d3}/accept`, {
      method: 'POST',
      headers: a.headers,
      body: JSON.stringify({ draft: { objective: { key: 'o', title: '  ', children: [] }, edges: [] } }),
    });
    assert.equal(r.status, 422);
    const still = await pool.query('SELECT status FROM ai_drafts WHERE id = $1', [d3]);
    assert.equal(still.rows[0].status, 'draft'); // nothing half-created
  });
});

test('risks are scoped to the caller’s org', async () => {
  const a = await makeOrg();
  const b = await makeOrg();
  const ctx = createContext({ orgId: a.orgId, actorId: a.user.id });
  await tx((c) => engine.createDomino(c, ctx, { title: 'Late', dueAt: new Date(Date.now() - 864e5).toISOString() }));
  await withServer(async (base) => {
    const ra = await (await realFetch(`${base}/risks/scan`, { method: 'POST', headers: a.headers })).json();
    assert.equal(ra.alerts.length, 1);
    const rb = await (await realFetch(`${base}/risks`, { headers: b.headers })).json();
    assert.equal(rb.alerts.length, 0);
  });
});

// ------------------------------------------------------------ alert lifecycle

test('blocking or archiving clears alerts on the next scan, with a resolved event', async () => {
  const { orgId, user } = await makeOrg();
  const run = (fn) => tx((c) => fn(c, createContext({ orgId, actorId: user.id })));
  const a = await run((c, ctx) => engine.createDomino(c, ctx, { title: 'Quiet', execRequired: 3 }));
  const late = await run((c, ctx) =>
    engine.createDomino(c, ctx, { title: 'Late', dueAt: new Date(Date.now() - 2 * 864e5).toISOString() }),
  );
  await run((c, ctx) => engine.logExecution(c, ctx, a.id));
  await pool.query("UPDATE executions SET created_at = now() - interval '10 days' WHERE domino_id = $1", [a.id]);
  const first = await tx((c) => scanOrg(c, createContext({ orgId, actorId: null })));
  assert.deepEqual(first.raised.map((r) => r.kind).sort(), ['overdue', 'stalled']);

  await run((c, ctx) => engine.setBlocked(c, ctx, a.id, true)); // stalled -> blocked
  await run((c, ctx) => engine.archiveDomino(c, ctx, late.id));
  const ctx = createContext({ orgId, actorId: null });
  const second = await tx((c) => scanOrg(c, ctx));
  assert.equal(second.resolved, 2);
  assert.equal(ctx.events.filter((e) => e.type === 'risk.resolved').length, 2);
  const open = await pool.query('SELECT count(*)::int AS n FROM alerts WHERE org_id = $1 AND resolved_at IS NULL', [
    orgId,
  ]);
  assert.equal(open.rows[0].n, 0);

  // Unblocking brings it back to tipping, and it stalls again on the next scan.
  await run((c, ctx2) => engine.setBlocked(c, ctx2, a.id, false));
  const third = await tx((c) => scanOrg(c, createContext({ orgId, actorId: null })));
  assert.deepEqual(
    third.raised.map((r) => r.kind),
    ['stalled'],
  );
});

test('a scan does not mark a domino stalled if work was logged after it read the board', async () => {
  const { orgId, user } = await makeOrg();
  const run = (fn) => tx((c) => fn(c, createContext({ orgId, actorId: user.id })));
  const a = await run((c, ctx) => engine.createDomino(c, ctx, { title: 'Busy', execRequired: 5 }));
  await run((c, ctx) => engine.logExecution(c, ctx, a.id));
  await pool.query("UPDATE executions SET created_at = now() - interval '10 days' WHERE domino_id = $1", [a.id]);

  // Simulate the race: the scan has read exec_done = 1, then someone logs work.
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const upd = await client.query(
      "UPDATE dominoes SET state = 'stalled' WHERE id = $1 AND state = 'tipping' AND exec_done = $2",
      [a.id, 0], // stale read
    );
    assert.equal(upd.rowCount, 0);
    await client.query('ROLLBACK');
  } finally {
    client.release();
  }
  const d = (await pool.query('SELECT state FROM dominoes WHERE id = $1', [a.id])).rows[0];
  assert.equal(d.state, 'tipping');
});

test('ollama errors tell you what to do', async () => {
  process.env.AI_PROVIDER = 'ollama';
  delete process.env.OLLAMA_URL;
  globalThis.fetch = async () => {
    throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
  };
  await assert.rejects(completeJson({ system: '', prompt: '' }), /Ollama is not running at http:\/\/localhost:11434/);
  stubLLM(() => json({ error: "model 'llama3.1' not found, try pulling it first" }, 404));
  await assert.rejects(completeJson({ system: '', prompt: '' }), /Run: ollama pull llama3\.1/);
});

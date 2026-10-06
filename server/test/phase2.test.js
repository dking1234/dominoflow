// Phase 2: AI decomposer + risk scanner.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { pool, tx } from '../src/db/pool.js';
import { migrate } from '../src/db/migrator.js';
import { createContext } from '../src/engine/context.js';
import * as engine from '../src/engine/cascade.js';
import { scanOrg, evaluate } from '../src/engine/risk.js';
import { normalizeDraft, templateDraft, keptRatio, materialize, flatten, MAX_NODES } from '../src/ai/decomposer.js';
import { extractJson } from '../src/ai/provider.js';
import { createApp } from '../src/app.js';
import { signToken } from '../src/middleware/auth.js';

before(() => migrate({ quiet: true }));
after(() => pool.end());

let n = 0;
async function setup() {
  n += 1;
  const org = await pool.query('INSERT INTO orgs (name) VALUES ($1) RETURNING id', [`p2-${n}`]);
  const orgId = org.rows[0].id;
  const user = (
    await pool.query(
      "INSERT INTO users (org_id, name, email, password_hash, role) VALUES ($1, 'ana', $2, 'x', 'admin') RETURNING *",
      [orgId, `ana-${n}-${Date.now()}@t.io`],
    )
  ).rows[0];
  const run = (fn) => tx((c) => fn(c, createContext({ orgId, actorId: user.id })));
  const get = async (id) => (await pool.query('SELECT * FROM dominoes WHERE id = $1', [id])).rows[0];
  return { orgId, user, run, get };
}

// ------------------------------------------------------------ decomposer

test('normalizeDraft repairs levels, numbers, keys and bad edges', () => {
  const d = normalizeDraft({
    objective: {
      key: 'o',
      title: 'Ship v2',
      children: [
        { key: 'a', title: 'Design', impact: 9, children: [{ key: 'a1', title: 'Wireframes', execRequired: 0 }] },
        { key: 'b', title: 'Build', impact: '4', children: [{ key: 'a1', title: 'Dup key', impact: 2 }] },
        { title: 'No key', impact: 3 },
      ],
    },
    edges: [
      { from: 'a', to: 'b' },
      { from: 'b', to: 'a' }, // would close a cycle
      { from: 'o', to: 'a' }, // parent -> child
      { from: 'a', to: 'ghost' }, // unknown
      { from: 'a1', to: 'b', type: 'partial', threshold: 60 }, // 60 -> 0.6
    ],
  });
  const all = flatten(d);
  assert.deepEqual(all.map((x) => x.level), ['objective', 'project', 'task', 'project', 'task', 'project']);
  assert.equal(all[1].impact, 6); // clamped
  assert.equal(all[2].execRequired, 1); // clamped up
  assert.equal(all[3].impact, 4); // coerced from string
  assert.equal(new Set(all.map((x) => x.key)).size, all.length); // unique keys
  assert.deepEqual(d.edges, [
    { from: 'a', to: 'b', type: 'full' },
    { from: 'a1', to: 'b', type: 'partial', threshold: 0.6 },
  ]);
});

test('normalizeDraft caps the size of a draft', () => {
  const children = Array.from({ length: MAX_NODES + 20 }, (_, i) => ({ title: `T${i}` }));
  const d = normalizeDraft({ objective: { title: 'Big', children } });
  assert.equal(flatten(d).length, MAX_NODES);
  assert.equal(d.dropped.length, 21);
});

test('extractJson tolerates code fences and chatter', () => {
  assert.deepEqual(extractJson('Sure!\n```json\n{"a": {"b": 1}}\n```'), { a: { b: 1 } });
  assert.throws(() => extractJson('no json here'), { code: 'ai_bad_output' });
});

test('template draft turns context lines into tasks', () => {
  const d = normalizeDraft(templateDraft({ objective: 'Open a shop', context: '- Find location\n- Get permits\n2. Hire staff' }));
  const exec = d.objective.children.find((c) => c.key === 'exec');
  assert.deepEqual(exec.children.map((c) => c.title), ['Find location', 'Get permits', 'Hire staff']);
  assert.equal(d.edges.length, 2);
});

test('accepting a draft creates the tree and edges; successors start locked', async () => {
  const { run, get, orgId } = await setup();
  const draft = normalizeDraft(templateDraft({ objective: 'Launch podcast', context: 'Record pilot\nEdit pilot' }));
  const made = await run((c, ctx) => materialize(c, ctx, draft, { dueAt: '2026-12-01T00:00:00Z' }));
  assert.equal(made.created, flatten(draft).length);
  const root = await get(made.rootId);
  assert.equal(root.source, 'ai');
  assert.equal(root.level, 'objective');
  assert.ok(root.due_at);
  const { rows } = await pool.query(
    "SELECT title, state FROM dominoes WHERE org_id = $1 AND title IN ('Execute','Review','Record pilot','Plan')",
    [orgId],
  );
  const st = Object.fromEntries(rows.map((r) => [r.title, r.state]));
  assert.equal(st.Plan, 'standing');
  assert.equal(st.Execute, 'locked');
  assert.equal(st['Record pilot'], 'locked'); // child of a locked parent
});

test('keptRatio measures how much of the draft survived editing', () => {
  const a = normalizeDraft(templateDraft({ objective: 'X', context: 'one\ntwo' }));
  const b = structuredClone(a);
  assert.equal(keptRatio(a, b), 1);
  b.objective.children[1].children[0].title = 'changed';
  b.objective.children[2].children = [];
  const total = flatten(a).length;
  assert.equal(keptRatio(a, b), Math.round(((total - 2) / total) * 10000) / 10000);
});

// ------------------------------------------------------------ risks

test('a quiet in-progress domino stalls; logging work clears it', async () => {
  const { run, get, orgId } = await setup();
  const a = await run((c, ctx) => engine.createDomino(c, ctx, { title: 'Write chapter', execRequired: 5, impact: 5 }));
  const next = await run((c, ctx) => engine.createDomino(c, ctx, { title: 'Edit chapter' }));
  await run((c, ctx) => engine.addEdge(c, ctx, { fromId: a.id, toId: next.id }));
  await run((c, ctx) => engine.logExecution(c, ctx, a.id));
  await pool.query("UPDATE executions SET created_at = now() - interval '9 days' WHERE domino_id = $1", [a.id]);

  const ctx = createContext({ orgId, actorId: null });
  const r = await tx((c) => scanOrg(c, ctx));
  assert.equal(r.raised.length, 1);
  assert.equal(r.raised[0].kind, 'stalled');
  assert.match(r.raised[0].message, /No activity for 9 days.*Holds up 1 domino\./);
  assert.equal((await get(a.id)).state, 'stalled');

  // Re-scan does not duplicate the alert.
  const again = await tx((c) => scanOrg(c, createContext({ orgId, actorId: null })));
  assert.equal(again.raised.length, 0);

  await run((c, ctx2) => engine.logExecution(c, ctx2, a.id));
  assert.equal((await get(a.id)).state, 'tipping');
  const open = await pool.query('SELECT count(*)::int AS n FROM alerts WHERE domino_id = $1 AND resolved_at IS NULL', [a.id]);
  assert.equal(open.rows[0].n, 0);
});

test('drift and overdue are raised, and resolved when the domino falls', async () => {
  const { run, orgId } = await setup();
  const yesterday = new Date(Date.now() - 864e5).toISOString();
  const d = await run((c, ctx) =>
    engine.createDomino(c, ctx, { title: 'Report', execRequired: 2, effortEstMin: 30, impact: 5, dueAt: yesterday }),
  );
  await run((c, ctx) => engine.logExecution(c, ctx, d.id, { minutes: 100 }));
  const r = await tx((c) => scanOrg(c, createContext({ orgId, actorId: null })));
  const kinds = r.raised.map((x) => x.kind).sort();
  assert.deepEqual(kinds, ['drifting', 'overdue']);
  assert.equal(r.raised.find((x) => x.kind === 'overdue').severity, 'high'); // impact 5

  await run((c, ctx) => engine.logExecution(c, ctx, d.id, { minutes: 20 }));
  const open = await pool.query('SELECT count(*)::int AS n FROM alerts WHERE domino_id = $1 AND resolved_at IS NULL', [d.id]);
  assert.equal(open.rows[0].n, 0);
});

test('evaluate uses the median gap between executions as the expected rhythm', () => {
  const now = Date.parse('2026-10-20T12:00:00Z');
  const day = 864e5;
  const d = { id: 'x', state: 'tipping', impact: 3, exec_required: 10, exec_done: 3, started_at: null };
  const ex = [{ created_at: now - 10 * day }, { created_at: now - 9 * day }, { created_at: now - 8 * day }];
  // Daily rhythm, quiet for 8 days -> stalled.
  assert.equal(evaluate([d], [], new Map([['x', ex]]), now)[0].kind, 'stalled');
  // Weekly rhythm, quiet for 8 days -> fine.
  const weekly = [{ created_at: now - 22 * day }, { created_at: now - 15 * day }, { created_at: now - 8 * day }];
  assert.equal(evaluate([d], [], new Map([['x', weekly]]), now).length, 0);
});

// ------------------------------------------------------------ HTTP flow with a stubbed LLM

test('POST /ai/decompose with a provider, then accept an edited draft', async () => {
  const { user } = await setup();
  const server = http.createServer(createApp()).listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const realFetch = globalThis.fetch;
  process.env.AI_PROVIDER = 'openai';
  process.env.AI_API_KEY = 'test-key';
  let sentPrompt = '';
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://api.openai.com')) {
      sentPrompt = JSON.parse(init.body).messages[1].content;
      const content = JSON.stringify({
        objective: {
          key: 'o',
          title: 'Run a 10k',
          children: [
            { key: 'train', title: 'Train', children: [{ key: 'runs', title: 'Do easy runs', execRequired: 24, effortEstMin: 40 }] },
            { key: 'race', title: 'Race day', children: [{ key: 'reg', title: 'Register for the race', impact: 4 }] },
          ],
        },
        edges: [{ from: 'runs', to: 'race', type: 'partial', threshold: 0.75 }],
        notes: 'Assumes 3 runs per week.',
      });
      return new Response(JSON.stringify({ choices: [{ message: { content: `\`\`\`json\n${content}\n\`\`\`` } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return realFetch(url, init);
  };
  const auth = { authorization: `Bearer ${signToken(user)}`, 'content-type': 'application/json' };
  try {
    const r1 = await realFetch(`${base}/ai/decompose`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ objective: 'Run a 10k in 8 weeks', dueAt: '2026-12-01T00:00:00.000Z', context: '3 runs a week' }),
    });
    assert.equal(r1.status, 201);
    const d1 = await r1.json();
    assert.equal(d1.provider, 'openai');
    assert.equal(d1.size, 5);
    assert.match(sentPrompt, /Deadline: 2026-12-01/);
    assert.equal(d1.draft.edges[0].threshold, 0.75);

    const edited = structuredClone(d1.draft);
    edited.objective.children[1].children[0].title = 'Register and book transport';
    const r2 = await realFetch(`${base}/ai/drafts/${d1.draftId}/accept`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ draft: edited }),
    });
    assert.equal(r2.status, 201);
    const d2 = await r2.json();
    assert.equal(d2.created, 5);
    assert.equal(d2.keptRatio, 0.8);

    const again = await realFetch(`${base}/ai/drafts/${d1.draftId}/accept`, { method: 'POST', headers: auth, body: '{}' });
    assert.equal(again.status, 409);

    const stats = await (await realFetch(`${base}/ai/stats`, { headers: auth })).json();
    assert.equal(stats.accepted, 1);
    assert.equal(stats.acceptanceRate, 1);

    const risks = await realFetch(`${base}/risks/scan`, { method: 'POST', headers: auth });
    assert.equal(risks.status, 200);
  } finally {
    globalThis.fetch = realFetch;
    process.env.AI_PROVIDER = 'none';
    delete process.env.AI_API_KEY;
    server.close();
  }
});

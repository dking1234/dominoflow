// Engine tests run against a real PostgreSQL (DATABASE_URL).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { pool, tx } from '../src/db/pool.js';
import { migrate } from '../src/db/migrator.js';
import { createContext } from '../src/engine/context.js';
import * as engine from '../src/engine/cascade.js';
import { fallPoints } from '../src/engine/rewards.js';
import { nextBest } from '../src/engine/leverage.js';

before(() => migrate({ quiet: true }));
after(() => pool.end());

let n = 0;
async function setup() {
  n += 1;
  const org = await pool.query('INSERT INTO orgs (name) VALUES ($1) RETURNING id', [`test-${n}`]);
  const mkUser = async (name, role = 'member') =>
    (
      await pool.query(
        'INSERT INTO users (org_id, name, email, password_hash, role) VALUES ($1, $2, $3, $4, $5) RETURNING id, role',
        [org.rows[0].id, name, `${name}-${n}-${Date.now()}@t.io`, 'x', role],
      )
    ).rows[0];
  const alice = await mkUser('alice');
  const bob = await mkUser('bob');
  const orgId = org.rows[0].id;
  const run = (fn, actor = alice) => tx((c) => fn(c, createContext({ orgId, actorId: actor.id })));
  const run2 = async (fn, actor = alice) => {
    const ctx = createContext({ orgId, actorId: actor.id });
    const result = await tx((c) => fn(c, ctx));
    return { result, ctx };
  };
  const get = async (id) => (await pool.query('SELECT * FROM dominoes WHERE id = $1', [id])).rows[0];
  const mk = (input, actor) => run((c, ctx) => engine.createDomino(c, ctx, input), actor);
  return { orgId, alice, bob, run, run2, get, mk };
}

test('a full edge locks the successor until the predecessor falls', async () => {
  const { run, run2, get, mk } = await setup();
  const a = await mk({ title: 'A' });
  const b = await mk({ title: 'B' });
  await run((c, ctx) => engine.addEdge(c, ctx, { fromId: a.id, toId: b.id }));
  assert.equal((await get(b.id)).state, 'locked');
  const { ctx } = await run2((c, ctx) => engine.logExecution(c, ctx, a.id));
  assert.equal((await get(a.id)).state, 'fallen');
  assert.equal((await get(b.id)).state, 'standing');
  assert.deepEqual(ctx.unlocked, [b.id]);
});

test('executions accumulate and the domino falls on the last one', async () => {
  const { run, get, mk } = await setup();
  const gym = await mk({ title: 'Gym', execRequired: 3 });
  await run((c, ctx) => engine.logExecution(c, ctx, gym.id));
  let d = await get(gym.id);
  assert.equal(d.state, 'tipping');
  assert.equal(d.exec_done, 1);
  assert.ok(Math.abs(d.progress - 0.3333) < 0.001);
  await run((c, ctx) => engine.logExecution(c, ctx, gym.id));
  await run((c, ctx) => engine.logExecution(c, ctx, gym.id));
  d = await get(gym.id);
  assert.equal(d.state, 'fallen');
  await assert.rejects(run((c, ctx) => engine.logExecution(c, ctx, gym.id)), { code: 'not_actionable' });
});

test('a partial edge unlocks after the threshold, before the predecessor falls', async () => {
  const { run, get, mk } = await setup();
  const interviews = await mk({ title: 'Interviews', execRequired: 5 });
  const synth = await mk({ title: 'Synthesis' });
  await run((c, ctx) => engine.addEdge(c, ctx, { fromId: interviews.id, toId: synth.id, type: 'partial', threshold: 0.6 }));
  assert.equal((await get(synth.id)).state, 'locked');
  await run((c, ctx) => engine.logExecution(c, ctx, interviews.id));
  await run((c, ctx) => engine.logExecution(c, ctx, interviews.id));
  assert.equal((await get(synth.id)).state, 'locked');
  await run((c, ctx) => engine.logExecution(c, ctx, interviews.id));
  assert.equal((await get(synth.id)).state, 'standing');
  assert.equal((await get(interviews.id)).state, 'tipping');
});

test('join_all waits for every predecessor; join_any needs just one', async () => {
  const { run, get, mk } = await setup();
  const web = await mk({ title: 'Web' });
  const mobile = await mk({ title: 'Mobile' });
  const qa = await mk({ title: 'QA' });
  const q1 = await mk({ title: 'Quote 1' });
  const q2 = await mk({ title: 'Quote 2' });
  const budget = await mk({ title: 'Budget' });
  await run((c, ctx) => engine.addEdge(c, ctx, { fromId: web.id, toId: qa.id, type: 'join_all' }));
  await run((c, ctx) => engine.addEdge(c, ctx, { fromId: mobile.id, toId: qa.id, type: 'join_all' }));
  await run((c, ctx) => engine.addEdge(c, ctx, { fromId: q1.id, toId: budget.id, type: 'join_any' }));
  await run((c, ctx) => engine.addEdge(c, ctx, { fromId: q2.id, toId: budget.id, type: 'join_any' }));
  await run((c, ctx) => engine.logExecution(c, ctx, web.id));
  assert.equal((await get(qa.id)).state, 'locked');
  await run((c, ctx) => engine.logExecution(c, ctx, mobile.id));
  assert.equal((await get(qa.id)).state, 'standing');
  await run((c, ctx) => engine.logExecution(c, ctx, q2.id));
  assert.equal((await get(budget.id)).state, 'standing');
});

test('cycles and parent/child edges are rejected', async () => {
  const { run, mk } = await setup();
  const a = await mk({ title: 'A' });
  const b = await mk({ title: 'B' });
  const c1 = await mk({ title: 'C' });
  await run((c, ctx) => engine.addEdge(c, ctx, { fromId: a.id, toId: b.id }));
  await run((c, ctx) => engine.addEdge(c, ctx, { fromId: b.id, toId: c1.id }));
  await assert.rejects(run((c, ctx) => engine.addEdge(c, ctx, { fromId: c1.id, toId: a.id })), (err) => {
    assert.equal(err.code, 'cycle');
    assert.deepEqual(err.details.path, [c1.id, a.id, b.id, c1.id]);
    return true;
  });
  const child = await mk({ title: 'child', parentId: a.id });
  await assert.rejects(run((c, ctx) => engine.addEdge(c, ctx, { fromId: a.id, toId: child.id })), { code: 'tree_edge' });
});

test('children roll progress up and the parent falls with its last child, cascading on', async () => {
  const { run, get, mk } = await setup();
  const project = await mk({ title: 'Project' });
  const t1 = await mk({ title: 'T1', parentId: project.id, impact: 2 });
  const t2 = await mk({ title: 'T2', parentId: project.id, impact: 6 });
  const next = await mk({ title: 'Next project' });
  await run((c, ctx) => engine.addEdge(c, ctx, { fromId: project.id, toId: next.id }));
  assert.equal(t1.level, 'project'); // default: next level under an objective-level parent
  await run((c, ctx) => engine.logExecution(c, ctx, t1.id));
  let p = await get(project.id);
  assert.equal(p.state, 'tipping');
  assert.ok(Math.abs(p.progress - 0.25) < 0.001); // weighted by impact: 2 / (2 + 6)
  await run((c, ctx) => engine.logExecution(c, ctx, t2.id));
  p = await get(project.id);
  assert.equal(p.state, 'fallen');
  assert.equal((await get(next.id)).state, 'standing');
  await assert.rejects(run((c, ctx) => engine.logExecution(c, ctx, project.id)), { code: 'not_actionable' });
});

test('a locked parent locks new children; unlocking the parent unlocks them', async () => {
  const { run, get, mk } = await setup();
  const first = await mk({ title: 'First' });
  const second = await mk({ title: 'Second' });
  await run((c, ctx) => engine.addEdge(c, ctx, { fromId: first.id, toId: second.id }));
  const sub = await mk({ title: 'Sub', parentId: second.id });
  assert.equal(sub.state, 'locked');
  await run((c, ctx) => engine.logExecution(c, ctx, first.id));
  assert.equal((await get(sub.id)).state, 'standing');
});

test('rewards: fall points, cascade bonus, team cascade, pending verification', async () => {
  const { run2, run, alice, bob, mk } = await setup();
  const a = await mk({ title: 'A', impact: 3, execRequired: 2 });
  const b = await mk({ title: 'B', ownerId: bob.id });
  await run((c, ctx) => engine.addEdge(c, ctx, { fromId: a.id, toId: b.id }));
  await run((c, ctx) => engine.logExecution(c, ctx, a.id));
  const { ctx } = await run2((c, ctx) => engine.logExecution(c, ctx, a.id));
  const fall = ctx.credits.find((x) => x.kind === 'fall');
  assert.equal(fall.points, fallPoints({ impact: 3, execRequired: 2, multiplier: 1, unlockedCount: 1, diminishing: 1 }));
  assert.equal(fall.points, 66); // 3 × 2 × 10 × 1.0 × 1.1
  assert.equal(fall.status, 'settled');
  const team = ctx.credits.filter((x) => x.kind === 'team_cascade');
  assert.deepEqual(team.map((x) => x.userId).sort(), [alice.id, bob.id].sort());

  const big = await mk({ title: 'Big', impact: 5 });
  const r = await run2((c, ctx) => engine.logExecution(c, ctx, big.id));
  assert.equal(r.ctx.credits.find((x) => x.kind === 'fall').status, 'pending');
  await assert.rejects(run((c, ctx) => engine.verifyDomino(c, ctx, big.id, alice)), { code: 'self_verify' });
  await run((c, ctx) => engine.verifyDomino(c, ctx, big.id, bob), bob);
  const { rows } = await pool.query("SELECT status FROM reward_ledger WHERE domino_id = $1 AND kind = 'fall'", [big.id]);
  assert.equal(rows[0].status, 'settled');
});

test('reopen reverses rewards, relocks unstarted successors and re-raises the parent', async () => {
  const { run, get, alice, mk } = await setup();
  const parent = await mk({ title: 'Parent' });
  const leaf = await mk({ title: 'Leaf', parentId: parent.id });
  const after = await mk({ title: 'After' });
  await run((c, ctx) => engine.addEdge(c, ctx, { fromId: leaf.id, toId: after.id }));
  await run((c, ctx) => engine.logExecution(c, ctx, leaf.id));
  assert.equal((await get(parent.id)).state, 'fallen');
  assert.equal((await get(after.id)).state, 'standing');

  await run((c, ctx) => engine.reopenDomino(c, ctx, leaf.id));
  const l = await get(leaf.id);
  assert.equal(l.state, 'standing');
  assert.equal(l.exec_done, 0);
  assert.equal((await get(after.id)).state, 'locked');
  assert.equal((await get(parent.id)).state, 'tipping');
  const { rows } = await pool.query(
    "SELECT coalesce(sum(points) FILTER (WHERE status = 'settled'), 0)::int AS pts FROM reward_ledger WHERE user_id = $1",
    [alice.id],
  );
  assert.equal(rows[0].pts, 0);
});

test('next-best ranks the domino that pushes the most work first', async () => {
  const { orgId, alice, run, mk } = await setup();
  const lonely = await mk({ title: 'Lonely', impact: 3, effortEstMin: 60 });
  const lever = await mk({ title: 'Lever', impact: 3, effortEstMin: 60 });
  for (let i = 0; i < 3; i++) {
    const s = await mk({ title: `S${i}`, impact: 5 });
    await run((c, ctx) => engine.addEdge(c, ctx, { fromId: lever.id, toId: s.id }));
  }
  const client = await pool.connect();
  try {
    const next = await nextBest(client, { orgId, userId: alice.id });
    assert.equal(next[0].id, lever.id);
    assert.match(next[0].reason, /pushes 3 dominoes downstream/);
    assert.ok(next.some((x) => x.id === lonely.id));
  } finally {
    client.release();
  }
});

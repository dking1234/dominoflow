// Phase 4: calibration, scheduling, critical path, Monte Carlo, replan, at-risk alerts.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { pool, tx } from '../src/db/pool.js';
import { migrate } from '../src/db/migrator.js';
import { createApp } from '../src/app.js';
import { createContext } from '../src/engine/context.js';
import { scanOrg } from '../src/engine/risk.js';
import {
  buildModel,
  schedule,
  simulate,
  criticalPath,
  summarize,
  summarizeRatios,
  baseline,
  driver,
  accuracy,
} from '../src/engine/forecast.js';

// ------------------------------------------------------------ pure engine

const NOW = Date.parse('2026-10-07T00:00:00Z');
const people = [
  { id: 'alice', name: 'Alice', capacity_hours_week: 35 }, // 5 h/day
  { id: 'bob', name: 'Bob', capacity_hours_week: 35 },
];
const exact = new Map([
  ['alice', { bias: 1, sigma: 0.0001 }],
  ['bob', { bias: 1, sigma: 0.0001 }],
]);
const D = (id, o = {}) => ({
  id,
  parent_id: 'P',
  title: id,
  state: 'standing',
  impact: 3,
  exec_required: 1,
  exec_done: 0,
  effort_est_min: 600, // 10 h
  owner_id: 'alice',
  assignees: [],
  progress: 0,
  ...o,
});
const P = D('P', { parent_id: null, effort_est_min: null });
const finishOf = (m, s, id) => s.finish[m.leafIndex.get(id)];
const startOf = (m, s, id) => s.start[m.leafIndex.get(id)];
const hoursOf = (m) => Float64Array.from(m.leaves, (l) => l.hours);

test('schedule: one person works items in turn; dependencies wait; ties go to what unblocks most', () => {
  const m = buildModel({
    dominoes: [P, D('A'), D('B', { owner_id: 'bob', effort_est_min: 300 }), D('C')],
    edges: [{ from_id: 'A', to_id: 'B', type: 'full' }],
    users: people,
    calib: exact,
    now: NOW,
  });
  const s = schedule(m, hoursOf(m));
  assert.deepEqual(
    ['A', 'B', 'C'].map((id) => [startOf(m, s, id), finishOf(m, s, id)]),
    [
      [0, 2], // A first: it unblocks B
      [2, 3],
      [2, 4], // C waits for Alice
    ],
  );
});

test('schedule: partial edges, join_any, shared work and unassigned work', () => {
  const m = buildModel({
    dominoes: [
      P,
      D('A'),
      D('B', { owner_id: null }), // nobody's: only the partial edge decides when it starts
      D('Q1', { owner_id: null, effort_est_min: 60 * 30 }), // unassigned: runs at 30 h/week (~4.29 h/day)
      D('Q2', { owner_id: 'bob', effort_est_min: 60 * 50 }),
      D('Pick', { owner_id: null, effort_est_min: 60 }),
    ],
    edges: [
      { from_id: 'A', to_id: 'B', type: 'partial', threshold: 0.5 },
      { from_id: 'Q1', to_id: 'Pick', type: 'join_any' },
      { from_id: 'Q2', to_id: 'Pick', type: 'join_any' },
    ],
    users: people,
    calib: exact,
    now: NOW,
  });
  const s = schedule(m, hoursOf(m));
  assert.equal(startOf(m, s, 'B'), 1); // half of A's 2 days
  assert.ok(Math.abs(startOf(m, s, 'Pick') - 7) < 1e-9); // Q1 done after 30h at 30h/week = 7 days, before Q2

  // Shared work: 10h split between two free people at 5h/day each takes 1 day, not 2.
  const pair = buildModel({
    dominoes: [P, D('Pair', { assignees: ['alice', 'bob'] })],
    edges: [],
    users: people,
    calib: exact,
    now: NOW,
  });
  const ps = schedule(pair, hoursOf(pair));
  assert.equal(finishOf(pair, ps, 'Pair'), 1);
});

test('critical path: slack is zero on the chain that sets the end date', () => {
  const m = buildModel({
    dominoes: [P, D('A'), D('B', { owner_id: 'bob', effort_est_min: 300 }), D('C', { owner_id: 'bob', effort_est_min: 300 })],
    edges: [{ from_id: 'A', to_id: 'B', type: 'full' }],
    users: people,
    calib: exact,
    now: NOW,
  });
  const cp = criticalPath(m);
  assert.equal(cp.get('A').critical, true);
  assert.equal(cp.get('B').critical, true);
  assert.equal(cp.get('C').critical, false);
  assert.equal(Math.round(cp.get('C').slack * 10) / 10, 2); // C (1 day) could end at day 3
});

test('Monte Carlo is reproducible with a seed and honours calibration', () => {
  const dominoes = [P, D('A'), D('B'), D('C')];
  const m = buildModel({ dominoes, edges: [], users: people, now: NOW });
  const a = summarize(m, simulate(m, { runs: 500, seed: 1 }), 'P');
  const b = summarize(m, simulate(m, { runs: 500, seed: 1 }), 'P');
  assert.equal(a.p50, b.p50);
  assert.ok(Math.abs(a.p50Days - 6) < 0.6, `alice does 30h at 5h/day ≈ 6 days, got ${a.p50Days}`);
  assert.ok(a.p90Days > a.p50Days);

  const slow = new Map([['alice', { bias: 2, sigma: 0.2 }]]);
  const m2 = buildModel({ dominoes, edges: [], users: people, calib: slow, now: NOW });
  const c = summarize(m2, simulate(m2, { runs: 500, seed: 1 }), 'P');
  assert.ok(Math.abs(c.p50Days - 12) < 1.2, `twice as slow ≈ 12 days, got ${c.p50Days}`);
});

test('on-time probability and the person whose queue sets the date', () => {
  const dominoes = [{ ...P, due_at: new Date(NOW + 5 * 864e5).toISOString() }, D('A'), D('B'), D('C')];
  const m = buildModel({ dominoes, edges: [], users: people, now: NOW });
  const s = summarize(m, simulate(m, { runs: 500, seed: 3 }), 'P');
  assert.ok(s.onTime < 0.3, `30h of Alice's work cannot fit in 5 days, got ${s.onTime}`);
  const d = driver(m, baseline(m), 'P');
  assert.equal(d.personName, 'Alice');
  assert.ok(d.waitsForPersonDays >= 3.9);
});

test('calibration needs 3 samples, then uses the median ratio, clamped', () => {
  assert.deepEqual(summarizeRatios([2, 2]), { bias: 1, sigma: 0.35, samples: 2, calibrated: false });
  const c = summarizeRatios([1.2, 1.5, 1.4, 9]);
  assert.equal(c.bias, 1.45);
  assert.equal(c.calibrated, true);
  assert.equal(summarizeRatios([5, 6, 7]).bias, 3);
});

// ------------------------------------------------------------ through the API

let server;
let base;
before(async () => {
  await migrate({ quiet: true });
  server = http.createServer(createApp()).listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
});
after(async () => {
  server.close();
  await pool.end();
});

let n = 0;
function as(token) {
  const call = async (method, path, body) => {
    const r = await fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, data: r.status === 204 ? null : await r.json().catch(() => null) };
  };
  return { get: (p) => call('GET', p), post: (p, b) => call('POST', p, b ?? {}), put: (p, b) => call('PUT', p, b), patch: (p, b) => call('PATCH', p, b) };
}
async function register(body) {
  n += 1;
  const r = await as(null).post('/auth/register', { password: 'Tester-pass-2026', ...body });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return { ...r.data.user, api: as(r.data.token) };
}
async function invite(admin, role = 'member') {
  const email = `p4-${Date.now()}-${(n += 1)}@t.io`;
  const inv = await admin.api.post('/invites', { email, role });
  const token = new URL(inv.data.invite.link).searchParams.get('invite');
  return register({ name: `${role}${n}`, email, inviteToken: token });
}

/** A plan with all work on the admin and a free colleague: late for its deadline. */
async function latePlan() {
  const admin = await register({ name: 'Asha', email: `asha-${Date.now()}-${(n += 1)}@t.io`, orgName: 'P4' });
  const bob = await invite(admin);
  await admin.api.patch(`/users/${admin.id}`, { capacityHoursWeek: 35 });
  await bob.api.patch(`/users/${bob.id}`, { capacityHoursWeek: 35 });
  const due = new Date(Date.now() + 4.5 * 864e5).toISOString();
  const plan = (await admin.api.post('/dominoes', { title: 'Quarterly report', dueAt: due })).data.domino;
  const kids = [];
  for (const t of ['Pull data', 'Clean data', 'Draft findings', 'Make charts']) {
    kids.push((await admin.api.post('/dominoes', { title: t, parentId: plan.id, effortEstMin: 600 })).data.domino);
  }
  await admin.api.post('/dominoes', { title: 'Nice cover page', parentId: plan.id, effortEstMin: 240, impact: 1 });
  return { admin, bob, plan, kids };
}

test('GET /forecasts and /forecasts/:id: dates, chances, driver, critical path', async () => {
  const { admin, plan } = await latePlan();
  const list = await admin.api.get('/forecasts');
  assert.equal(list.status, 200);
  const p = list.data.plans.find((x) => x.id === plan.id);
  assert.ok(p.onTime < 0.3, `44h on one person in 4.5 days should be late, got ${p.onTime}`);
  assert.equal(p.driver.personName, 'Asha');
  assert.ok(new Date(p.p90) > new Date(p.p50));

  const detail = await admin.api.get(`/forecasts/${plan.id}`);
  assert.equal(detail.data.items.length, 5);
  assert.equal(detail.data.histogram.reduce((s, b) => s + b.count, 0), detail.data.assumptions.runs);
  const snap = await pool.query('SELECT count(*)::int AS n FROM forecast_snapshots WHERE root_id = $1', [plan.id]);
  assert.equal(snap.rows[0].n, 1); // one per plan per day, however often it is viewed
});

test('a late plan raises an at-risk alert; replan options are measured; applying one helps', async () => {
  const { admin, bob, plan } = await latePlan();
  const ctx = createContext({ orgId: admin.orgId, actorId: null });
  const scan = await tx((c) => scanOrg(c, ctx));
  const alert = scan.raised.find((r) => r.kind === 'at_risk');
  assert.ok(alert, 'at-risk alert raised');
  assert.match(alert.message, /% likely to finish by/);

  const prop = await admin.api.post(`/replan/${plan.id}`);
  assert.equal(prop.status, 200);
  const kinds = prop.data.options.map((o) => o.kind);
  assert.ok(kinds.includes('rebalance'), kinds.join());
  assert.ok(kinds.includes('deadline'));
  const reb = prop.data.options.find((o) => o.kind === 'rebalance');
  assert.ok(reb.gain.p90Days >= 1, `moving work to the free colleague should pull P90 in, got ${reb.gain.p90Days}`);
  assert.ok(reb.changes.every((c) => c.userIds[0] === bob.id));

  // A member who doesn't own the plan cannot apply it; changes must stay inside the plan.
  assert.equal((await bob.api.post(`/replan/${plan.id}/apply`, { changes: reb.changes })).status, 403);
  const outside = (await admin.api.post('/dominoes', { title: 'Elsewhere' })).data.domino;
  const bad = await admin.api.post(`/replan/${plan.id}/apply`, { changes: [{ type: 'archive', dominoId: outside.id }] });
  assert.equal(bad.status, 422);

  const applied = await admin.api.post(`/replan/${plan.id}/apply`, { changes: reb.changes });
  assert.equal(applied.status, 200);
  assert.ok(applied.data.forecast.p90Days < prop.data.before.p90Days);
  const assigned = await pool.query('SELECT count(*)::int AS n FROM assignments WHERE user_id = $1', [bob.id]);
  assert.equal(assigned.rows[0].n, reb.changes.length);

  // Moving the deadline clears the at-risk alert on the next scan.
  const dl = (await admin.api.post(`/replan/${plan.id}`)).data.options.find((o) => o.kind === 'deadline');
  if (dl) await admin.api.post(`/replan/${plan.id}/apply`, { changes: dl.changes });
  const again = await tx((c) => scanOrg(c, createContext({ orgId: admin.orgId, actorId: null })));
  const open = await pool.query("SELECT count(*)::int AS n FROM alerts WHERE domino_id = $1 AND kind = 'at_risk' AND resolved_at IS NULL", [plan.id]);
  assert.equal(open.rows[0].n, 0, JSON.stringify(again));
});

test('calibration from logged minutes stretches forecasts for that person', async () => {
  const admin = await register({ name: 'Slow Sam', email: `sam-${Date.now()}-${(n += 1)}@t.io` });
  for (let i = 0; i < 3; i++) {
    const d = (await admin.api.post('/dominoes', { title: `Past ${i}`, effortEstMin: 60 })).data.domino;
    await admin.api.post(`/dominoes/${d.id}/executions`, { minutes: 120 });
  }
  const cal = (await admin.api.get('/calibration')).data.calibration[admin.id];
  assert.equal(cal.bias, 2);
  assert.equal(cal.samples, 3);
  const plan = (await admin.api.post('/dominoes', { title: 'Next job' })).data.domino;
  await admin.api.post('/dominoes', { title: 'Step', parentId: plan.id, effortEstMin: 600 });
  const f = await admin.api.get(`/forecasts/${plan.id}`);
  assert.equal(f.data.items[0].hours, 20); // 10h estimate x 2
});

test('next-best explains critical-path work', async () => {
  const admin = await register({ name: 'Cara', email: `cara-${Date.now()}-${(n += 1)}@t.io` });
  const plan = (await admin.api.post('/dominoes', { title: 'Plan' })).data.domino;
  const a = (await admin.api.post('/dominoes', { title: 'Long chain start', parentId: plan.id, effortEstMin: 600 })).data.domino;
  const b = (await admin.api.post('/dominoes', { title: 'Chain end', parentId: plan.id, effortEstMin: 600 })).data.domino;
  await admin.api.post('/dominoes', { title: 'Side task', parentId: plan.id, effortEstMin: 30 });
  await admin.api.post('/edges', { fromId: a.id, toId: b.id });
  const next = (await admin.api.get('/me/next')).data.next;
  assert.match(next.find((x) => x.title === 'Long chain start').reason, /on the critical path/);
  assert.doesNotMatch(next.find((x) => x.title === 'Side task').reason, /critical/);
});

test('accuracy: finished plans whose P90 landed within 15% count as hits', async () => {
  const admin = await register({ name: 'Acc', email: `acc-${Date.now()}-${(n += 1)}@t.io` });
  const mk = async (title) => (await admin.api.post('/dominoes', { title })).data.domino;
  const good = await mk('On target');
  const bad = await mk('Way off');
  // Forecast made 10 days ago; good finished 1 day after its P90, bad 8 days after.
  for (const [d, lateDays] of [
    [good, 1],
    [bad, 8],
  ]) {
    await pool.query(
      `INSERT INTO forecast_snapshots (org_id, root_id, made_at, made_on, p50_at, p90_at)
       VALUES ($1, $2, now() - interval '10 days', current_date - 10, now() - interval '3 days', now() - interval '${lateDays + 0} days' - interval '0 days')`,
      [admin.orgId, d.id],
    );
    await pool.query("UPDATE dominoes SET state = 'fallen', fell_at = now() WHERE id = $1", [d.id]);
    await pool.query(`UPDATE forecast_snapshots SET p90_at = now() - interval '${lateDays} days' WHERE root_id = $1`, [d.id]);
  }
  const client = await pool.connect();
  try {
    const acc = await accuracy(client, admin.orgId);
    assert.equal(acc.checks, 2);
    assert.equal(acc.hitRate, 0.5);
  } finally {
    client.release();
  }
});

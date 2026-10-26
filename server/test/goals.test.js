// Goals measured by their plans, and the portfolio of all plans.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.VERIFY_EMAIL = 'false';
const { pool } = await import('../src/db/pool.js');
const { migrate } = await import('../src/db/migrator.js');
const { createApp } = await import('../src/app.js');

let server;
let origin;
before(async () => {
  await migrate({ quiet: true });
  server = http.createServer(createApp()).listen(0);
  origin = `http://127.0.0.1:${server.address().port}/api/v1`;
});
after(async () => {
  server.close();
  await pool.end();
});
const call = async (method, p, token, json) => {
  const r = await fetch(`${origin}${p}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: json ? JSON.stringify(json) : undefined });
  return { status: r.status, data: r.status === 204 ? null : await r.json() };
};
const s = () => `${Date.now()}${Math.floor(Math.random() * 1e5)}`;

test('portfolio lists every plan with progress, forecast and health; goals roll up their plans', async () => {
  const a = (await call('POST', '/auth/register', null, { name: 'Gail Goals', email: `gg-${s()}@t.io`, password: 'Tester-pass-2026', orgName: `G ${s()}` })).data;
  const t = a.token;
  const p1 = (await call('POST', '/dominoes', t, { title: 'Launch app' })).data.domino;
  const k1 = (await call('POST', '/dominoes', t, { title: 'Build', parentId: p1.id, effortEstMin: 60 })).data.domino;
  await call('POST', '/dominoes', t, { title: 'Test', parentId: p1.id, effortEstMin: 60 });
  const p2 = (await call('POST', '/dominoes', t, { title: 'Hire 2 drivers' })).data.domino;
  const k2 = (await call('POST', '/dominoes', t, { title: 'Interview', parentId: p2.id })).data.domino;
  await call('POST', `/dominoes/${k1.id}/start`, t);
  await call('POST', `/dominoes/${k1.id}/executions`, t, {});

  const pf = (await call('GET', '/portfolio', t)).data;
  assert.equal(pf.summary.total, 2);
  const launch = pf.plans.find((p) => p.id === p1.id);
  assert.equal(launch.tasks, 2);
  assert.equal(launch.done, 1);
  assert.ok(launch.p50, 'has a forecast');
  assert.ok(['on_track', 'at_risk', 'off_track'].includes(launch.health));

  assert.equal((await call('POST', '/goals', t, { title: 'Q4: go live', planIds: [k1.id] })).data.code, 'bad_plan');
  const due = new Date(Date.now() + 60 * 864e5).toISOString().slice(0, 10);
  const g = await call('POST', '/goals', t, { title: 'Q4: go live in Dodoma', dueAt: due, planIds: [p1.id, p2.id] });
  assert.equal(g.status, 201);
  const goals = (await call('GET', '/goals', t)).data.goals;
  const goal = goals.find((x) => x.id === g.data.id);
  assert.equal(goal.plans.length, 2);
  assert.ok(goal.progress > 0 && goal.progress < 1);
  assert.ok(goal.chance > 0.5, 'two months is plenty');
  assert.equal(goal.status, 'on_track');
  assert.ok((await call('GET', '/portfolio', t)).data.plans.find((p) => p.id === p1.id).goals.includes('Q4: go live in Dodoma'));

  // finish everything → done
  await call('POST', `/dominoes/${k2.id}/start`, t);
  await call('POST', `/dominoes/${k2.id}/executions`, t, {});
  const test2 = (await call('GET', '/dominoes', t)).data.dominoes.find((d) => d.title === 'Test');
  await call('POST', `/dominoes/${test2.id}/start`, t);
  await call('POST', `/dominoes/${test2.id}/executions`, t, {});
  assert.equal((await call('GET', '/goals', t)).data.goals.find((x) => x.id === g.data.id).status, 'done');
  await call('PATCH', `/goals/${g.data.id}`, t, { title: 'Q4: live', planIds: [p2.id] });
  assert.equal((await call('GET', '/goals', t)).data.goals.find((x) => x.id === g.data.id).plans.length, 1);
  await call('DELETE', `/goals/${g.data.id}`, t);
  assert.ok(!(await call('GET', '/goals', t)).data.goals.some((x) => x.id === g.data.id));
});

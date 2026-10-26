// Dashboard metrics: counts, the daily series, week-over-week numbers and cycle time, scoped by plan.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { pool } from '../src/db/pool.js';
import { migrate } from '../src/db/migrator.js';
import { createApp } from '../src/app.js';

let server;
let origin;
before(async () => {
  await migrate({ quiet: true });
  server = http.createServer(createApp()).listen(0);
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server.close();
  await pool.end();
});

const call = async (method, path, token, json) => {
  const r = await fetch(`${origin}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: json ? JSON.stringify(json) : undefined,
  });
  return { status: r.status, data: r.status === 204 ? null : await r.json() };
};

test('metrics: counts, series, this week, cycle time, due soon, plan scope', async () => {
  const reg = await call('POST', '/api/v1/auth/register', null, { name: 'Mia', email: `m-${Date.now()}@t.io`, password: 'Tester-pass-2026', orgName: 'M' });
  const t = reg.data.token;
  const mk = async (body) => (await call('POST', '/api/v1/dominoes', t, body)).data.domino;

  const plan = await mk({ title: 'Plan' });
  const a = await mk({ title: 'A', parentId: plan.id });
  const b = await mk({ title: 'B', parentId: plan.id });
  await mk({ title: 'C', parentId: plan.id });
  const d = await mk({ title: 'D overdue', dueAt: new Date(Date.now() - 864e5).toISOString() });
  const e = await mk({ title: 'E', execRequired: 2 });
  const f = await mk({ title: 'F old' });

  for (const x of [a, e, f]) assert.equal((await call('POST', `/api/v1/dominoes/${x.id}/executions`, t, {})).status, 200);
  assert.equal((await call('POST', `/api/v1/dominoes/${b.id}/block`, t, {})).status, 200);
  // A took 10 hours this month; F took 20 hours and fell 40 days ago (outside the 28-day series).
  await pool.query(`UPDATE dominoes SET fell_at = now(), started_at = now() - interval '10 hours' WHERE id = $1`, [a.id]);
  await pool.query(`UPDATE dominoes SET fell_at = now() - interval '40 days', started_at = now() - interval '40 days 20 hours' WHERE id = $1`, [f.id]);

  const m = (await call('GET', '/api/v1/metrics', t)).data;
  assert.equal(m.counts.leaves, 6);
  assert.equal(m.counts.done, 2);
  assert.equal(m.counts.open, 4);
  assert.equal(m.counts.overdue, 1);
  assert.equal(m.counts.blocked, 1);
  assert.equal(m.counts.completion, 33);
  assert.equal(m.series.length, 28);
  assert.equal(m.series.at(-1).falls, 1); // A today; F is too old to show
  assert.equal(m.series.at(-1).executions, 3);
  assert.equal(m.series.at(-1).created, 6);
  assert.equal(m.doneThisWeek.value, 1);
  assert.equal(m.executions.today, 3);
  assert.equal(m.cycleTimeHours.value, 10);
  assert.equal(m.cycleTimeHours.previous, 20);
  assert.equal(m.cycleTimeHours.delta, -50);
  assert.equal(m.dueSoon[0].id, d.id);
  assert.equal(m.throughput.last14, 1);

  const p = (await call('GET', `/api/v1/metrics?rootId=${plan.id}`, t)).data;
  assert.equal(p.counts.leaves, 3);
  assert.equal(p.counts.done, 1);
  assert.equal(p.counts.blocked, 1);
  assert.equal(p.series.at(-1).executions, 1);

  const mine = (await call('GET', '/api/v1/metrics?scope=mine', t)).data;
  assert.equal(mine.counts.leaves, 6);
  assert.equal((await call('GET', '/api/v1/metrics?scope=nope', t)).status, 422);
});

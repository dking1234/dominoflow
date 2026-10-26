// Company report: period maths, delivery vs the previous period, people, prediction, risks, access, narrative.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { pool } from '../src/db/pool.js';
import { migrate } from '../src/db/migrator.js';
import { createApp } from '../src/app.js';
import { signToken } from '../src/middleware/auth.js';
import { insertUser } from './helpers.js';
import { resolvePeriod } from '../src/engine/report.js';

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

test('period presets', () => {
  assert.deepEqual(resolvePeriod('this-week', '2026-10-22'), { from: '2026-10-19', to: '2026-10-22', label: 'This week' });
  assert.deepEqual(resolvePeriod('last-week', '2026-10-22'), { from: '2026-10-12', to: '2026-10-18', label: 'Last week' });
  assert.deepEqual(resolvePeriod('last-month', '2026-03-10'), { from: '2026-02-01', to: '2026-02-28', label: 'Last month' });
  assert.deepEqual(resolvePeriod('this-quarter', '2026-11-05'), { from: '2026-10-01', to: '2026-11-05', label: 'This quarter' });
  assert.equal(resolvePeriod('custom', '2026-10-22', '2026-10-01', '2026-10-10').from, '2026-10-01');
  assert.equal(resolvePeriod('custom', '2026-10-22', '2026-10-10', '2026-10-01').label, 'Last 30 days'); // backwards → default
});

test('company report: delivery, people, portfolio with forecast and critical path, risks, findings, access', async () => {
  const reg = await call('POST', '/api/v1/auth/register', null, { name: 'Rita Lead', email: `rep-${Date.now()}@t.io`, password: 'Tester-pass-2026', orgName: 'Acme Reports' });
  const t = reg.data.token;
  const orgId = reg.data.user.orgId;
  const kim = await insertUser(pool, orgId, { name: 'Kim Member', email: `kim-${Date.now()}@t.io` });
  const mk = async (body) => (await call('POST', '/api/v1/dominoes', t, body)).data.domino;

  const plan = await mk({ title: 'Launch', level: 'objective', dueAt: new Date(Date.now() + 2 * 864e5).toISOString() });
  const a = await mk({ title: 'Write copy', parentId: plan.id, effortEstMin: 60 });
  const b = await mk({ title: 'Build site', parentId: plan.id, effortEstMin: 6000, dueAt: new Date(Date.now() - 864e5).toISOString() });
  await call('POST', '/api/v1/edges', t, { fromId: a.id, toId: b.id });
  const c = await mk({ title: 'Old chore', dueAt: new Date(Date.now() + 5 * 864e5).toISOString() });
  await call('PUT', `/api/v1/dominoes/${b.id}/assignees`, t, { userIds: [kim.id] });

  // A finishes now (on time, no deadline); the chore finished 40 days ago (previous period).
  assert.equal((await call('POST', `/api/v1/dominoes/${a.id}/executions`, t, {})).status, 200);
  assert.equal((await call('POST', `/api/v1/dominoes/${c.id}/executions`, t, {})).status, 200);
  await pool.query(`UPDATE dominoes SET started_at = now() - interval '6 hours' WHERE id = $1`, [a.id]);
  await pool.query(`UPDATE events SET created_at = now() - interval '40 days' WHERE domino_id = $1`, [c.id]);
  await pool.query(`UPDATE reward_ledger SET created_at = now() - interval '40 days' WHERE domino_id = $1`, [c.id]);
  await pool.query(`UPDATE executions SET created_at = now() - interval '40 days' WHERE domino_id = $1`, [c.id]);
  await pool.query(`UPDATE dominoes SET created_at = now() - interval '45 days' WHERE id = $1`, [c.id]);
  await pool.query(
    `INSERT INTO alerts (org_id, domino_id, kind, severity, message) VALUES ($1, $2, 'overdue', 'high', 'Build site is overdue')`,
    [orgId, b.id],
  );

  const r = await call('GET', '/api/v1/reports/company?preset=last-30', t);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const rep = r.data;
  assert.equal(rep.meta.workspace, 'Acme Reports');
  assert.equal(rep.meta.period.days, 30);
  assert.equal(rep.kpis.completed.value, 1);
  assert.equal(rep.kpis.completed.previous, 1);
  assert.equal(rep.kpis.completed.delta, 0);
  assert.equal(rep.kpis.created.value, 2); // a and b (c is older)
  assert.equal(rep.kpis.executions.value, 1);
  assert.equal(rep.kpis.executions.previous, 1);
  assert.equal(rep.kpis.cycleTimeHours.value, 6);
  assert.equal(rep.kpis.overdue, 1);
  assert.equal(rep.kpis.completion.total, 3);
  assert.equal(rep.kpis.completion.done, 2);
  assert.equal(rep.trend.length, 30);
  assert.equal(rep.trend.at(-1).completed, 1);

  // Portfolio: one plan, past-due risk (the deadline is close but 100h of work remains) with a critical item.
  assert.equal(rep.portfolio.length, 1);
  const p = rep.portfolio[0];
  assert.equal(p.title, 'Launch');
  assert.equal(p.tasks, 2);
  assert.equal(p.done, 1);
  assert.equal(p.completedInPeriod, 1);
  assert.equal(p.status, 'off-track');
  assert.ok(p.p90);
  assert.equal(p.critical[0].title, 'Build site');
  assert.deepEqual(p.critical[0].who, ['Kim Member']);
  assert.equal(p.driver.title, 'Build site');
  assert.equal(p.risks, 1);
  assert.equal(rep.prediction.offTrack, 1);

  assert.equal(rep.risks.open, 1);
  assert.equal(rep.risks.bySeverity.high, 1);
  assert.equal(rep.risks.items[0].title, 'Build site');
  assert.equal(rep.overdue[0].title, 'Build site');
  assert.deepEqual(rep.overdue[0].who, ['Kim Member']);

  const rita = rep.people.find((x) => x.name === 'Rita Lead');
  const kimRow = rep.people.find((x) => x.name === 'Kim Member');
  assert.equal(rita.completed, 1);
  assert.equal(rita.executions, 1);
  assert.equal(kimRow.open, 1);
  assert.equal(kimRow.overdue, 1);
  assert.ok(kimRow.utilization > 100, 'Kim holds 100h of work against a 40h-ish week');

  assert.ok(rep.findings.concerns.some((x) => /Launch/.test(x)));
  assert.ok(rep.findings.recommendations.some((x) => /Build site/.test(x)));
  assert.ok(rep.findings.recommendations.some((x) => /Rebalance \*\*Kim Member\*\*/.test(x)));
  assert.match(rep.summary, /Acme Reports finished 1 task/);

  // Narrative without an AI model = the computed findings.
  const n = await call('POST', '/api/v1/reports/company/narrative', t, { preset: 'last-30' });
  assert.equal(n.status, 200);
  assert.equal(n.data.mode, 'rules');
  assert.equal(n.data.summary, rep.summary);

  // Members can't see the company report; bad input is rejected.
  assert.equal((await call('GET', '/api/v1/reports/company', signToken(kim))).status, 403);
  assert.equal((await call('GET', '/api/v1/reports/company?preset=yearly', t)).status, 422);

  // Previous period alone.
  const lw = (await call('GET', `/api/v1/reports/company?preset=custom&from=${new Date(Date.now() - 45 * 864e5).toISOString().slice(0, 10)}&to=${new Date(Date.now() - 31 * 864e5).toISOString().slice(0, 10)}`, t)).data;
  assert.equal(lw.kpis.completed.value, 1);
  assert.equal(lw.meta.period.label, 'Custom');
});

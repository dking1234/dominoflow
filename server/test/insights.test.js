// Company report: all time, time to complete, data health, training data and exports.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
const superEmail = `rr-${Date.now()}@t.io`;
process.env.SUPER_ADMIN_EMAILS = superEmail; // training data lives in System settings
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
const call = async (method, path, token, json) => {
  const r = await fetch(`${origin}${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: json ? JSON.stringify(json) : undefined });
  const text = await r.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {
    /* JSON lines */
  }
  return { status: r.status, data, raw: text, headers: r.headers };
};
const H = 36e5;

test('time to complete, data health and training readiness; all-time period; JSONL exports', async () => {
  const reg = await call('POST', '/auth/register', null, { name: 'Rita Report', email: superEmail, password: 'Tester-pass-2026', orgName: 'Reports' });
  const t = reg.data.token;
  const mk = async (body) => (await call('POST', '/dominoes', t, body)).data.domino;
  // Two real tasks: created, waited, then worked for a while.
  const a = await mk({ title: 'Write the brochure', effortEstMin: 120, execSteps: ['Draft', 'Review'] });
  const b = await mk({ title: 'Plan the launch event', effortEstMin: 60 });
  const now = Date.now();
  await pool.query("UPDATE dominoes SET created_at = $2, started_at = $3, fell_at = $4, state = 'fallen' WHERE id = $1", [a.id, new Date(now - 30 * H), new Date(now - 26 * H), new Date(now - 22 * H)]);
  await pool.query("UPDATE dominoes SET created_at = $2, started_at = $3, fell_at = $4, state = 'fallen' WHERE id = $1", [b.id, new Date(now - 10 * H), new Date(now - 8 * H), new Date(now - 7 * H)]);
  // One clicked through: started and finished in the same minute.
  const c = await mk({ title: 'Tick box', effortEstMin: 30 });
  await pool.query("UPDATE dominoes SET started_at = now() - interval '1 minute', fell_at = now(), state = 'fallen' WHERE id = $1", [c.id]);
  await mk({ title: 'Open with no estimate' });

  const r = await call('GET', '/reports/company?preset=all-time', t);
  assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 300));
  assert.equal(r.data.meta.period.label, 'All time');
  const tm = r.data.timing;
  assert.equal(tm.finished, 3);
  assert.equal(tm.measured, 2);
  assert.equal(tm.clickedThrough, 1);
  const brochure = tm.tasks.find((x) => x.title === 'Write the brochure');
  assert.equal(brochure.waitHours, 4);
  assert.equal(brochure.doingHours, 4);
  assert.equal(brochure.estimateHours, 4, '2 hours per step x 2 steps');
  assert.equal(brochure.vsEstimate, 1);
  assert.equal(tm.medianDoingHours, 2.5);
  assert.equal(tm.people[0].tasks, 2);

  // Data health and training data are no longer in the report people see; super admins find them in System settings.
  assert.equal(r.data.dataHealth, undefined);
  assert.equal(r.data.training, undefined);
  const me = (await call('GET', '/auth/me', t)).data.user;
  const sys = (await call('GET', `/system/training?orgId=${me.orgId}`, t)).data;
  const dh = sys.dataHealth;
  const est = dh.items.find((i) => i.key === 'estimates');
  assert.deepEqual([est.have, est.of], [3, 4]);
  const timed = dh.items.find((i) => i.key === 'timed');
  assert.deepEqual([timed.have, timed.of, timed.status], [2, 3, 'good']);
  assert.ok(dh.items.every((i) => i.how && i.why));
  assert.ok(dh.score >= 0 && dh.score <= 100);

  const tr = sys.readiness;
  assert.equal(tr.find((x) => x.key === 'steps').have, 1);
  assert.equal(tr.find((x) => x.key === 'estimates').have, 2);

  const steps = await call('GET', `/system/training/${me.orgId}/steps`, t);
  assert.equal(steps.status, 200);
  assert.match(steps.headers.get('content-disposition'), /dominoflow-steps-.*\.jsonl/);
  const line = JSON.parse(steps.raw.trim().split('\n')[0]);
  assert.deepEqual(JSON.parse(line.messages[1].content), { steps: ['Draft', 'Review'] });
  const estimates = (await call('GET', `/system/training/${me.orgId}/estimates`, t)).raw.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(estimates.length, 2, 'clicked-through tasks are left out');
  assert.equal((await call('GET', `/system/training/${me.orgId}/nope`, t)).status, 422);
});

test('training data is for super admins only', async () => {
  const reg = await call('POST', '/auth/register', null, { name: 'Lead Lou', email: `ll-${Date.now()}@t.io`, password: 'Tester-pass-2026', orgName: 'Lou Co' });
  assert.equal((await call('GET', '/system/training', reg.data.token)).status, 403);
  assert.equal((await call('GET', '/reports/training/steps', reg.data.token)).status, 404);
});

// Plan templates (built in, saved from a plan, started with dates) and plan docs.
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

test('built-in template: a whole plan with links and dates from the start day', async () => {
  const a = (await call('POST', '/auth/register', null, { name: 'Tom Templates', email: `tt-${s()}@t.io`, password: 'Tester-pass-2026' })).data;
  const t = a.token;
  const list = (await call('GET', '/templates', t)).data.templates;
  assert.ok(list.some((x) => x.id === 'builtin-launch'));
  const r = await call('POST', '/templates/builtin-event/use', t, { title: 'Farmers day', start: '2026-12-01' });
  assert.equal(r.status, 201);
  const all = (await call('GET', '/dominoes', t)).data.dominoes;
  const root = all.find((d) => d.id === r.data.id);
  assert.equal(root.title, 'Farmers day');
  const kids = all.filter((d) => d.parent_id === root.id);
  assert.equal(kids.length, 6);
  const run = kids.find((d) => d.title === 'Run the event');
  assert.equal(run.priority, 'urgent');
  assert.equal(run.due_at.slice(0, 10), '2026-12-22');
  assert.equal(run.state, 'locked', 'waits for its blockers');
  assert.equal(kids.find((d) => d.title.startsWith('Transport')).exec_steps.length, 3);
  assert.equal((await call('GET', '/edges', t)).data.edges.length, 5);
});

test('save a plan as a template and start a copy; docs save, and a stale save is refused', async () => {
  const a = (await call('POST', '/auth/register', null, { name: 'Sara Save', email: `sa-${s()}@t.io`, password: 'Tester-pass-2026' })).data;
  const t = a.token;
  const p = (await call('POST', '/dominoes', t, { title: 'Monthly report', dueAt: new Date(Date.now() + 10 * 864e5).toISOString() })).data.domino;
  const k1 = (await call('POST', '/dominoes', t, { title: 'Collect numbers', parentId: p.id, effortEstMin: 120, priority: 'high', execSteps: ['Sales', 'Costs'] })).data.domino;
  const k2 = (await call('POST', '/dominoes', t, { title: 'Write summary', parentId: p.id })).data.domino;
  await call('POST', '/edges', t, { fromId: k1.id, toId: k2.id });
  const saved = await call('POST', '/templates', t, { fromId: p.id, description: 'Every month' });
  assert.equal(saved.data.template.taskCount, 2);
  const used = await call('POST', `/templates/${saved.data.template.id}/use`, t, { title: 'November report' });
  const all = (await call('GET', '/dominoes', t)).data.dominoes;
  const copy = all.filter((d) => d.parent_id === used.data.id);
  assert.deepEqual(copy.map((d) => d.title).sort(), ['Collect numbers', 'Write summary']);
  const c1 = copy.find((d) => d.title === 'Collect numbers');
  assert.equal(c1.priority, 'high');
  assert.deepEqual(c1.exec_steps, ['Sales', 'Costs']);
  assert.equal(copy.find((d) => d.title === 'Write summary').state, 'locked');

  // docs
  const d0 = (await call('GET', `/dominoes/${p.id}/doc`, t)).data;
  assert.equal(d0.doc, '');
  const w1 = await call('PUT', `/dominoes/${p.id}/doc`, t, { doc: '# Plan\n- numbers from finance', baseUpdatedAt: d0.updatedAt });
  assert.equal(w1.status, 200);
  const stale = await call('PUT', `/dominoes/${p.id}/doc`, t, { doc: 'older copy', baseUpdatedAt: null });
  assert.equal(stale.data.code, 'doc_conflict');
  const ok = await call('PUT', `/dominoes/${p.id}/doc`, t, { doc: '# Plan v2', baseUpdatedAt: w1.data.updatedAt });
  assert.equal(ok.status, 200);
  assert.equal((await call('GET', `/dominoes/${p.id}/doc`, t)).data.doc, '# Plan v2');
  await call('DELETE', `/templates/${saved.data.template.id}`, t);
  assert.ok(!(await call('GET', '/templates', t)).data.templates.some((x) => x.id === saved.data.template.id));
});

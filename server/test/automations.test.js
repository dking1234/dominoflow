// Rules: when a task is added / started / finished / blocked / ready, do something (assign, priority, due, notify, comment, add task).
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
const until = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 40));
  }
  return fn();
};

test('rules run after changes: finish → follow-up task + comment; added in a plan → priority, due, assignee; notify', async () => {
  const lead = (await call('POST', '/auth/register', null, { name: 'Rita Rules', email: `rr-${s()}@t.io`, password: 'Tester-pass-2026', orgName: `Rules ${s()}` })).data;
  const t = lead.token;
  const qa = (await call('POST', '/auth/register', null, { name: 'Quinn QA', email: `qa-${s()}@t.io`, password: 'Tester-pass-2026' })).data.user;
  await pool.query("INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'member')", [lead.user.orgId, qa.id]);
  const plan = (await call('POST', '/dominoes', t, { title: 'Website' })).data.domino;
  const other = (await call('POST', '/dominoes', t, { title: 'Other plan' })).data.domino;

  assert.equal((await call('POST', '/automations', t, { name: 'bad', trigger: 'nope', actions: [] })).status, 422);
  const r1 = await call('POST', '/automations', t, {
    name: 'Website tasks are urgent for QA',
    trigger: 'created',
    planId: plan.id,
    conditions: { titleContains: 'bug' },
    actions: [{ type: 'set_priority', priority: 'urgent' }, { type: 'set_due', days: 2 }, { type: 'assign', userIds: [qa.id] }, { type: 'notify', to: 'assignees', message: 'New bug for you' }],
  });
  assert.equal(r1.status, 201);
  await call('POST', '/automations', t, {
    name: 'Invoice after delivery',
    trigger: 'fell',
    conditions: { titleContains: 'deliver' },
    actions: [{ type: 'add_task', title: 'Send the invoice' }, { type: 'comment', text: 'Delivered, invoice task added' }],
  });

  const bug = (await call('POST', '/dominoes', t, { title: 'Fix login bug', parentId: plan.id })).data.domino;
  const row = await until(async () => {
    const r = (await pool.query("SELECT d.priority, d.due_at, (SELECT array_agg(user_id) FROM assignments WHERE domino_id = d.id) AS who FROM dominoes d WHERE id = $1", [bug.id])).rows[0];
    return r.priority === 'urgent' && r.who ? r : null;
  });
  assert.equal(row.priority, 'urgent');
  assert.deepEqual(row.who, [qa.id]);
  assert.ok(new Date(row.due_at) > new Date());
  const note = await until(async () => (await pool.query("SELECT 1 FROM notifications WHERE user_id = $1 AND kind = 'automation'", [qa.id])).rowCount);
  assert.ok(note);
  // not in the plan, or no "bug": untouched
  const plain = (await call('POST', '/dominoes', t, { title: 'Write copy', parentId: plan.id })).data.domino;
  const outside = (await call('POST', '/dominoes', t, { title: 'Another bug', parentId: other.id })).data.domino;
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await pool.query('SELECT priority FROM dominoes WHERE id = $1', [plain.id])).rows[0].priority, 'normal');
  assert.equal((await pool.query('SELECT priority FROM dominoes WHERE id = $1', [outside.id])).rows[0].priority, 'normal');

  // finishing "Deliver site" adds a follow-up beside it and a comment; rules don't trigger rules
  const deliver = (await call('POST', '/dominoes', t, { title: 'Deliver site', parentId: plan.id })).data.domino;
  await call('POST', `/dominoes/${deliver.id}/start`, t);
  await call('POST', `/dominoes/${deliver.id}/executions`, t, {});
  const follow = await until(async () => (await pool.query("SELECT id, parent_id FROM dominoes WHERE title = 'Send the invoice' AND org_id = $1", [lead.user.orgId])).rows[0]);
  assert.equal(follow.parent_id, plan.id);
  assert.ok(await until(async () => (await pool.query("SELECT 1 FROM comments WHERE domino_id = $1 AND body LIKE '%invoice task added%'", [deliver.id])).rowCount));

  const list = (await call('GET', '/automations', t)).data;
  assert.equal(list.rules.length, 2);
  assert.ok(list.rules.find((r) => r.name === 'Invoice after delivery').runCount >= 1);
  assert.ok(list.triggers.length >= 5);
  // switch off, members can't manage
  const id = list.rules[0].id;
  assert.equal((await call('PATCH', `/automations/${id}`, t, { enabled: false })).data.rule.enabled, false);
  const qt = (await call('POST', `/workspaces/${lead.user.orgId}/switch`, (await call('POST', '/auth/login', null, { email: (await pool.query('SELECT email FROM users WHERE id = $1', [qa.id])).rows[0].email, password: 'Tester-pass-2026' })).data.token)).data.token;
  assert.equal((await call('GET', '/automations', qt)).status, 403);
  assert.equal((await call('DELETE', `/automations/${id}`, t)).status, 204);
});

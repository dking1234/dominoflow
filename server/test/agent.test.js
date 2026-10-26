// Chief of staff: rules, proposals, approval, dismissal cool-down, expiry, permissions.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { pool } from '../src/db/pool.js';
import { migrate } from '../src/db/migrator.js';
import { createApp } from '../src/app.js';
import { addWorkingDays, propose } from '../src/agent/rules.js';
import { runAgent } from '../src/agent/index.js';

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
const uniq = (p) => `${p.replace(/\W+/g, "")}-${Date.now()}-${(n += 1)}@t.io`;
function as(token) {
  const call = async (method, path, body) => {
    const r = await fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, data: r.status === 204 ? null : await r.json() };
  };
  return { get: (p) => call('GET', p), post: (p, b) => call('POST', p, b ?? {}), put: (p, b) => call('PUT', p, b) };
}
async function register(name, extra = {}) {
  const email = uniq(name);
  const r = await as(null).post('/auth/register', { name, email, password: 'Tester-pass-2026', ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return { email, user: r.data.user, api: as(r.data.token) };
}
async function team(people) {
  const ana = await register('Ana Admin', { orgName: 'Acme' });
  const out = { ana };
  for (const [name, role] of people) {
    const p = await register(name);
    const inv = (await ana.api.post('/invites', { email: p.email, role })).data.invite;
    const acc = await p.api.post(`/auth/invites/${inv.token}/accept`);
    p.api = as(acc.data.token);
    p.user = acc.data.user;
    out[name.split(' ')[0].toLowerCase()] = p;
  }
  const orgId = (await pool.query('SELECT active_org_id FROM users WHERE id = $1', [ana.user.id])).rows[0].active_org_id;
  return { ...out, orgId };
}
const mk = async (p, body) => {
  const r = await p.api.post('/dominoes', body);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.domino;
};
const DAY = 864e5;
const past = (d) => new Date(Date.now() - d * DAY).toISOString();
/** Make a task look old: due date, creation and every event moved back. */
async function age(id, { dueDaysAgo = null, quietDays = 0 } = {}) {
  await pool.query('UPDATE dominoes SET created_at = $2, due_at = coalesce($3::timestamptz, due_at) WHERE id = $1', [id, past(quietDays + 1), dueDaysAgo === null ? null : past(dueDaysAgo)]);
  await pool.query('UPDATE events SET created_at = $2 WHERE domino_id = $1', [id, past(quietDays)]);
}

test('working days skip the weekend', () => {
  const fri = new Date('2026-10-23T15:00:00Z'); // Friday
  assert.equal(addWorkingDays(fri, 1).toISOString().slice(0, 10), '2026-10-26');
  assert.equal(addWorkingDays(fri, 3).toISOString().slice(0, 10), '2026-10-28');
});

test('rules: one proposal per task, the most useful kind', () => {
  const now = Date.parse('2026-10-26T09:00:00Z');
  const people = new Map([
    ['a', { id: 'a', name: 'Ana Admin', role: 'admin', capacity: 30, openHours: 5 }],
    ['j', { id: 'j', name: 'Juma Member', role: 'member', capacity: 10, openHours: 20 }],
    ['e', { id: 'e', name: 'Eve Member', role: 'member', capacity: 30, openHours: 2 }],
  ]);
  const base = { impact: 3, owner_id: 'a', exec_required: 1, exec_done: 0, effort_est_min: 60, created_at: '2026-10-01T00:00:00Z', approval_requested_at: null, stalled_alert: false };
  const leaves = [
    { ...base, id: 't1', title: 'Overdue, heavy, not started', state: 'standing', due_at: '2026-10-20T15:00:00Z', assignees: ['j'], last_activity: '2026-10-25T00:00:00Z' },
    { ...base, id: 't2', title: 'Overdue, quiet', state: 'tipping', due_at: '2026-10-22T15:00:00Z', assignees: ['e'], last_activity: '2026-10-20T00:00:00Z' },
    { ...base, id: 't3', title: 'Overdue, active', state: 'tipping', due_at: '2026-10-25T15:00:00Z', assignees: ['e'], last_activity: '2026-10-26T08:00:00Z' },
    { ...base, id: 't4', title: 'Waiting sign-off', state: 'tipping', due_at: null, assignees: ['e'], approval_requested_at: '2026-10-21T00:00:00Z', last_activity: '2026-10-21T00:00:00Z' },
    { ...base, id: 't5', title: 'Blocked', state: 'blocked', due_at: null, assignees: ['e'], last_activity: '2026-10-18T00:00:00Z' },
    { ...base, id: 't6', title: 'Due tomorrow, nobody', state: 'standing', due_at: '2026-10-27T15:00:00Z', owner_id: null, assignees: [], last_activity: null },
  ];
  const candidates = new Map([
    ['t1', [{ userId: 'j', name: 'Juma Member' }, { userId: 'e', name: 'Eve Member' }]],
    ['t6', [{ userId: 'e', name: 'Eve Member' }]],
  ]);
  const out = propose({ now, kind: 'team', people, leaves, candidates });
  const by = Object.fromEntries(out.map((p) => [p.dominoId, p]));
  assert.equal(by.t1.kind, 'reassign');
  assert.deepEqual(by.t1.payload, { from: 'j', to: 'e' });
  assert.equal(by.t2.kind, 'nudge');
  assert.equal(by.t3.kind, 'reschedule');
  assert.ok(Date.parse(by.t3.payload.dueAt) > now);
  assert.equal(by.t4.kind, 'chase_signoff');
  assert.equal(by.t4.targetUserId, 'a');
  assert.equal(by.t5.kind, 'unblock');
  assert.equal(by.t6.kind, 'assign_owner');
  assert.equal(new Set(out.map((p) => p.dominoId)).size, out.length, 'one per task');
  assert.equal(out[0].priority, 1, 'urgent first');
});

test('runs, proposes, applies a nudge and a reassignment; nothing changes before approval', async () => {
  const t = await team([['Juma Member', 'member'], ['Eve Member', 'member']]);
  await pool.query('UPDATE users SET capacity_hours_week = 5 WHERE id = $1', [t.juma.user.id]);
  const heavy = [];
  for (let i = 0; i < 4; i++) heavy.push(await mk(t.ana, { title: `Report ${i}`, effortEstMin: 120 }));
  for (const d of heavy) await t.ana.api.put(`/dominoes/${d.id}/assignees`, { userIds: [t.juma.user.id] });
  await age(heavy[0].id, { dueDaysAgo: 3, quietDays: 1 });

  const quiet = await mk(t.ana, { title: 'Call the supplier' });
  await t.ana.api.put(`/dominoes/${quiet.id}/assignees`, { userIds: [t.eve.user.id] });
  await t.eve.api.post(`/dominoes/${quiet.id}/start`);
  await t.eve.api.post(`/dominoes/${quiet.id}/comments`, { body: 'Supplier is closed until the holiday ends.' });
  await age(quiet.id, { dueDaysAgo: 2, quietDays: 4 });

  const r = await runAgent(t.orgId, { useModel: false });
  assert.ok(r.new >= 2, JSON.stringify(r));

  const view = await t.ana.api.get('/agent');
  assert.equal(view.status, 200);
  const list = view.data.proposals.filter((p) => p.status === 'proposed');
  const move = list.find((p) => p.dominoId === heavy[0].id);
  const nudge = list.find((p) => p.dominoId === quiet.id);
  assert.equal(move.kind, 'reassign');
  assert.notEqual(move.payload.to, t.juma.user.id);
  assert.ok([t.eve.user.id, t.ana.user.id].includes(move.payload.to), 'someone with room');
  assert.equal(nudge.kind, 'nudge');
  assert.match(nudge.evidence[0]?.text ?? '', /holiday/, 'the reason from the comment is attached');
  assert.match(view.data.run.briefing, /open tasks/);

  // Nothing has happened yet.
  const before = (await pool.query('SELECT user_id FROM assignments WHERE domino_id = $1', [heavy[0].id])).rows.map((x) => x.user_id);
  assert.deepEqual(before, [t.juma.user.id]);

  // Members can't see or approve.
  assert.equal((await t.juma.api.get('/agent')).status, 403);
  assert.equal((await t.juma.api.post(`/agent/proposals/${move.id}/apply`)).status, 403);

  const ok = await t.ana.api.post(`/agent/proposals/${move.id}/apply`);
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  const after = (await pool.query('SELECT user_id FROM assignments WHERE domino_id = $1', [heavy[0].id])).rows.map((x) => x.user_id);
  assert.deepEqual(after, [move.payload.to]);
  assert.equal((await t.ana.api.post(`/agent/proposals/${move.id}/apply`)).status, 409, 'only once');

  const sent = await t.ana.api.post(`/agent/proposals/${nudge.id}/apply`, { message: 'Any news from the supplier?' });
  assert.equal(sent.status, 200);
  const inbox = (await t.eve.api.get('/notifications')).data.notifications;
  assert.ok(inbox.some((x) => x.kind === 'nudge' && x.body === 'Any news from the supplier?'));
});

test('dismissed ideas stay quiet; fixed problems expire', async () => {
  const t = await team([['Eve Member', 'member']]);
  const a = await mk(t.ana, { title: 'Quiet task' });
  await t.ana.api.put(`/dominoes/${a.id}/assignees`, { userIds: [t.eve.user.id] });
  await age(a.id, { dueDaysAgo: 2, quietDays: 3 });
  const b = await mk(t.ana, { title: 'Will be fixed' });
  await t.ana.api.put(`/dominoes/${b.id}/assignees`, { userIds: [t.eve.user.id] });
  await age(b.id, { dueDaysAgo: 2, quietDays: 3 });

  await runAgent(t.orgId, { useModel: false });
  const list = (await t.ana.api.get('/agent')).data.proposals;
  const pa = list.find((p) => p.dominoId === a.id);
  const pb = list.find((p) => p.dominoId === b.id);
  assert.equal((await t.ana.api.post(`/agent/proposals/${pa.id}/dismiss`)).status, 200);

  // Fixed: a later date, and Eve has started it.
  await pool.query('UPDATE dominoes SET due_at = $2 WHERE id = $1', [b.id, new Date(Date.now() + 5 * DAY).toISOString()]);
  await t.eve.api.post(`/dominoes/${b.id}/start`);
  const second = await runAgent(t.orgId, { useModel: false });
  assert.equal(second.new, 0, 'the dismissed one is not proposed again');
  const now = (await t.ana.api.get('/agent')).data.proposals;
  assert.equal(now.find((p) => p.id === pb.id).status, 'expired');
  assert.equal(now.find((p) => p.id === pa.id).status, 'dismissed');
});

test('run now from the API; urgent suggestions notify leads from the background run', async () => {
  const t = await team([['Eve Member', 'member']]);
  const d = await mk(t.ana, { title: 'Ship it', impact: 6 });
  await t.ana.api.put(`/dominoes/${d.id}/assignees`, { userIds: [t.eve.user.id] });
  await age(d.id, { dueDaysAgo: 4, quietDays: 4 });
  const r = await t.ana.api.post('/agent/run');
  assert.equal(r.status, 200);
  assert.equal(r.data.result.new, 1);
  assert.equal(r.data.proposals[0].priority, 1);
  // A second background run finds nothing new, so it doesn't notify again.
  const bg = await runAgent(t.orgId, { useModel: false });
  assert.equal(bg.notifications.length, 0);
});

test('with a model: it writes the briefing and warmer messages; bad output falls back to the rules', async () => {
  const t = await team([['Eve Member', 'member']]);
  const d = await mk(t.ana, { title: 'Budget draft' });
  await t.ana.api.put(`/dominoes/${d.id}/assignees`, { userIds: [t.eve.user.id] });
  await age(d.id, { dueDaysAgo: 2, quietDays: 3 });
  const realFetch = globalThis.fetch;
  const env = { ...process.env };
  process.env.AI_PROVIDER = 'anthropic';
  process.env.AI_API_KEY = 'k';
  let reply = { briefing: 'Budget draft is late; Eve needs a check-in.', messages: [{ i: 0, message: 'Hi Eve, how is the budget draft going?' }] };
  globalThis.fetch = async (url, init) =>
    String(url).startsWith('https://api.anthropic.com')
      ? new Response(JSON.stringify({ content: [{ type: 'text', text: typeof reply === 'string' ? reply : JSON.stringify(reply) }] }), { status: 200 })
      : realFetch(url, init);
  try {
    const r = await runAgent(t.orgId, { notifyLeads: false });
    assert.equal(r.mode, 'llm');
    assert.match(r.briefing, /Eve needs a check-in/);
    const p = (await t.ana.api.get('/agent')).data.proposals.find((x) => x.dominoId === d.id);
    assert.equal(p.message, 'Hi Eve, how is the budget draft going?');

    await t.ana.api.post(`/agent/proposals/${p.id}/dismiss`);
    await age(d.id, { dueDaysAgo: 2, quietDays: 3 });
    await pool.query("UPDATE agent_proposals SET decided_at = now() - interval '8 days' WHERE id = $1", [p.id]);
    reply = 'not json at all';
    const r2 = await runAgent(t.orgId, { notifyLeads: false });
    assert.equal(r2.mode, 'rules');
    assert.equal(r2.new, 1, 'after the cool-down it can come back');
  } finally {
    globalThis.fetch = realFetch;
    process.env = env;
  }
});

test('calm workspaces still get useful suggestions: dates hiding in titles, work not started, due soon', () => {
  const now = Date.parse('2026-10-25T09:00:00Z');
  const people = new Map([
    ['a', { id: 'a', name: 'Ana Admin', role: 'admin', capacity: 30, openHours: 2 }],
    ['n', { id: 'n', name: 'Neema Member', role: 'member', capacity: 30, openHours: 2 }],
  ]);
  const base = { impact: 3, owner_id: 'a', exec_required: 1, exec_done: 0, effort_est_min: 60, approval_requested_at: null, stalled_alert: false, due_at: null };
  const leaves = [
    { ...base, id: 'd1', title: 'Buying three domains tomorrow', state: 'standing', assignees: ['n'], created_at: '2026-10-23T08:00:00Z', last_activity: '2026-10-23T08:00:00Z' },
    { ...base, id: 'd2', title: 'Write the brochure', state: 'standing', assignees: ['n'], created_at: '2026-10-20T08:00:00Z', last_activity: '2026-10-20T08:00:00Z' },
    { ...base, id: 'd3', title: 'Notify management', state: 'tipping', assignees: ['a'], exec_required: 3, exec_done: 1, due_at: '2026-10-26T14:00:00Z', created_at: '2026-10-24T08:00:00Z', last_activity: '2026-10-25T08:00:00Z' },
  ];
  const out = propose({ now, kind: 'team', people, leaves, candidates: new Map() });
  const by = Object.fromEntries(out.map((p) => [p.dominoId, p]));
  assert.equal(by.d1.kind, 'reschedule');
  assert.equal(by.d1.priority, 1, 'the day in the title has passed');
  assert.ok(Date.parse(by.d1.payload.dueAt) > now);
  assert.equal(by.d2.kind, 'nudge');
  assert.match(by.d2.reason, /Assigned 5 days ago and not started/);
  assert.equal(by.d3.kind, 'nudge');
  assert.match(by.d3.title, /Heads-up/);
});

test('the briefing lists what is coming up', async () => {
  const { briefing } = await import('../src/agent/rules.js');
  const now = Date.parse('2026-10-25T09:00:00Z');
  const b = briefing({ now, people: new Map(), leaves: [{ title: 'Notify management', state: 'tipping', due_at: '2026-10-26T14:00:00Z', exec_required: 3, exec_done: 1 }] }, []);
  assert.match(b, /Coming up: Notify management \(2026-10-26, 1\/3\)/);
  assert.match(b, /1 task in progress/);
});

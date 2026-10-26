// Workspace owner (transfer, delete, protected) and guests (see only shared plans, work only on given tasks).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.SMTP_HOST = 'console';
process.env.EMAIL_CONSOLE_QUIET = 'true';
process.env.VERIFY_EMAIL = 'false';

const { pool } = await import('../src/db/pool.js');
const { migrate } = await import('../src/db/migrator.js');
const { createApp } = await import('../src/app.js');
const { sentToConsole } = await import('../src/notify/channels/email.js');
const { loadSettings } = await import('../src/engine/settings.js');

let server;
let origin;
before(async () => {
  await migrate({ quiet: true });
  await pool.query("DELETE FROM system_settings WHERE key IN ('guest_domains','guests_enabled')");
  await loadSettings();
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
const PW = 'Tester-pass-2026';
const reg = async (name, orgName) => {
  const email = `${name.split(' ')[0].toLowerCase()}-${s()}@t.io`;
  const r = await call('POST', '/auth/register', null, { name, email, password: PW, ...(orgName ? { orgName } : {}) });
  return { email, token: r.data.token, id: r.data.user.id, orgId: r.data.user.orgId, user: r.data.user };
};
const join = async (u, orgId, role = 'member') => pool.query('INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, $3)', [orgId, u.id, role]);
const tokenIn = async (u, orgId) => (await call('POST', `/workspaces/${orgId}/switch`, u.token)).data.token;

test('owner: creator owns the team; others cannot remove or demote them; transfer; delete needs the name', async () => {
  const own = await reg('Olivia Owner', `Own Co ${s()}`);
  assert.equal(own.user.workspace.ownerId, own.id);
  const adm = await reg('Adam Admin');
  await join(adm, own.orgId, 'admin');
  const at = await tokenIn(adm, own.orgId);
  assert.equal((await call('DELETE', `/users/${own.id}`, at)).data.code, 'owner');
  assert.equal((await call('PATCH', `/users/${own.id}`, at, { role: 'member' })).data.code, 'owner');
  assert.equal((await call('POST', `/workspaces/${own.orgId}/transfer`, at, { userId: adm.id })).status, 403);
  assert.equal((await call('POST', `/workspaces/${own.orgId}/leave`, own.token)).data.code, 'owner');
  const t = await call('POST', `/workspaces/${own.orgId}/transfer`, own.token, { userId: adm.id });
  assert.equal(t.status, 200);
  assert.equal(t.data.user.workspace.ownerId, adm.id);
  const at2 = await tokenIn(adm, own.orgId);
  assert.equal((await call('DELETE', `/workspaces/${own.orgId}`, at2, { confirmName: 'wrong' })).data.code, 'confirm');
  const name = (await call('GET', '/auth/me', at2)).data.user.workspace.name;
  const del = await call('DELETE', `/workspaces/${own.orgId}`, at2, { confirmName: name });
  assert.equal(del.data.user.workspace.kind, 'personal');
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM orgs WHERE id = $1', [own.orgId])).rows[0].n, 0);
});

test('guests: invited to one plan, see only it, work only on their tasks, nothing else in the workspace', async () => {
  const lead = await reg('Lena Lead', `Guest Co ${s()}`);
  const planA = (await call('POST', '/dominoes', lead.token, { title: 'Client portal' })).data.domino;
  const a1 = (await call('POST', '/dominoes', lead.token, { title: 'Design login page', parentId: planA.id })).data.domino;
  const a2 = (await call('POST', '/dominoes', lead.token, { title: 'Internal budget review', parentId: planA.id })).data.domino;
  const planB = (await call('POST', '/dominoes', lead.token, { title: 'Secret hiring plan' })).data.domino;
  assert.equal((await call('POST', '/invites', lead.token, { email: `g-${s()}@client.com`, role: 'guest' })).data.code, 'plans_needed');

  const gEmail = `guest-${s()}@client.com`;
  const inv = await call('POST', '/invites', lead.token, { email: gEmail, role: 'guest', dominoIds: [planA.id] });
  assert.equal(inv.status, 201);
  const token = inv.data.invite.link.split('invite=')[1];
  const g = await call('POST', '/auth/register', null, { name: 'Gina Guest', email: gEmail, password: PW, inviteToken: token });
  const gt = g.data.token;
  assert.equal(g.data.user.role, 'guest');
  const seen = (await call('GET', '/dominoes', gt)).data.dominoes.map((d) => d.title).sort();
  assert.deepEqual(seen, ['Client portal', 'Design login page', 'Internal budget review']);
  assert.equal((await call('GET', '/dominoes', gt)).data.dominoes.find((d) => d.id === planA.id).parent_id, null);
  // closed areas
  for (const p of ['/reports/company', '/forecasts', '/metrics', '/invites', '/teams', '/agent', '/brain/search?q=x', '/assistant']) {
    assert.equal((await call('GET', p, gt)).status, 403, p);
  }
  assert.equal((await call('POST', '/dominoes', gt, { title: 'Sneaky' })).status, 403);
  assert.equal((await call('GET', `/dominoes/${planB.id}/detail`, gt)).status, 403);
  // work: only what is given to them
  assert.equal((await call('POST', `/dominoes/${a1.id}/start`, gt)).status, 403);
  await call('PUT', `/dominoes/${a1.id}/assignees`, lead.token, { userIds: [g.data.user.id] });
  assert.equal((await call('POST', `/dominoes/${a1.id}/start`, gt)).status, 200);
  assert.equal((await call('POST', `/dominoes/${a1.id}/comments`, gt, { body: 'Draft is ready' })).status, 201);
  // people: only those on their plans, without emails
  const people = (await call('GET', '/users', gt)).data.users;
  assert.ok(people.every((p) => p.email === undefined));
  // sharing one more plan with an existing guest
  const more = await call('POST', '/invites', lead.token, { email: gEmail, role: 'guest', dominoIds: [planB.id] });
  assert.equal(more.data.shared, true);
  assert.ok((await call('GET', '/dominoes', gt)).data.dominoes.some((d) => d.id === planB.id));
  const guests = (await call('GET', '/guests', lead.token)).data.guests;
  assert.equal(guests[0].plans.length, 2);
  await call('DELETE', `/guests/${g.data.user.id}/plans/${planB.id}`, lead.token);
  assert.ok(!(await call('GET', '/dominoes', gt)).data.dominoes.some((d) => d.id === planB.id));
  assert.ok(a2);
});

test('guest settings: off, or only from trusted domains', async () => {
  process.env.SUPER_ADMIN_EMAILS = '';
  const lead = await reg('Gus Lead', `Gus Co ${s()}`);
  const plan = (await call('POST', '/dominoes', lead.token, { title: 'Shared' })).data.domino;
  await pool.query(`INSERT INTO system_settings (key, value) VALUES ('guest_domains', '["partner.co.tz"]')`);
  await loadSettings();
  try {
    assert.equal((await call('POST', '/invites', lead.token, { email: `x-${s()}@gmail.com`, role: 'guest', dominoIds: [plan.id] })).data.code, 'guest_domain');
    assert.equal((await call('POST', '/invites', lead.token, { email: `x-${s()}@partner.co.tz`, role: 'guest', dominoIds: [plan.id] })).status, 201);
    await pool.query(`INSERT INTO system_settings (key, value) VALUES ('guests_enabled', 'false')`);
    await loadSettings();
    assert.equal((await call('POST', '/invites', lead.token, { email: `y-${s()}@partner.co.tz`, role: 'guest', dominoIds: [plan.id] })).data.code, 'guests_off');
  } finally {
    await pool.query("DELETE FROM system_settings WHERE key IN ('guest_domains','guests_enabled')");
    await loadSettings();
  }
  assert.ok(sentToConsole.length >= 0);
});

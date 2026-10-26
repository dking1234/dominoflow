// Delegated admin roles: each sees only its part of System settings.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.VERIFY_EMAIL = 'false';
const bossEmail = `boss-${Date.now()}@t.io`;
process.env.SUPER_ADMIN_EMAILS = bossEmail;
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


test('user manager, settings admin and auditor each reach only their part', async () => {
  const PW = 'Tester-pass-2026';
  const boss = (await call('POST', '/auth/register', null, { name: 'Boss', email: bossEmail, password: PW })).data;
  const mk = async (n) => (await call('POST', '/auth/register', null, { name: n, email: `${n.toLowerCase()}-${s()}@t.io`, password: PW })).data;
  const um = await mk('Uma');
  const sa = await mk('Sam');
  const au = await mk('Ava');
  const plain = await mk('Pat');
  assert.equal((await call('GET', '/system/overview', plain.token)).status, 403);
  assert.equal((await call('GET', '/system/roles', boss.token)).data.roles.length, 3);
  // only a super admin grants roles
  assert.equal((await call('PUT', `/system/users/${plain.user.id}/roles`, um.token, { roles: ['auditor'] })).status, 403);
  assert.equal((await call('PUT', `/system/users/${um.user.id}/roles`, boss.token, { roles: ['user_manager'] })).status, 200);
  assert.equal((await call('PUT', `/system/users/${sa.user.id}/roles`, boss.token, { roles: ['settings_admin'] })).status, 200);
  assert.equal((await call('PUT', `/system/users/${au.user.id}/roles`, boss.token, { roles: ['auditor'] })).status, 200);
  assert.equal((await call('PUT', `/system/users/${au.user.id}/roles`, boss.token, { roles: ['god'] })).status, 422);
  assert.deepEqual((await call('GET', '/auth/me', um.token)).data.user.adminRoles, ['user_manager']);

  // user manager
  assert.equal((await call('GET', '/system/users', um.token)).status, 200);
  assert.equal((await call('POST', `/system/users/${plain.user.id}/signout`, um.token)).status, 200);
  assert.equal((await call('POST', `/system/users/${boss.user.id}/signout`, um.token)).status, 403, 'never a super admin');
  assert.equal((await call('POST', `/system/users/${plain.user.id}/super`, um.token, { on: true })).status, 403);
  assert.equal((await call('GET', '/system/settings', um.token)).status, 403);
  assert.equal((await call('GET', '/system/audit', um.token)).status, 403);
  assert.equal((await call('GET', '/system/training', um.token)).status, 403);
  // settings admin
  assert.equal((await call('GET', '/system/settings', sa.token)).status, 200);
  assert.equal((await call('GET', '/system/users', sa.token)).status, 403);
  assert.equal((await call('GET', '/system/workspaces', sa.token)).status, 403);
  // auditor: read only
  assert.equal((await call('GET', '/system/audit', au.token)).status, 200);
  assert.equal((await call('GET', '/system/users', au.token)).status, 200);
  assert.equal((await call('GET', '/system/workspaces', au.token)).status, 200);
  assert.equal((await call('POST', `/system/users/${plain.user.id}/disable`, au.token)).status, 403);
  assert.equal((await call('PUT', '/system/settings/announcement', au.token, { value: 'x' })).status, 403);
  // the audit log shows the delegated action and the grants
  const log = (await call('GET', '/system/audit?kind=admin&limit=50', au.token)).data;
  const rows = log.events;
  assert.ok(rows.some((r) => r.kind === 'user.signout' && r.who?.startsWith('uma-')));
  assert.ok(rows.some((r) => r.kind === 'user.admin_roles'));
  // removing the role closes the door again
  await call('PUT', `/system/users/${um.user.id}/roles`, boss.token, { roles: [] });
  assert.equal((await call('GET', '/system/users', um.token)).status, 403);
});

// Super admin and System settings: access, users, workspaces (full access, audited), settings that override .env, audit log.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.SMTP_HOST = 'console';
process.env.VERIFY_EMAIL = 'false'; // verification has its own test
process.env.EMAIL_CONSOLE_QUIET = 'true';
const stamp = `${Date.now()}${Math.floor(Math.random() * 1e5)}`;
const bossEmail = `boss-${stamp}@t.io`;
process.env.SUPER_ADMIN_EMAILS = `someone-else@t.io, ${bossEmail.toUpperCase()}`;

const { pool } = await import('../src/db/pool.js');
const { migrate } = await import('../src/db/migrator.js');
const { createApp } = await import('../src/app.js');
const { setting, loadSettings } = await import('../src/engine/settings.js');

let server;
let origin;
before(async () => {
  await migrate({ quiet: true });
  await pool.query('DELETE FROM system_settings');
  await loadSettings();
  server = http.createServer(createApp()).listen(0);
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await pool.query('DELETE FROM system_settings');
  server.close();
  await pool.end();
});
const call = async (method, p, token, json) => {
  const r = await fetch(`${origin}${p}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: json ? JSON.stringify(json) : undefined });
  return { status: r.status, data: r.status === 204 ? null : await r.json() };
};
const reg = (name, email, orgName) => call('POST', '/api/v1/auth/register', null, { name, email, password: 'Tester-pass-2026', ...(orgName ? { orgName } : {}) });

test('only super admins reach System settings; SUPER_ADMIN_EMAILS makes one', async () => {
  const boss = await reg('Boss Akida', bossEmail);
  const joe = await reg('Joe Member', `joe-${stamp}@t.io`, 'Joe Co');
  assert.equal(boss.data.user.isSuperAdmin, true);
  assert.equal(joe.data.user.isSuperAdmin, false);
  assert.equal((await call('GET', '/api/v1/system/overview', joe.data.token)).status, 403);
  const ov = await call('GET', '/api/v1/system/overview', boss.data.token);
  assert.equal(ov.status, 200);
  assert.ok(ov.data.counts.users >= 2);
  assert.ok(ov.data.server.publicUrl);
});

test('users: disable ends sessions and blocks sign-in; enable; sign out; reset link; grant super', async () => {
  const boss = (await call('POST', '/api/v1/auth/login', null, { email: bossEmail, password: 'Tester-pass-2026' })).data.token;
  const email = `mia-${stamp}@t.io`;
  const mia = await reg('Mia Tester', email);
  const id = mia.data.user.id;
  assert.equal((await call('GET', `/api/v1/system/users?q=mia-${stamp}`, boss)).data.users.length, 1);
  await call('POST', `/api/v1/system/users/${id}/disable`, boss);
  assert.equal((await call('GET', '/api/v1/auth/me', mia.data.token)).status, 401);
  assert.equal((await call('POST', '/api/v1/auth/login', null, { email, password: 'Tester-pass-2026' })).data.code, 'account_disabled');
  await call('POST', `/api/v1/system/users/${id}/enable`, boss);
  const t = (await call('POST', '/api/v1/auth/login', null, { email, password: 'Tester-pass-2026' })).data.token;
  await call('POST', `/api/v1/system/users/${id}/signout`, boss);
  assert.equal((await call('GET', '/api/v1/auth/me', t)).status, 401);
  const r = await call('POST', `/api/v1/system/users/${id}/reset-password`, boss);
  assert.equal(r.data.emailed, true);
  // super admin can't disable themselves or drop their own role
  const bossId = (await call('GET', '/api/v1/auth/me', boss)).data.user.id;
  assert.equal((await call('POST', `/api/v1/system/users/${bossId}/disable`, boss)).status, 409);
  assert.equal((await call('POST', `/api/v1/system/users/${bossId}/super`, boss, { on: false })).status, 409);
  await call('POST', `/api/v1/system/users/${id}/super`, boss, { on: true });
  const mt = (await call('POST', '/api/v1/auth/login', null, { email, password: 'Tester-pass-2026' })).data.token;
  assert.equal((await call('GET', '/api/v1/system/overview', mt)).status, 200);
  // env super admins can't be removed in the app
  assert.equal((await call('POST', `/api/v1/system/users/${bossId}/super`, mt, { on: false })).data.code, 'env');
});

test('workspaces: list all, open any with full access (audited), hidden from the people list', async () => {
  const boss = (await call('POST', '/api/v1/auth/login', null, { email: bossEmail, password: 'Tester-pass-2026' })).data.token;
  const owner = await reg('Owner Olga', `olga-${stamp}@t.io`, `Olga Co ${stamp}`);
  await call('POST', '/api/v1/dominoes', owner.data.token, { title: 'Secret plan' });
  const list = (await call('GET', '/api/v1/system/workspaces', boss)).data.workspaces;
  const ws = list.find((w) => w.name === `Olga Co ${stamp}`);
  assert.equal(ws.tasks, 1);
  const opened = await call('POST', `/api/v1/system/workspaces/${ws.id}/open`, boss);
  assert.equal(opened.data.user.role, 'admin');
  const tasks = (await call('GET', '/api/v1/dominoes', opened.data.token)).data.dominoes;
  assert.equal(tasks[0].title, 'Secret plan');
  const people = (await call('GET', '/api/v1/users', owner.data.token)).data.users.map((u) => u.name);
  assert.ok(!people.includes('Boss Akida'));
  const audit = (await call('GET', '/api/v1/system/audit?kind=admin', boss)).data.events;
  assert.ok(audit.some((e) => e.kind === 'workspace.open' && e.target === `Olga Co ${stamp}`));
});

test('settings: saved in the app override .env, validate, clear back; they take effect at once', async () => {
  const boss = (await call('POST', '/api/v1/auth/login', null, { email: bossEmail, password: 'Tester-pass-2026' })).data.token;
  assert.equal((await call('PUT', '/api/v1/system/settings/password_min_length', boss, { value: 3 })).status, 422);
  await call('PUT', '/api/v1/system/settings/password_min_length', boss, { value: 12 });
  assert.equal(setting('password_min_length'), 12);
  const short = await call('POST', '/api/v1/auth/register', null, { name: 'Shorty', email: `short-${stamp}@t.io`, password: 'Kilimo-2026' });
  assert.match(short.data.message, /12 characters/);
  await call('PUT', '/api/v1/system/settings/registration', boss, { value: 'invite' });
  assert.equal((await call('GET', '/api/v1/auth/config')).data.signup, 'invite');
  const s = (await call('GET', '/api/v1/system/settings', boss)).data.settings;
  assert.equal(s.find((x) => x.key === 'registration').source, 'app');
  await call('PUT', '/api/v1/system/settings/registration', boss, { value: null });
  await call('PUT', '/api/v1/system/settings/password_min_length', boss, { value: null });
  assert.equal(setting('registration'), 'open');
  assert.equal(setting('password_min_length'), 8);
  const audit = (await call('GET', '/api/v1/system/audit?kind=admin', boss)).data.events;
  assert.ok(audit.some((e) => e.kind === 'setting.change'));
  assert.equal((await call('POST', '/api/v1/system/email/test', boss)).data.ok, true);
});

const { sentToConsole } = await import('../src/notify/channels/email.js');
const codeFor = (to) => sentToConsole.filter((m) => m.to === to && /DominoFlow code/.test(m.subject)).at(-1)?.subject.slice(0, 6);

test('sign-up verification: the account works only after the emailed code; a later sign-in asks again', async () => {
  const boss = (await call('POST', '/api/v1/auth/login', null, { email: bossEmail, password: 'Tester-pass-2026' })).data.token;
  await call('PUT', '/api/v1/system/settings/verify_email', boss, { value: true });
  try {
    assert.equal((await call('GET', '/api/v1/auth/config')).data.verifyEmail, true);
    const email = `vera-${stamp}@t.io`;
    const r = await reg('Vera Verify', email);
    assert.equal(r.status, 201);
    assert.equal(r.data.verifyRequired, true);
    assert.equal(r.data.token, undefined);
    assert.match((sentToConsole.filter((m) => m.to === email).at(-1)).html, /Confirm your email/);
    // signing in before verifying sends a new code instead of a session
    const again = await call('POST', '/api/v1/auth/login', null, { email, password: 'Tester-pass-2026' });
    assert.equal(again.data.verifyRequired, true);
    assert.equal((await call('POST', '/api/v1/auth/verify', null, { challenge: r.data.challenge, code: codeFor(email) })).status, 404, 'older code is replaced');
    const ok = await call('POST', '/api/v1/auth/verify', null, { challenge: again.data.challenge, code: codeFor(email) });
    assert.equal(ok.status, 200);
    assert.ok(ok.data.token);
    assert.ok((await call('POST', '/api/v1/auth/login', null, { email, password: 'Tester-pass-2026' })).data.token);
  } finally {
    await call('PUT', '/api/v1/system/settings/verify_email', boss, { value: null });
  }
});

test('allowed domains, sign-in codes for admins, maintenance mode and the announcement', async () => {
  const boss = (await call('POST', '/api/v1/auth/login', null, { email: bossEmail, password: 'Tester-pass-2026' })).data.token;
  const put = (k, v) => call('PUT', `/api/v1/system/settings/${k}`, boss, { value: v });
  try {
    assert.equal((await put('signup_domains', 'not a domain')).status, 422);
    await put('signup_domains', 'ispear.co.tz, @Kilimo.go.tz');
    assert.equal((await reg('Outsider', `out-${stamp}@gmail.com`)).data.code, 'domain_not_allowed');
    assert.equal((await reg('Insider', `in-${stamp}@ispear.co.tz`)).status, 201);
    await put('signup_domains', null);

    // admins must use codes; members don't
    const adminEmail = `adm-${stamp}@t.io`;
    await reg('Ada Admin', adminEmail, `Adm Co ${stamp}`);
    const memberEmail = `mem-${stamp}@t.io`;
    await reg('Mo Member', memberEmail);
    await put('require_otp', 'admins');
    assert.equal((await call('POST', '/api/v1/auth/login', null, { email: adminEmail, password: 'Tester-pass-2026' })).data.otpRequired, true);
    assert.ok((await call('POST', '/api/v1/auth/login', null, { email: memberEmail, password: 'Tester-pass-2026' })).data.token);
    await put('require_otp', null);

    await put('announcement', 'Server move on Friday 6pm');
    const memberT = (await call('POST', '/api/v1/auth/login', null, { email: memberEmail, password: 'Tester-pass-2026' })).data;
    assert.equal(memberT.user.announcement, 'Server move on Friday 6pm');
    await put('announcement', null);

    await put('maintenance_message', 'Back at 3pm');
    await put('maintenance', true);
    assert.equal((await call('GET', '/api/v1/auth/config')).data.maintenance, 'Back at 3pm');
    assert.equal((await call('GET', '/api/v1/dominoes', memberT.token)).data.code, 'maintenance');
    assert.equal((await call('POST', '/api/v1/auth/login', null, { email: memberEmail, password: 'Tester-pass-2026' })).data.message, 'Back at 3pm');
    assert.equal((await call('GET', '/api/v1/dominoes', boss)).status, 200, 'super admins keep working');
  } finally {
    for (const k of ['maintenance', 'maintenance_message', 'require_otp', 'signup_domains', 'announcement']) await put(k, null);
  }
});

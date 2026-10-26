// Account center: profile, email change, devices, sign-in alerts, backup codes, trusted devices, checkup, export, deactivate/delete.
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
const { purgeDueAccounts } = await import('../src/routes/account.js');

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
const UA = { chrome: 'Mozilla/5.0 (Windows NT 10.0) AppleWebKit Chrome/140.0 Safari/537.36', mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14) AppleWebKit Version/18 Safari/605.1.15' };
const call = async (method, p, token, json, ua = UA.chrome) => {
  const r = await fetch(`${origin}${p}`, {
    method,
    headers: { 'content-type': 'application/json', 'user-agent': ua, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: json ? JSON.stringify(json) : undefined,
  });
  const text = await r.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: r.status, data, headers: r.headers };
};
const s = () => `${Date.now()}${Math.floor(Math.random() * 1e5)}`;
const PW = 'Tester-pass-2026';
const newUser = async (name = 'Ann Account') => {
  const email = `acc-${s()}@t.io`;
  const r = await call('POST', '/auth/register', null, { name, email, password: PW });
  return { email, token: r.data.token, id: r.data.user.id };
};
const codeFor = (to) => sentToConsole.filter((m) => m.to === to && /DominoFlow code/.test(m.subject)).at(-1)?.subject.slice(0, 6);

test('profile: phone, time zone and working hours; email change needs the code sent to the new address', async () => {
  const u = await newUser();
  const p = await call('PATCH', '/account/profile', u.token, { phone: '0712 345 678', timezone: 'Africa/Nairobi', workStart: 480, workEnd: 1020, workDays: [5, 1, 2, 3, 4, 1] });
  assert.equal(p.data.profile.phone, '+255712345678');
  assert.deepEqual(p.data.profile.workDays, [1, 2, 3, 4, 5]);
  assert.equal((await call('PATCH', '/account/profile', u.token, { workStart: 600, workEnd: 500 })).status, 422);
  assert.equal((await call('PATCH', '/account/profile', u.token, { timezone: 'Mars/Base' })).status, 422);

  const newEmail = `new-${s()}@t.io`;
  assert.equal((await call('POST', '/account/email', u.token, { email: newEmail, password: 'wrong' })).status, 422);
  const ch = await call('POST', '/account/email', u.token, { email: newEmail, password: PW });
  assert.equal(ch.status, 200);
  assert.equal((await call('POST', '/account/email/confirm', u.token, { challenge: ch.data.challenge, code: '000000' === codeFor(newEmail) ? '111111' : '000000' })).data.code, 'otp_wrong');
  const ok = await call('POST', '/account/email/confirm', u.token, { challenge: ch.data.challenge, code: codeFor(newEmail) });
  assert.equal(ok.data.email, newEmail);
  assert.ok(sentToConsole.some((m) => m.to === u.email && /email was changed/.test(m.subject)), 'the old address is told');
  assert.ok((await call('POST', '/auth/login', null, { email: newEmail, password: PW })).data.token);
});

test('devices: each sign-in is a device; sign one out; a new device sends an alert', async () => {
  const u = await newUser();
  const mac = await call('POST', '/auth/login', null, { email: u.email, password: PW }, UA.mac);
  for (let i = 0; i < 50 && !sentToConsole.some((m) => m.to === u.email && /New sign-in/.test(m.subject)); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(sentToConsole.some((m) => m.to === u.email && /New sign-in to DominoFlow: Safari on Mac/.test(m.subject)));
  const before = sentToConsole.filter((m) => m.to === u.email && /New sign-in/.test(m.subject)).length;
  await call('POST', '/auth/login', null, { email: u.email, password: PW }, UA.mac); // same device again: no alert
  assert.equal(sentToConsole.filter((m) => m.to === u.email && /New sign-in/.test(m.subject)).length, before);
  const list = (await call('GET', '/account/sessions', u.token)).data.sessions;
  assert.ok(list.length >= 3);
  assert.equal(list[0].current, true);
  const macSession = list.find((x) => x.device === 'Safari on Mac');
  await call('DELETE', `/account/sessions/${macSession.id}`, u.token);
  const after = (await call('GET', '/account/sessions', u.token)).data.sessions;
  assert.ok(!after.some((x) => x.id === macSession.id));
  // switching workspace keeps the same device session
  const ws = (await call('GET', '/workspaces', u.token)).data.workspaces[0];
  const sw = await call('POST', `/workspaces/${ws.id}/switch`, u.token);
  assert.equal((await call('GET', '/account/sessions', sw.data.token)).data.sessions.filter((x) => x.current).length, 1);
  // sign out this device: the token stops working
  await call('POST', '/account/logout', u.token);
  assert.equal((await call('GET', '/auth/me', u.token)).data.code, 'session_ended');
  assert.ok(mac.data.token);
});

test('backup codes and trusted devices with sign-in codes on', async () => {
  const u = await newUser();
  const setup = await call('POST', '/auth/otp/setup', u.token);
  await call('POST', '/auth/otp/enable', u.token, { challenge: setup.data.challenge, code: codeFor(u.email) });
  const gen = await call('POST', '/account/backup-codes', u.token, { password: PW });
  assert.equal(gen.data.codes.length, 10);
  assert.equal((await call('GET', '/account/backup-codes', u.token)).data.remaining, 10);

  const step = await call('POST', '/auth/login', null, { email: u.email, password: PW });
  assert.equal(step.data.otpRequired, true);
  assert.equal((await call('POST', '/auth/login/backup', null, { challenge: step.data.challenge, code: 'aaaaa-bbbbb' })).data.code, 'backup_wrong');
  const viaBackup = await call('POST', '/auth/login/backup', null, { challenge: step.data.challenge, code: gen.data.codes[0].toUpperCase() });
  assert.ok(viaBackup.data.token);
  assert.equal(viaBackup.data.backupCodesLeft, 9);
  const reuse = await call('POST', '/auth/login', null, { email: u.email, password: PW });
  assert.equal((await call('POST', '/auth/login/backup', null, { challenge: reuse.data.challenge, code: gen.data.codes[0] })).data.code, 'backup_wrong');

  // trust this device: the next sign-in from it skips the code
  const step2 = await call('POST', '/auth/login', null, { email: u.email, password: PW });
  const trusted = await call('POST', '/auth/login/otp', null, { challenge: step2.data.challenge, code: codeFor(u.email), trust: true });
  assert.ok(trusted.data.deviceToken);
  const quick = await call('POST', '/auth/login', null, { email: u.email, password: PW, deviceToken: trusted.data.deviceToken });
  assert.ok(quick.data.token, 'no code needed on a trusted device');
  assert.equal((await call('POST', '/auth/login', null, { email: u.email, password: PW, deviceToken: 'made-up' })).data.otpRequired, true);
  const list = (await call('GET', '/account/trusted-devices', quick.data.token)).data.devices;
  assert.equal(list.length, 1);
  await call('DELETE', `/account/trusted-devices/${list[0].id}`, quick.data.token);
  assert.equal((await call('POST', '/auth/login', null, { email: u.email, password: PW, deviceToken: trusted.data.deviceToken })).data.otpRequired, true);
});

test('security checkup scores the account and says what to fix', async () => {
  const u = await newUser();
  const c = (await call('GET', '/account/checkup', u.token)).data;
  assert.ok(c.score > 0 && c.score < 100);
  assert.equal(c.items.find((i) => i.key === 'otp').ok, false);
  assert.ok(c.items.find((i) => i.key === 'otp').fix);
  await call('PATCH', '/account/profile', u.token, { phone: '+255700000001' });
  assert.equal((await call('GET', '/account/checkup', u.token)).data.items.find((i) => i.key === 'phone').ok, true);
});

test('download your information', async () => {
  const u = await newUser();
  await call('POST', '/dominoes', u.token, { title: 'My exported task' });
  const r = await call('GET', '/account/export', u.token);
  assert.match(r.headers.get('content-disposition'), /dominoflow-my-data-.*\.json/);
  assert.equal(r.data.profile.email, u.email);
  assert.equal(r.data.tasks[0].title, 'My exported task');
  assert.ok(Array.isArray(r.data.signInHistory));
  assert.ok(!JSON.stringify(r.data).includes('password_hash'));
});

test('deactivate: signed out and quiet until they sign in again', async () => {
  const u = await newUser();
  const r = await call('POST', '/account/deactivate', u.token, { password: PW });
  assert.equal(r.status, 200);
  assert.equal((await call('GET', '/auth/me', u.token)).status, 401);
  const back = await call('POST', '/auth/login', null, { email: u.email, password: PW });
  assert.equal(back.data.welcomeBack, 'reactivated');
  const row = (await pool.query('SELECT deactivated_at FROM users WHERE id = $1', [u.id])).rows[0];
  assert.equal(row.deactivated_at, null);
});

test('delete: 30-day wait, signing in cancels, sole admins hand over first, then purged to "Former member"', async () => {
  // sole admin of a team with others must hand over first
  const boss = await (async () => {
    const email = `boss-${s()}@t.io`;
    const r = await call('POST', '/auth/register', null, { name: 'Sole Admin', email, password: PW, orgName: `Sole ${s()}` });
    return { email, token: r.data.token, orgId: r.data.user.orgId };
  })();
  const other = await newUser('Other Person');
  await pool.query("INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'member')", [boss.orgId, other.id]);
  assert.equal((await call('POST', '/account/delete', boss.token, { password: PW, confirm: 'DELETE' })).data.code, 'sole_admin');

  const u = await newUser('Del Ete');
  assert.equal((await call('POST', '/account/delete', u.token, { password: PW, confirm: 'nope' })).data.code, 'confirm');
  const r = await call('POST', '/account/delete', u.token, { password: PW, confirm: 'delete' });
  assert.equal(r.data.deleteAfterDays, 30);
  assert.ok(sentToConsole.some((m) => m.to === u.email && /scheduled for deletion/.test(m.subject)));
  // signing in cancels
  const back = await call('POST', '/auth/login', null, { email: u.email, password: PW });
  assert.equal(back.data.welcomeBack, 'deletion_cancelled');
  // request again, then pretend 31 days passed
  await call('POST', '/account/delete', back.data.token, { password: PW, confirm: 'DELETE' });
  await pool.query("UPDATE users SET delete_requested_at = now() - interval '31 days' WHERE id = $1", [u.id]);
  assert.ok((await purgeDueAccounts()) >= 1);
  const row = (await pool.query('SELECT name, email, deleted_at FROM users WHERE id = $1', [u.id])).rows[0];
  assert.equal(row.name, 'Former member');
  assert.match(row.email, /@deleted\.invalid$/);
  assert.ok(row.deleted_at);
  assert.equal((await call('POST', '/auth/login', null, { email: u.email, password: PW })).status, 401);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM orgs WHERE owner_id = $1 AND kind = 'personal'", [u.id])).rows[0].n, 0);
});

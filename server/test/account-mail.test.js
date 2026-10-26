// Real email for accounts: the branded layout, invites sent by email, forgot/reset password,
// the data wipe guard, and the built web app served by the API (for the team and the desktop app).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.SMTP_HOST = 'console';
process.env.VERIFY_EMAIL = 'false'; // verification has its own test
process.env.EMAIL_CONSOLE_QUIET = 'true';
process.env.APP_URL = 'http://192.168.1.20:4000/';
const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'df-dist-'));
fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>DominoFlow</title><div id="root"></div>');
fs.mkdirSync(path.join(dist, 'assets'));
fs.writeFileSync(path.join(dist, 'assets', 'app.js'), 'console.log(1)');
process.env.WEB_DIST = dist;

const { pool } = await import('../src/db/pool.js');
const { migrate } = await import('../src/db/migrator.js');
const { createApp } = await import('../src/app.js');
const { sentToConsole } = await import('../src/notify/channels/email.js');
const { layout, plain, esc } = await import('../src/notify/template.js');
const { inviteMail } = await import('../src/notify/mail.js');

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

const call = async (method, p, token, json) => {
  const r = await fetch(`${origin}${p}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: json ? JSON.stringify(json) : undefined,
  });
  return { status: r.status, data: r.status === 204 ? null : await r.json() };
};
const stamp = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const waitFor = async (fn, ms = 2000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 20));
  }
  return null;
};
const mailTo = (to, re) => sentToConsole.find((m) => m.to === to && (!re || re.test(m.subject)));

test('the layout escapes content, has a button, a preheader and a text twin', () => {
  const opts = { preheader: 'Pre <x>', title: 'Hello & "you"', intro: '<script>alert(1)</script>', items: [{ title: 'Task <b>', url: 'http://x/#/d/1', tag: 'late' }], cta: { label: 'Open', url: 'http://x/' } };
  const html = layout(opts);
  assert.match(html, /<!doctype html>/);
  assert.ok(!html.includes('<script>alert'));
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /Hello &amp; &quot;you&quot;/);
  assert.match(html, /href="http:\/\/x\/"/);
  assert.match(html, /prefers-color-scheme:dark/);
  assert.match(html, /#e5484d/); // late item is red
  const text = plain(opts);
  assert.match(text, /Open: http:\/\/x\//);
  assert.equal(esc(`a'b`), 'a&#39;b');
  assert.match(inviteMail({ inviter: 'Ada', org: 'Acme', team: null, role: 'member', link: 'http://l', expiresAt: new Date() }).html, /Join Acme on DominoFlow/);
});

test('signing up sends a styled welcome email', async () => {
  const email = `w-${stamp()}@t.io`;
  const r = await call('POST', '/api/v1/auth/register', null, { name: 'Wanjiru K', email, password: 'Tester-pass-2026' });
  assert.equal(r.status, 201);
  const m = await waitFor(() => mailTo(email, /Welcome/));
  assert.ok(m, 'welcome email sent');
  assert.match(m.html, /Welcome to DominoFlow/);
  assert.match(m.html, /http:\/\/192\.168\.1\.20:4000/);
});

test('invites are emailed with the APP_URL link, and can be emailed again', async () => {
  const s = stamp();
  const admin = await call('POST', '/api/v1/auth/register', null, { name: 'Ada Admin', email: `ada-${s}@t.io`, password: 'Tester-pass-2026', orgName: 'Mail Co' });
  const to = `new-${s}@t.io`;
  const r = await call('POST', '/api/v1/invites', admin.data.token, { email: to, role: 'member' });
  assert.equal(r.status, 201);
  assert.equal(r.data.emailed, true);
  assert.match(r.data.invite.link, /^http:\/\/192\.168\.1\.20:4000\/\?invite=/);
  const m = mailTo(to, /invited you to Mail Co/);
  assert.ok(m);
  assert.match(m.subject, /Ada Admin invited you to Mail Co/);
  assert.ok(m.html.includes(r.data.invite.link));
  const again = await call('POST', `/api/v1/invites/${r.data.invite.id}/email`, admin.data.token);
  assert.equal(again.data.emailed, true);
  assert.equal(sentToConsole.filter((x) => x.to === to).length, 2);
});

test('forgot password: same answer for unknown emails, one-time link, 1 hour, then sign in with the new password', async () => {
  const email = `r-${stamp()}@t.io`;
  await call('POST', '/api/v1/auth/register', null, { name: 'Rehema', email, password: 'Tester-pass-2026' });
  const unknown = await call('POST', '/api/v1/auth/forgot', null, { email: `nobody-${stamp()}@t.io` });
  const known = await call('POST', '/api/v1/auth/forgot', null, { email: email.toUpperCase() });
  assert.equal(unknown.status, 200);
  assert.deepEqual(unknown.data, known.data); // doesn't reveal who has an account
  const m = mailTo(email, /Reset/);
  assert.ok(m, 'reset email sent');
  const token = m.text.match(/\?reset=([\w-]+)/)[1];
  // only the hash is stored
  const stored = (await pool.query('SELECT token_hash FROM password_resets ORDER BY id DESC LIMIT 1')).rows[0];
  assert.notEqual(stored.token_hash, token);

  const short = await call('POST', '/api/v1/auth/reset', null, { token, password: 'short' });
  assert.equal(short.status, 422);
  const ok = await call('POST', '/api/v1/auth/reset', null, { token, password: 'newpassword1' });
  assert.equal(ok.status, 200);
  assert.ok(ok.data.token);
  const reuse = await call('POST', '/api/v1/auth/reset', null, { token, password: 'newpassword2' });
  assert.equal(reuse.status, 404);
  assert.equal((await call('POST', '/api/v1/auth/login', null, { email, password: 'Tester-pass-2026' })).status, 401);
  assert.equal((await call('POST', '/api/v1/auth/login', null, { email, password: 'newpassword1' })).status, 200);

  // expired links are refused
  await call('POST', '/api/v1/auth/forgot', null, { email });
  const t2 = sentToConsole.filter((x) => x.to === email && /Reset/.test(x.subject)).at(-1).text.match(/\?reset=([\w-]+)/)[1];
  await pool.query("UPDATE password_resets SET expires_at = now() - interval '1 minute' WHERE used_at IS NULL");
  assert.equal((await call('POST', '/api/v1/auth/reset', null, { token: t2, password: 'newpassword3' })).status, 410);
});

test('the API serves the built web app (SPA fallback) but not over API routes', async () => {
  const home = await fetch(`${origin}/`);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /<div id="root">/);
  const deep = await fetch(`${origin}/some/page?invite=abc`);
  assert.match(await deep.text(), /<div id="root">/);
  const asset = await fetch(`${origin}/assets/app.js`);
  assert.equal(await asset.text(), 'console.log(1)');
  const api404 = await fetch(`${origin}/api/v1/nope`);
  assert.equal(api404.status, 401); // still the API (needs a token), not index.html
  const health = await fetch(`${origin}/health`);
  assert.equal((await health.json()).ok, true);
});

test('the wipe script refuses without --yes', async () => {
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync(process.execPath, ['src/db/wipe.js'], { cwd: path.resolve(import.meta.dirname, '..'), encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /--yes/);
});

const lastCode = (to) => sentToConsole.filter((m) => m.to === to && /DominoFlow code/.test(m.subject)).at(-1)?.subject.slice(0, 6);

test('change password: needs the current one, rejects the same, emails a confirmation', async () => {
  const email = `cp-${stamp()}@t.io`;
  const reg = await call('POST', '/api/v1/auth/register', null, { name: 'Chausiku', email, password: 'Tester-pass-2026' });
  const t = reg.data.token;
  assert.equal((await call('POST', '/api/v1/auth/password', t, { current: 'wrong-one', password: 'newpassword1' })).status, 422);
  assert.equal((await call('POST', '/api/v1/auth/password', t, { current: 'Tester-pass-2026', password: 'Tester-pass-2026' })).data.code, 'same_password');
  const changed = await call('POST', '/api/v1/auth/password', t, { current: 'Tester-pass-2026', password: 'newpassword1' });
  assert.equal(changed.status, 200);
  assert.ok(await waitFor(() => mailTo(email, /password was changed/)));
  assert.equal((await call('POST', '/api/v1/auth/login', null, { email, password: 'newpassword1' })).status, 200);
  // other sessions end; this device carries on with the new token
  assert.equal((await call('GET', '/api/v1/auth/me', t)).data.code, 'session_ended');
  const me = await call('GET', '/api/v1/auth/me', changed.data.token);
  assert.ok(me.data.user.passwordChangedAt);
  assert.equal(me.data.user.otpEnabled, false);
});

test('sign-in codes: turn on with a code, then sign-in needs the emailed code (5 tries, one use)', async () => {
  const email = `otp-${stamp()}@t.io`;
  const reg = await call('POST', '/api/v1/auth/register', null, { name: 'Omari', email, password: 'Tester-pass-2026' });
  const t = reg.data.token;
  const setup = await call('POST', '/api/v1/auth/otp/setup', t);
  assert.equal(setup.status, 200);
  assert.match(setup.data.email, /^o•+@t\.io$/);
  const bad = await call('POST', '/api/v1/auth/otp/enable', t, { challenge: setup.data.challenge, code: '000000' === lastCode(email) ? '111111' : '000000' });
  assert.equal(bad.data.code, 'otp_wrong');
  assert.equal((await call('POST', '/api/v1/auth/otp/enable', t, { challenge: setup.data.challenge, code: lastCode(email) })).status, 200);

  const step1 = await call('POST', '/api/v1/auth/login', null, { email, password: 'Tester-pass-2026' });
  assert.equal(step1.data.otpRequired, true);
  assert.equal(step1.data.token, undefined); // no session before the code
  const code = lastCode(email);
  const wrong = code === '123456' ? '654321' : '123456';
  for (let i = 4; i >= 1; i--) {
    const r = await call('POST', '/api/v1/auth/login/otp', null, { challenge: step1.data.challenge, code: wrong });
    assert.match(r.data.message, new RegExp(`${i} tr`));
  }
  const fifth = await call('POST', '/api/v1/auth/login/otp', null, { challenge: step1.data.challenge, code: wrong });
  assert.match(fifth.data.message, /too many/);
  assert.equal((await call('POST', '/api/v1/auth/login/otp', null, { challenge: step1.data.challenge, code })).data.code, 'otp_locked');

  const step2 = await call('POST', '/api/v1/auth/login', null, { email, password: 'Tester-pass-2026' });
  const resendTooSoon = await call('POST', '/api/v1/auth/login/otp/resend', null, { challenge: step2.data.challenge });
  assert.equal(resendTooSoon.data.code, 'otp_wait');
  const ok = await call('POST', '/api/v1/auth/login/otp', null, { challenge: step2.data.challenge, code: lastCode(email) });
  assert.equal(ok.status, 200);
  assert.ok(ok.data.token);
  assert.equal(ok.data.user.otpEnabled, true);
  assert.equal((await call('POST', '/api/v1/auth/login/otp', null, { challenge: step2.data.challenge, code: lastCode(email) })).data.code, 'otp_invalid');

  // turning off needs the password
  assert.equal((await call('POST', '/api/v1/auth/otp/disable', t, { password: 'nope' })).status, 422);
  assert.equal((await call('POST', '/api/v1/auth/otp/disable', t, { password: 'Tester-pass-2026' })).status, 200);
  assert.ok((await call('POST', '/api/v1/auth/login', null, { email, password: 'Tester-pass-2026' })).data.token);
});

test('desktop updates: /desktop serves latest.json and the .exe, 404 when nothing is published', async () => {
  const none = await fetch(`${origin}/desktop/latest.json`);
  assert.equal(none.status, 404);
  assert.equal((await fetch(`${origin}/desktop/x.exe`)).status, 404); // not the web app's index.html
});


test('security: lockout after 8 wrong passwords, sign out everywhere, sign-in history, invite-only, weak passwords, headers', async () => {
  const email = `sec-${stamp()}@t.io`;
  const reg = await call('POST', '/api/v1/auth/register', null, { name: 'Sec Urity', email, password: 'Tester-pass-2026' });
  assert.equal((await call('POST', '/api/v1/auth/register', null, { name: 'Weak', email: `w2-${stamp()}@t.io`, password: '12345678' })).data.code, 'weak_password');
  for (let i = 0; i < 7; i++) assert.equal((await call('POST', '/api/v1/auth/login', null, { email, password: 'wrong-' + i })).status, 401);
  const eighth = await call('POST', '/api/v1/auth/login', null, { email, password: 'wrong-8' });
  assert.match(eighth.data.message, /locked/);
  const locked = await call('POST', '/api/v1/auth/login', null, { email, password: 'Tester-pass-2026' });
  assert.equal(locked.data.code, 'account_locked'); // even the right password waits
  // a password reset clears the lock
  await call('POST', '/api/v1/auth/forgot', null, { email });
  const token = sentToConsole.filter((x) => x.to === email && /Reset/.test(x.subject)).at(-1).text.match(/\?reset=([\w-]+)/)[1];
  const reset = await call('POST', '/api/v1/auth/reset', null, { token, password: 'Another-good-pass-1' });
  assert.equal(reset.status, 200);
  assert.equal((await call('GET', '/api/v1/auth/me', reg.data.token)).status, 401); // reset ended the old session
  const t2 = (await call('POST', '/api/v1/auth/login', null, { email, password: 'Another-good-pass-1' })).data.token;
  const t3 = (await call('POST', '/api/v1/auth/login', null, { email, password: 'Another-good-pass-1' })).data.token;
  const out = await call('POST', '/api/v1/auth/logout-all', t2);
  assert.equal((await call('GET', '/api/v1/auth/me', t3)).status, 401);
  assert.equal((await call('GET', '/api/v1/auth/me', out.data.token)).status, 200);
  const ev = (await call('GET', '/api/v1/auth/security/events', out.data.token)).data.events.map((e) => e.kind);
  for (const k of ['signed_out_everywhere', 'login_ok', 'password_reset', 'login_locked', 'login_failed']) assert.ok(ev.includes(k), k);

  process.env.REGISTRATION = 'invite';
  try {
    assert.equal((await call('GET', '/api/v1/auth/config')).data.signup, 'invite');
    const closed = await call('POST', '/api/v1/auth/register', null, { name: 'Stranger', email: `x-${stamp()}@t.io`, password: 'Tester-pass-2026' });
    assert.equal(closed.data.code, 'signup_closed');
  } finally {
    delete process.env.REGISTRATION;
  }

  const page = await fetch(`${origin}/`);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  assert.equal(page.headers.get('x-powered-by'), null);
});

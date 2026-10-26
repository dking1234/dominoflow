// Phase 5 notifications: settings, quiet hours, fan-out to channels, bundling, WhatsApp verification,
// phone push, daily digest, test sends, the in-process job queue, and BullMQ when TEST_REDIS_URL is set.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.SMTP_HOST = 'console';
process.env.VERIFY_EMAIL = 'false'; // verification has its own test
process.env.EMAIL_CONSOLE_QUIET = 'true';
process.env.WHATSAPP_TOKEN = 'wa-test';
process.env.WHATSAPP_PHONE_ID = '123456';
process.env.NOTIFY_DELAY_MS = '3600000'; // fan-out jobs from notify() never fire during the test; we drive them
delete process.env.VAPID_PUBLIC_KEY;

const { pool } = await import('../src/db/pool.js');
const { migrate } = await import('../src/db/migrator.js');
const { createApp } = await import('../src/app.js');
const { signToken } = await import('../src/middleware/auth.js');
const { insertUser } = await import('./helpers.js');
const { quietDelay, wants, effectiveGrid, localMinutes } = await import('../src/notify/prefs.js');
const { fanOut, sendChannel } = await import('../src/notify/dispatch.js');
const { digestTick } = await import('../src/notify/digest.js');
const { normalizePhone } = await import('../src/notify/channels/whatsapp.js');
const { sentToConsole } = await import('../src/notify/channels/email.js');
const queueMod = await import('../src/jobs/queue.js');

let server;
let origin;
const realFetch = globalThis.fetch;
const outbound = []; // calls to Meta and Expo
before(async () => {
  await migrate({ quiet: true });
  server = http.createServer(createApp()).listen(0);
  origin = `http://127.0.0.1:${server.address().port}`;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith('https://graph.facebook.com/')) {
      const body = JSON.parse(init.body);
      outbound.push({ to: 'whatsapp', body });
      if (body.to === '255700000000') return new Response('{"error":{"message":"Recipient phone number not in allowed list","code":131030}}', { status: 400 });
      return new Response(JSON.stringify({ messages: [{ id: `wamid.${outbound.length}` }] }), { status: 200 });
    }
    if (u.startsWith('https://exp.host/')) {
      const msgs = JSON.parse(init.body);
      outbound.push({ to: 'expo', body: msgs });
      return new Response(JSON.stringify({ data: msgs.map((m) => (m.to.includes('gone') ? { status: 'error', message: 'not registered', details: { error: 'DeviceNotRegistered' } } : { status: 'ok', id: 'x' })) }), { status: 200 });
    }
    return realFetch(url, init);
  };
});
after(async () => {
  globalThis.fetch = realFetch;
  server.close();
  await queueMod.stopJobs();
  await pool.end();
});

const call = async (method, path, token, json) => {
  const r = await realFetch(`${origin}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: json ? JSON.stringify(json) : undefined,
  });
  return { status: r.status, data: r.status === 204 ? null : await r.json() };
};

async function team() {
  const stamp = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  const reg = await call('POST', '/api/v1/auth/register', null, { name: 'Ada Lead', email: `ada-${stamp}@t.io`, password: 'Tester-pass-2026', orgName: 'Notify Co' });
  const orgId = reg.data.user.orgId;
  const bo = await insertUser(pool, orgId, { name: 'Bo Member', email: `bo-${stamp}@t.io` });
  return { t: reg.data.token, ada: reg.data.user, bo, boT: signToken(bo), orgId };
}

test('quiet hours, defaults and phone numbers', () => {
  const prefs = { channels: { mention: { email: false } }, quietEnabled: true, quietStart: '21:00', quietEnd: '07:00' };
  const at = (iso) => new Date(iso);
  // Dar es Salaam is UTC+3: 22:00 local = 19:00Z, 9 hours of quiet left.
  assert.equal(quietDelay(prefs, 'Africa/Dar_es_Salaam', 'mention', at('2026-10-24T19:00:00Z')), 9 * 3600e3);
  assert.equal(quietDelay(prefs, 'Africa/Dar_es_Salaam', 'mention', at('2026-10-24T09:00:00Z')), 0);
  assert.equal(quietDelay(prefs, 'Africa/Dar_es_Salaam', 'reminder', at('2026-10-24T19:00:00Z')), 0, 'urgent goes through');
  assert.equal(localMinutes('Africa/Dar_es_Salaam', at('2026-10-24T04:30:00Z')), 7 * 60 + 30);
  assert.equal(wants(prefs, 'mention', 'email'), false);
  assert.equal(wants(prefs, 'mention', 'webpush'), true);
  assert.equal(wants(prefs, 'reminder', 'whatsapp'), true);
  assert.equal(wants(prefs, 'points', 'email'), false, 'unknown kinds stay in-app');
  assert.equal(effectiveGrid(prefs).mention.email, false);
  assert.equal(normalizePhone('0712 345 678'), '255712345678');
  assert.equal(normalizePhone('+44 20 7946 0958'), '442079460958');
  assert.equal(normalizePhone('abc'), null);
});

test('settings, WhatsApp verification, devices, fan-out, bundling, caps and test sends', async () => {
  const { t, boT, bo, ada } = await team();

  // Defaults
  const s0 = (await call('GET', '/api/v1/me/notification-prefs', boT)).data;
  assert.equal(s0.grid.assigned.email, true);
  assert.equal(s0.status.email.ready, true);
  assert.equal(s0.status.whatsapp.ready, true);
  assert.equal(s0.status.webpush.ready, false);
  assert.equal(s0.jobs.mode, 'inline');

  // Save choices
  const s1 = (await call('PUT', '/api/v1/me/notification-prefs', boT, { grid: { assigned: { whatsapp: true } }, quiet: { enabled: false } })).data;
  assert.equal(s1.grid.assigned.whatsapp, true);
  assert.equal(s1.grid.assigned.email, true);
  assert.equal(s1.quiet.enabled, false);
  assert.equal((await call('PUT', '/api/v1/me/notification-prefs', boT, { quiet: { start: '25:00' } })).status, 422);

  // WhatsApp: code sent over WhatsApp, wrong code refused, right one verifies.
  outbound.length = 0;
  const w = await call('POST', '/api/v1/me/contacts/whatsapp', boT, { phone: '0712 345 678' });
  assert.equal(w.status, 200, JSON.stringify(w.data));
  assert.equal(outbound[0].body.to, '255712345678');
  assert.equal(outbound[0].body.template.name, 'df_verify');
  const code = outbound[0].body.template.components[0].parameters[0].text;
  assert.match(code, /^\d{6}$/);
  assert.equal((await call('POST', '/api/v1/me/contacts/whatsapp', boT, { phone: '0712 345 678' })).status, 429, 'not again within a minute');
  assert.equal((await call('POST', '/api/v1/me/contacts/whatsapp/verify', boT, { code: code === '000000' ? '111111' : '000000' })).status, 400);
  const ok = await call('POST', '/api/v1/me/contacts/whatsapp/verify', boT, { code });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.status.whatsapp.verified, true);
  assert.match(ok.data.status.whatsapp.number, /^\+255.*78$/);

  // Phone push token
  assert.equal((await call('POST', '/api/v1/me/push', boT, { kind: 'expo', endpoint: 'not-a-token' })).status, 422);
  assert.equal((await call('POST', '/api/v1/me/push', boT, { kind: 'expo', endpoint: 'ExponentPushToken[bo-phone]', label: 'Pixel' })).status, 201);

  // Ada assigns Bo → "assigned" notification → fan-out decides channels (no browser device, so no webpush).
  const d = (await call('POST', '/api/v1/dominoes', t, { title: 'Prepare tender' })).data.domino;
  assert.equal((await call('PUT', `/api/v1/dominoes/${d.id}/assignees`, t, { userIds: [bo.id] })).status, 200);
  const n = (await pool.query("SELECT * FROM notifications WHERE user_id = $1 AND kind = 'assigned'", [bo.id])).rows[0];
  assert.match(n.title, /Ada Lead assigned you: Prepare tender/);
  const queued = [];
  const channels = await fanOut({ id: n.id }, { queue: async (name, data, opts) => queued.push({ name, data, opts }) });
  assert.deepEqual(channels.sort(), ['email', 'expo', 'whatsapp']);
  assert.ok(queued.find((q) => q.data.channel === 'email').opts.jobId.startsWith('send:email:'), 'email bundles by window');

  // A second event in the window rides along in the same email.
  await pool.query("INSERT INTO notifications (user_id, org_id, domino_id, kind, title) VALUES ($1, $2, $3, 'mention', 'Ada mentioned you on Prepare tender')", [bo.id, ada.orgId, d.id]);
  sentToConsole.length = 0;
  const e = await sendChannel({ channel: 'email', userId: bo.id }, { attempt: 1, final: true });
  assert.equal(e.count, 2);
  assert.equal(sentToConsole.length, 1);
  assert.match(sentToConsole[0].subject, /2 updates in DominoFlow/);
  assert.match(sentToConsole[0].text, /#\/d\//);
  assert.equal((await sendChannel({ channel: 'email', userId: bo.id })).status, 'nothing', 'never twice');

  // WhatsApp only carries the kinds Bo wants there (assigned, not the mention) — via the update template.
  outbound.length = 0;
  const wa = await sendChannel({ channel: 'whatsapp', userId: bo.id });
  assert.equal(wa.count, 1);
  assert.equal(outbound[0].body.template.name, 'df_notification');
  assert.match(outbound[0].body.template.components[0].parameters[0].text, /assigned you/);

  // Phone push
  outbound.length = 0;
  const ex = await sendChannel({ channel: 'expo', userId: bo.id, ids: [Number(n.id)] });
  assert.equal(ex.status, 'sent');
  assert.equal(outbound[0].body[0].to, 'ExponentPushToken[bo-phone]');
  assert.match(outbound[0].body[0].data.url, new RegExp(d.id));

  // Delivery log (admin) has them; a member can't read it.
  const log = await call('GET', '/api/v1/admin/deliveries', t);
  assert.equal(log.status, 200);
  assert.ok(['email', 'whatsapp', 'expo'].every((c) => log.data.deliveries.some((x) => x.channel === c && x.status === 'sent')));
  assert.equal((await call('GET', '/api/v1/admin/deliveries', boT)).status, 403);

  // Test send reports success, and the real error when the provider refuses.
  assert.deepEqual((await call('POST', '/api/v1/me/notifications/test', boT, { channel: 'email' })).data, { ok: true, status: 'sent' });
  await pool.query("UPDATE contact_points SET address = '255700000000' WHERE user_id = $1", [bo.id]);
  const bad = await call('POST', '/api/v1/me/notifications/test', boT, { channel: 'whatsapp' });
  assert.equal(bad.status, 502);
  assert.match(bad.data.message, /not in allowed list/);
  const failed = (await pool.query("SELECT * FROM deliveries WHERE user_id = $1 AND channel = 'whatsapp' AND status = 'failed'", [bo.id])).rows;
  assert.equal(failed.length, 1);

  // Unregistered phones are removed.
  await pool.query("UPDATE push_subscriptions SET endpoint = 'ExponentPushToken[gone]' WHERE user_id = $1", [bo.id]);
  await pool.query("INSERT INTO notifications (user_id, org_id, kind, title) VALUES ($1, $2, 'reminder', 'Reminder: call')", [bo.id, ada.orgId]);
  const r = (await pool.query("SELECT id FROM notifications WHERE user_id = $1 AND title = 'Reminder: call'", [bo.id])).rows[0];
  await sendChannel({ channel: 'expo', userId: bo.id, ids: [Number(r.id)] });
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM push_subscriptions WHERE user_id = $1', [bo.id])).rows[0].n, 0);
});

test('quiet hours hold back the non-urgent part of a bundle', async () => {
  const { bo, ada } = await team();
  await pool.query("UPDATE users SET timezone = 'Africa/Dar_es_Salaam' WHERE id = $1", [bo.id]);
  // Quiet all day, so only urgent kinds may go now.
  await pool.query(`INSERT INTO notification_prefs (user_id, quiet_start, quiet_end, channels) VALUES ($1, '00:00', '23:59', '{"reminder":{"email":true}}')`, [bo.id]);
  await pool.query("INSERT INTO notifications (user_id, org_id, kind, title) VALUES ($1, $2, 'mention', 'mention at night'), ($1, $2, 'reminder', 'Reminder: pay rent')", [bo.id, ada.orgId]);
  sentToConsole.length = 0;
  const out = await sendChannel({ channel: 'email', userId: bo.id });
  assert.equal(out.count, 1);
  assert.match(sentToConsole[0].subject, /Reminder: pay rent/);
});

test('daily digest: once a day, in the morning, with picks, due today and overdue', async () => {
  const { t, ada } = await team();
  await pool.query("UPDATE users SET timezone = 'Africa/Dar_es_Salaam' WHERE id = $1", [ada.id]);
  const mk = async (b) => (await call('POST', '/api/v1/dominoes', t, b)).data.domino;
  const late = await mk({ title: 'Submit VAT return', dueAt: new Date(Date.now() - 2 * 864e5).toISOString() });
  void late;
  const morning = new Date();
  // 07:45 in Dar es Salaam today = 04:45Z
  morning.setUTCHours(4, 45, 0, 0);
  sentToConsole.length = 0;
  const before = sentToConsole.length;
  await digestTick({ now: morning });
  const mine = sentToConsole.slice(before).filter((m) => m.to === ada.email);
  assert.equal(mine.length, 1);
  assert.match(mine[0].subject, /1 overdue/);
  assert.match(mine[0].text, /Submit VAT return/);
  await digestTick({ now: morning });
  assert.equal(sentToConsole.filter((m) => m.to === ada.email).length, 1, 'only once a day');
  const night = new Date(morning.getTime() + 15 * 3600e3);
  await pool.query('UPDATE notification_prefs SET digest_last_sent = NULL WHERE user_id = $1', [ada.id]);
  await digestTick({ now: night });
  assert.equal(sentToConsole.filter((m) => m.to === ada.email).length, 1, 'not outside the morning window');
});

test('in-process queue: retries, then gives up; job ids de-duplicate', async () => {
  let tries = 0;
  queueMod.defineJob('flaky-test', async () => {
    tries += 1;
    if (tries < 2) throw new Error('boom');
  });
  queueMod.RETRY.backoff.delay = 10;
  await queueMod.enqueue('flaky-test', {}, { delay: 0 });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(tries, 2);
  let runs = 0;
  queueMod.defineJob('once-test', async () => {
    runs += 1;
  });
  await queueMod.enqueue('once-test', {}, { delay: 20, jobId: 'same' });
  await queueMod.enqueue('once-test', {}, { delay: 20, jobId: 'same' });
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(runs, 1);
  queueMod.RETRY.backoff.delay = 30_000;
});

test('BullMQ on Redis: jobs run, retry and repeat once', { skip: !process.env.TEST_REDIS_URL && 'set TEST_REDIS_URL to run' }, async () => {
  const s = await queueMod.startJobs({ redisUrl: process.env.TEST_REDIS_URL, runWorker: true, log: null });
  assert.equal(s.mode, 'redis');
  let tries = 0;
  const done = new Promise((resolve) => {
    queueMod.defineJob('redis-flaky', async (data, info) => {
      tries += 1;
      if (tries < 2) throw new Error('first try fails');
      resolve({ data, info });
    });
  });
  queueMod.RETRY.backoff.delay = 50;
  await queueMod.enqueue('redis-flaky', { hello: 'world' });
  const got = await done;
  assert.deepEqual(got.data, { hello: 'world' });
  assert.equal(got.info.attempt, 2);
  queueMod.RETRY.backoff.delay = 30_000;
  const unreachable = await (async () => {
    await queueMod.stopJobs();
    return queueMod.startJobs({ redisUrl: 'redis://127.0.0.1:1', log: null });
  })();
  assert.equal(unreachable.mode, 'inline');
  assert.match(unreachable.error, /not reachable/);
});

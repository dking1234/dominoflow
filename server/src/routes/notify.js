// Notification settings: what reaches you where, browser/phone push devices, WhatsApp number,
// test sends, and (admins) the delivery log.
import { Router } from 'express';
import { createHash, randomInt } from 'node:crypto';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { config } from '../config.js';
import { AppError } from '../engine/errors.js';
import { requireRole } from '../engine/permissions.js';
import { CHANNELS, EVENTS, channelsConfigured, effectiveGrid, loadPrefs } from '../notify/prefs.js';
import { sendChannel, resetExpoCache } from '../notify/dispatch.js';
import { vapidKeys } from '../notify/channels/webpush.js';
import { normalizePhone, sendCode, whatsappReady } from '../notify/channels/whatsapp.js';
import { jobsStatus, queueCounts } from '../jobs/queue.js';

export const notifyRouter = Router();

const hashCode = (userId, code) => createHash('sha256').update(`${userId}:${code}:${config.jwtSecret}`).digest('hex');
const mask = (n) => (n ? `+${n.slice(0, n.length - 6)}••••${n.slice(-2)}` : null);

async function settings(userId) {
  const prefs = await loadPrefs(pool, userId);
  const user = (await pool.query('SELECT email FROM users WHERE id = $1', [userId])).rows[0];
  const wa = (await pool.query("SELECT address, verified_at FROM contact_points WHERE user_id = $1 AND channel = 'whatsapp'", [userId])).rows[0];
  const devices = (await pool.query('SELECT id, kind, label, created_at, last_used_at FROM push_subscriptions WHERE user_id = $1 ORDER BY created_at', [userId])).rows;
  const ready = channelsConfigured();
  return {
    events: EVENTS.map(({ key, label, urgent }) => ({ key, label, urgent: Boolean(urgent) })),
    channels: CHANNELS,
    grid: effectiveGrid(prefs),
    quiet: { enabled: prefs.quietEnabled, start: prefs.quietStart, end: prefs.quietEnd },
    digest: { email: prefs.digestEmail, whatsapp: prefs.digestWhatsapp, time: process.env.DIGEST_TIME || '07:30' },
    status: {
      email: { ready: ready.email, address: user?.email ?? null },
      webpush: { ready: ready.webpush, publicKey: ready.webpush ? vapidKeys().publicKey : null, devices: devices.filter((d) => d.kind === 'web') },
      expo: { ready: ready.expo, devices: devices.filter((d) => d.kind === 'expo') },
      whatsapp: { ready: ready.whatsapp, number: mask(wa?.address), verified: Boolean(wa?.verified_at) },
    },
    jobs: jobsStatus(),
  };
}

notifyRouter.get('/me/notification-prefs', async (req, res) => {
  res.json(await settings(req.user.id));
});

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
notifyRouter.put('/me/notification-prefs', async (req, res) => {
  const body = z
    .object({
      grid: z.record(z.string(), z.record(z.enum(['email', 'webpush', 'expo', 'whatsapp']), z.boolean())).optional(),
      quiet: z.object({ enabled: z.boolean(), start: hhmm, end: hhmm }).partial().optional(),
      digest: z.object({ email: z.boolean(), whatsapp: z.boolean() }).partial().optional(),
    })
    .parse(req.body ?? {});
  const cur = await loadPrefs(pool, req.user.id);
  const keys = new Set(EVENTS.map((e) => e.key));
  const channels = { ...cur.channels };
  for (const [k, v] of Object.entries(body.grid ?? {})) if (keys.has(k)) channels[k] = { ...(channels[k] ?? {}), ...v };
  await pool.query(
    `INSERT INTO notification_prefs (user_id, channels, quiet_enabled, quiet_start, quiet_end, digest_email, digest_whatsapp, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now())
     ON CONFLICT (user_id) DO UPDATE SET channels = EXCLUDED.channels, quiet_enabled = EXCLUDED.quiet_enabled, quiet_start = EXCLUDED.quiet_start,
       quiet_end = EXCLUDED.quiet_end, digest_email = EXCLUDED.digest_email, digest_whatsapp = EXCLUDED.digest_whatsapp, updated_at = now()`,
    [
      req.user.id,
      JSON.stringify(channels),
      body.quiet?.enabled ?? cur.quietEnabled,
      body.quiet?.start ?? cur.quietStart,
      body.quiet?.end ?? cur.quietEnd,
      body.digest?.email ?? cur.digestEmail,
      body.digest?.whatsapp ?? cur.digestWhatsapp,
    ],
  );
  res.json(await settings(req.user.id));
});

// ---- push devices
notifyRouter.get('/push/vapid-key', (_req, res) => res.json({ publicKey: vapidKeys().publicKey || null }));

notifyRouter.post('/me/push', async (req, res) => {
  const b = z
    .object({
      kind: z.enum(['web', 'expo']),
      endpoint: z.string().min(10).max(1000),
      keys: z.object({ p256dh: z.string(), auth: z.string() }).optional(),
      label: z.string().max(120).optional(),
    })
    .parse(req.body);
  if (b.kind === 'web' && !b.keys) throw new AppError(422, 'bad_subscription', 'a browser subscription needs its keys');
  if (b.kind === 'expo' && !/^(Exponent|Expo)PushToken\[.+\]$/.test(b.endpoint)) throw new AppError(422, 'bad_token', 'not an Expo push token');
  await pool.query(
    `INSERT INTO push_subscriptions (user_id, kind, endpoint, keys, label) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, keys = EXCLUDED.keys, label = EXCLUDED.label`,
    [req.user.id, b.kind, b.endpoint, b.keys ? JSON.stringify(b.keys) : null, b.label ?? null],
  );
  resetExpoCache();
  res.status(201).json(await settings(req.user.id));
});

notifyRouter.delete('/me/push', async (req, res) => {
  const b = z.object({ endpoint: z.string().optional(), id: z.coerce.number().int().optional() }).parse(req.body ?? {});
  await pool.query('DELETE FROM push_subscriptions WHERE user_id = $1 AND (endpoint = $2 OR id = $3)', [req.user.id, b.endpoint ?? '', b.id ?? -1]);
  res.json(await settings(req.user.id));
});

// ---- WhatsApp number (confirmed with a 6-digit code sent over WhatsApp)
notifyRouter.post('/me/contacts/whatsapp', async (req, res) => {
  const { phone } = z.object({ phone: z.string().min(6).max(30) }).parse(req.body);
  if (!whatsappReady()) throw new AppError(400, 'whatsapp_off', "WhatsApp isn't set up on this server yet (WHATSAPP_TOKEN, WHATSAPP_PHONE_ID)");
  const number = normalizePhone(phone);
  if (!number) throw new AppError(422, 'bad_phone', 'enter the number with its country code, e.g. +255 712 345 678');
  const prev = (await pool.query("SELECT code_expires_at FROM contact_points WHERE user_id = $1 AND channel = 'whatsapp'", [req.user.id])).rows[0];
  if (prev?.code_expires_at && Date.parse(prev.code_expires_at) - 9 * 60_000 > Date.now()) {
    throw new AppError(429, 'too_soon', 'a code was just sent; wait a minute before asking again');
  }
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  try {
    await sendCode(number, code);
    if (process.env.WHATSAPP_TEMPLATE_VERIFY === 'hello_world') console.log(`whatsapp code for ${req.user.name}: ${code} (hello_world test mode)`);
  } catch (err) {
    throw new AppError(502, 'whatsapp_failed', err.message);
  }
  await pool.query(
    `INSERT INTO contact_points (user_id, channel, address, verified_at, code_hash, code_expires_at, code_attempts)
     VALUES ($1, 'whatsapp', $2, NULL, $3, now() + interval '10 minutes', 0)
     ON CONFLICT (user_id, channel) DO UPDATE SET address = EXCLUDED.address, verified_at = NULL, code_hash = EXCLUDED.code_hash,
       code_expires_at = EXCLUDED.code_expires_at, code_attempts = 0`,
    [req.user.id, number, hashCode(req.user.id, code)],
  );
  res.json({ number: mask(number), expiresInMinutes: 10 });
});

notifyRouter.post('/me/contacts/whatsapp/verify', async (req, res) => {
  const { code } = z.object({ code: z.string().regex(/^\d{6}$/) }).parse(req.body);
  const c = (await pool.query("SELECT * FROM contact_points WHERE user_id = $1 AND channel = 'whatsapp'", [req.user.id])).rows[0];
  if (!c?.code_hash) throw new AppError(400, 'no_code', 'ask for a code first');
  if (c.code_attempts >= 5) throw new AppError(429, 'too_many', 'too many wrong codes; ask for a new one');
  if (Date.parse(c.code_expires_at) < Date.now()) throw new AppError(400, 'expired', 'that code has expired; ask for a new one');
  if (hashCode(req.user.id, code) !== c.code_hash) {
    await pool.query("UPDATE contact_points SET code_attempts = code_attempts + 1 WHERE user_id = $1 AND channel = 'whatsapp'", [req.user.id]);
    throw new AppError(400, 'wrong_code', 'that code is not right');
  }
  await pool.query(
    "UPDATE contact_points SET verified_at = now(), code_hash = NULL, code_expires_at = NULL WHERE user_id = $1 AND channel = 'whatsapp'",
    [req.user.id],
  );
  res.json(await settings(req.user.id));
});

notifyRouter.delete('/me/contacts/whatsapp', async (req, res) => {
  await pool.query("DELETE FROM contact_points WHERE user_id = $1 AND channel = 'whatsapp'", [req.user.id]);
  res.json(await settings(req.user.id));
});

// ---- test a channel right now (bypasses settings and quiet hours; reports the real error)
notifyRouter.post('/me/notifications/test', async (req, res) => {
  const { channel } = z.object({ channel: z.enum(['email', 'webpush', 'expo', 'whatsapp']) }).parse(req.body);
  const n = (
    await pool.query(
      `INSERT INTO notifications (user_id, org_id, kind, title, body) VALUES ($1, $2, 'test', 'Test from DominoFlow', $3) RETURNING id`,
      [req.user.id, req.user.orgId, `If you can read this, ${channel === 'webpush' ? 'browser notifications' : channel === 'expo' ? 'phone notifications' : channel} work.`],
    )
  ).rows[0];
  try {
    const out = await sendChannel({ channel, userId: req.user.id, ids: [Number(n.id)] }, { attempt: 1, final: true });
    res.json({ ok: out.status === 'sent', status: out.status });
  } catch (err) {
    throw new AppError(502, 'send_failed', err.message);
  }
});

// ---- admins: what was sent, what failed
notifyRouter.get('/admin/deliveries', async (req, res) => {
  const client = await pool.connect();
  try {
    await requireRole(client, req.user, ['admin'], 'the delivery log is for admins');
    const rows = (
      await client.query(
        `SELECT d.id, d.channel, d.status, d.detail, d.attempts, d.created_at, d.notification_ids, u.name
         FROM deliveries d JOIN users u ON u.id = d.user_id
         WHERE d.org_id = $1 OR (d.org_id IS NULL AND d.user_id IN (SELECT user_id FROM memberships WHERE org_id = $1))
         ORDER BY d.created_at DESC LIMIT 100`,
        [req.user.orgId],
      )
    ).rows;
    res.json({ deliveries: rows, jobs: jobsStatus(), queue: await queueCounts() });
  } finally {
    client.release();
  }
});

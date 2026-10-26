// Notification delivery: after a notification is written (in-app), one job fans it out to the channels the
// person wants; email and WhatsApp bundle what arrives within a couple of minutes into one message.
import { pool } from '../db/pool.js';
import { setting } from '../engine/settings.js';
import { enqueue } from '../jobs/queue.js';
import { anyChannel, channelsConfigured, isUrgent, loadPrefs, quietDelay, wants } from './prefs.js';
import { render } from './template.js';
import { sendEmail } from './channels/email.js';
import { sendWebPush } from './channels/webpush.js';
import { sendExpo } from './channels/expo.js';
import { sendUpdate } from './channels/whatsapp.js';

export const BUNDLE_MS = Number(process.env.NOTIFY_BUNDLE_SECONDS || 90) * 1000;
export const WHATSAPP_DAILY_CAP = Number(process.env.WHATSAPP_DAILY_CAP || 10);
export const appUrl = () => (setting('public_url') || process.env.APP_URL || process.env.CORS_ORIGIN?.split(',')[0] || 'http://localhost:5173').trim().replace(/\/$/, '');
export const linkTo = (dominoId) => (dominoId ? `${appUrl()}/#/d/${dominoId}` : appUrl());

// Is anyone set up for phone push? (Cached briefly; saves a job per notification when nobody is.)
let expoCache = { at: 0, any: false };
async function anyExpo() {
  if (Date.now() - expoCache.at < 60_000) return expoCache.any;
  try {
    const any = (await pool.query("SELECT 1 FROM push_subscriptions WHERE kind = 'expo' LIMIT 1")).rowCount > 0;
    expoCache = { at: Date.now(), any };
  } catch {
    expoCache = { at: Date.now(), any: false };
  }
  return expoCache.any;
}
export const resetExpoCache = () => (expoCache = { at: 0, any: false });

/** Queue the fan-out for a freshly written notification (runs after its transaction has committed). */
export async function dispatch(n) {
  if (!n?.id || !(anyChannel() || (await anyExpo()))) return;
  try {
    await enqueue('notify', { id: Number(n.id) }, { delay: Number(process.env.NOTIFY_DELAY_MS ?? 1500) });
  } catch (err) {
    console.error('could not queue notification:', err.message);
  }
}

async function logDelivery(client, { userId, orgId, ids, channel, status, detail = null, providerId = null, attempts = 1 }) {
  await client.query(
    `INSERT INTO deliveries (user_id, org_id, notification_ids, channel, status, detail, provider_id, attempts) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [userId, orgId, ids, channel, status, detail?.slice(0, 1000) ?? null, providerId, attempts],
  );
}

/** Job "notify": decide channels for one notification and queue the sends. */
export async function fanOut({ id }, { db = pool, queue = enqueue } = {}) {
  const n = (
    await db.query(
      `SELECT n.*, coalesce(u.timezone, 'Africa/Dar_es_Salaam') AS tz FROM notifications n JOIN users u ON u.id = n.user_id WHERE n.id = $1`,
      [id],
    )
  ).rows[0];
  if (!n) return []; // its transaction rolled back
  const prefs = await loadPrefs(db, n.user_id);
  const ready = channelsConfigured();
  const delay = quietDelay(prefs, n.tz, n.kind);
  const queued = [];
  const devices = new Set((await db.query('SELECT DISTINCT kind FROM push_subscriptions WHERE user_id = $1', [n.user_id])).rows.map((r) => (r.kind === 'web' ? 'webpush' : 'expo')));
  for (const channel of ['webpush', 'expo']) {
    if (!ready[channel] || !devices.has(channel) || !wants(prefs, n.kind, channel)) continue;
    await queue('send', { channel, userId: n.user_id, ids: [Number(n.id)] }, { delay });
    queued.push(channel);
  }
  for (const channel of ['email', 'whatsapp']) {
    if (!ready[channel] || !wants(prefs, n.kind, channel)) continue;
    const at = Date.now() + Math.max(delay, n.kind === 'test' ? 0 : BUNDLE_MS);
    // One job per person/channel/window: later events in the window ride along.
    await queue('send', { channel, userId: n.user_id }, { delay: at - Date.now(), jobId: `send:${channel}:${n.user_id}:${Math.floor(at / BUNDLE_MS)}` });
    queued.push(channel);
  }
  return queued;
}

/** Notifications for this person not yet delivered on this channel (and wanted there). */
async function pending(db, userId, channel, ids, prefs, tz) {
  const rows = ids
    ? (await db.query('SELECT n.*, d.title AS domino_title, o.name AS org_name FROM notifications n LEFT JOIN dominoes d ON d.id = n.domino_id LEFT JOIN orgs o ON o.id = n.org_id WHERE n.id = ANY($1)', [ids])).rows
    : (
        await db.query(
          `SELECT n.*, d.title AS domino_title, o.name AS org_name FROM notifications n
           LEFT JOIN dominoes d ON d.id = n.domino_id LEFT JOIN orgs o ON o.id = n.org_id
           WHERE n.user_id = $1 AND n.created_at > now() - interval '1 day'
           ORDER BY n.created_at`,
          [userId],
        )
      ).rows;
  const sent = new Set(
    (
      await db.query(
        `SELECT unnest(notification_ids) AS id FROM deliveries WHERE user_id = $1 AND channel = $2 AND status IN ('sent', 'skipped') AND created_at > now() - interval '2 days'`,
        [userId, channel],
      )
    ).rows.map((r) => Number(r.id)),
  );
  // During quiet hours only urgent ones go now; the rest wait for their own (delayed) job.
  const quiet = (kind) => quietDelay(prefs, tz, kind) > 0;
  return rows.filter((n) => !sent.has(Number(n.id)) && wants(prefs, n.kind, channel) && (ids || !quiet(n.kind)));
}

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** Job "send": deliver pending notifications on one channel. */
export async function sendChannel({ channel, userId, ids = null }, { attempt = 1, final = true } = {}, { db = pool } = {}) {
  const user = (await db.query("SELECT id, name, email, coalesce(timezone, 'Africa/Dar_es_Salaam') AS tz, deactivated_at, deleted_at FROM users WHERE id = $1", [userId])).rows[0];
  if (!user || user.deactivated_at || user.deleted_at) return { status: 'skipped' }; // deactivated people get nothing until they return
  const prefs = await loadPrefs(db, userId);
  const items = await pending(db, userId, channel, ids, prefs, user.tz);
  if (!items.length) return { status: 'nothing' };
  const nIds = items.map((n) => Number(n.id));
  const orgId = items[0].org_id;
  const log = (status, detail, providerId) => logDelivery(db, { userId, orgId, ids: nIds, channel, status, detail, providerId, attempts: attempt });
  const one = items.length === 1 ? items[0] : null;
  const headline = one ? one.title : `${plural(items.length, 'update')} in DominoFlow`;
  const link = linkTo(one?.domino_id ?? null);

  try {
    if (channel === 'email') {
      if (!user.email) return log('skipped', 'no email address'), { status: 'skipped' };
      const first = user.name.split(' ')[0];
      const mail = render({
        preheader: one ? (one.body || one.title) : items.slice(0, 3).map((n) => n.title).join(' · '),
        title: one ? one.title : `${plural(items.length, 'update')} for you`,
        greeting: `Hi ${first},`,
        intro: one ? (one.org_name ? `In ${one.org_name}:` : '') : 'Here is what changed since you last looked.',
        items: items.map((n) => ({ title: n.title, body: n.body, meta: n.org_name, url: linkTo(n.domino_id), tag: n.kind === 'overdue' ? 'late' : null })),
        cta: { label: one?.domino_id ? 'Open the task' : 'Open DominoFlow', url: link },
      });
      const id = await sendEmail({ to: user.email, subject: headline, text: mail.text, html: mail.html });
      await log('sent', null, id);
    } else if (channel === 'whatsapp') {
      const contact = (await db.query("SELECT address FROM contact_points WHERE user_id = $1 AND channel = 'whatsapp' AND verified_at IS NOT NULL", [userId])).rows[0];
      if (!contact) return log('skipped', 'no verified WhatsApp number'), { status: 'skipped' };
      const today = (await db.query("SELECT count(*)::int AS n FROM deliveries WHERE user_id = $1 AND channel = 'whatsapp' AND status = 'sent' AND created_at > now() - interval '1 day'", [userId])).rows[0].n;
      if (today >= WHATSAPP_DAILY_CAP && !items.some((n) => n.kind === 'test')) return log('skipped', `daily WhatsApp limit (${WHATSAPP_DAILY_CAP}) reached; it will be in the digest`), { status: 'skipped' };
      const details = one ? `${one.body ? `${one.body} ` : ''}${link}` : `${items.slice(0, 3).map((n) => n.title).join('; ')}${items.length > 3 ? '…' : ''} ${appUrl()}`;
      const id = await sendUpdate(contact.address, headline, details);
      await log('sent', null, id);
    } else if (channel === 'webpush' || channel === 'expo') {
      const subs = (await db.query('SELECT * FROM push_subscriptions WHERE user_id = $1 AND kind = $2', [userId, channel === 'webpush' ? 'web' : 'expo'])).rows;
      if (!subs.length) return log('skipped', 'no device registered'), { status: 'skipped' };
      const payload = { title: headline, body: one?.body ?? (one?.domino_title ? `In ${one.org_name ?? 'DominoFlow'}` : ''), url: link, tag: one ? `n${one.id}` : 'df' };
      let ok = 0;
      const errors = [];
      if (channel === 'webpush') {
        for (const s of subs) {
          try {
            const r = await sendWebPush(s, payload);
            if (r.gone) await db.query('DELETE FROM push_subscriptions WHERE id = $1', [s.id]);
            else ok += 1;
          } catch (err) {
            errors.push(err.message);
          }
        }
      } else {
        const results = await sendExpo(subs.map((s) => s.endpoint), { title: payload.title, body: payload.body, data: { url: link, dominoId: one?.domino_id ?? null } });
        for (const r of results) {
          if (r.gone) await db.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [r.token]);
          else if (r.ok) ok += 1;
          else errors.push(r.error);
        }
      }
      if (ok) {
        await db.query('UPDATE push_subscriptions SET last_used_at = now() WHERE user_id = $1 AND kind = $2', [userId, channel === 'webpush' ? 'web' : 'expo']);
        await log('sent', errors.length ? errors.join('; ') : null);
      } else if (errors.length) throw new Error(errors.join('; '));
      else await log('skipped', 'all devices unregistered');
    }
    return { status: 'sent', count: items.length };
  } catch (err) {
    if (final) await log('failed', err.message);
    throw err; // retried by the queue
  }
}


export { isUrgent };

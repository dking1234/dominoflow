// Account center (every signed-in person, for their own account): profile details, email change, signed-in devices,
// backup codes, trusted devices, security checkup, download your information, deactivate / delete.
import crypto from 'node:crypto';
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { pool, tx } from '../db/pool.js';
import { AppError } from '../engine/errors.js';
import { envSuperEmails } from '../engine/system.js';
import { listSessions, revokeOtherSessions, revokeSession } from '../engine/sessions.js';
import { removeMember } from '../engine/workspaces.js';
import { authEvent, hit } from '../middleware/security.js';
import { disconnectSession, disconnectUser } from '../realtime.js';
import { emailReady } from '../notify/channels/email.js';
import { sendDeletion, sendEmailChanged, sendOtp } from '../notify/mail.js';

export const accountRouter = Router();
const uuid = z.string().uuid();
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
export const DELETE_AFTER_DAYS = 30;

const me = async (id) => (await pool.query('SELECT * FROM users WHERE id = $1', [id])).rows[0];

/** Confirm the password before sensitive changes (limited tries). */
async function confirmPassword(req, password) {
  hit(`pw-check:${req.user.id}`, 10, 15 * 60_000);
  const u = await me(req.user.id);
  if (!u || !(await bcrypt.compare(String(password ?? ''), u.password_hash))) throw new AppError(422, 'bad_password', 'your password is not right');
  return u;
}

// ---------------------------------------------------------------- profile details
const profileOut = (u) => ({
  name: u.name,
  email: u.email,
  emailVerified: Boolean(u.email_verified_at),
  phone: u.phone ?? null,
  timezone: u.timezone,
  workStart: u.work_start ?? null,
  workEnd: u.work_end ?? null,
  workDays: u.work_days ?? null,
  createdAt: u.created_at,
});

accountRouter.get('/account', async (req, res) => res.json({ profile: profileOut(await me(req.user.id)) }));

const validTz = (tz) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

accountRouter.patch('/account/profile', async (req, res) => {
  const input = z
    .object({
      phone: z.string().trim().max(30).nullable().optional(),
      timezone: z.string().max(64).optional(),
      workStart: z.number().int().min(0).max(1439).nullable().optional(),
      workEnd: z.number().int().min(1).max(1440).nullable().optional(),
      workDays: z.array(z.number().int().min(1).max(7)).max(7).nullable().optional(),
    })
    .parse(req.body);
  if (input.timezone !== undefined && !validTz(input.timezone)) throw new AppError(422, 'bad_timezone', 'unknown time zone');
  let phone = input.phone;
  if (phone) {
    const digits = phone.replace(/[^\d+]/g, '');
    if (!/^\+?\d{9,15}$/.test(digits)) throw new AppError(422, 'bad_phone', 'enter a phone number like +255 712 345 678');
    phone = digits.startsWith('+') ? digits : `+${digits.replace(/^0/, '255')}`;
  }
  if (input.workStart != null && input.workEnd != null && input.workEnd <= input.workStart) throw new AppError(422, 'bad_hours', 'the working day must end after it starts');
  const sets = [];
  const vals = [req.user.id];
  const add = (col, v) => {
    if (v === undefined) return;
    vals.push(v);
    sets.push(`${col} = $${vals.length}`);
  };
  add('phone', phone === '' ? null : phone);
  add('timezone', input.timezone);
  add('work_start', input.workStart);
  add('work_end', input.workEnd);
  add('work_days', input.workDays ? [...new Set(input.workDays)].sort() : input.workDays);
  if (!sets.length) return res.json({ profile: profileOut(await me(req.user.id)) });
  const u = (await pool.query(`UPDATE users SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, vals)).rows[0];
  res.json({ profile: profileOut(u) });
});

// ---------------------------------------------------------------- change email (code to the new address; alert to the old one)
const OTP_TTL = 10;
accountRouter.post('/account/email', async (req, res) => {
  const { email, password } = z.object({ email: z.string().trim().email().max(200), password: z.string() }).parse(req.body);
  const u = await confirmPassword(req, password);
  if (email.toLowerCase() === u.email.toLowerCase()) throw new AppError(422, 'same_email', 'that is already your email');
  if ((await pool.query('SELECT 1 FROM users WHERE lower(email) = lower($1)', [email])).rowCount) throw new AppError(409, 'email_taken', 'another account uses that email');
  if (!emailReady()) throw new AppError(503, 'email_unavailable', 'changing email needs working email on the server');
  hit(`email-change:${u.id}`, 5, 60 * 60_000);
  await pool.query("UPDATE otp_challenges SET used_at = now() WHERE user_id = $1 AND purpose = 'email' AND used_at IS NULL", [u.id]);
  const id = crypto.randomUUID();
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  await pool.query("INSERT INTO otp_challenges (id, user_id, purpose, code_hash, data) VALUES ($1, $2, 'email', $3, $4)", [
    id,
    u.id,
    sha(`${id}:${code}`),
    JSON.stringify({ email }),
  ]);
  const sent = await sendOtp(email, { name: u.name, code, purpose: 'email' });
  if (!sent.emailed) throw new AppError(503, 'email_unavailable', 'the code could not be sent to that address');
  res.json({ challenge: id, email, expiresInMin: OTP_TTL });
});

accountRouter.post('/account/email/confirm', async (req, res) => {
  const { challenge, code } = z.object({ challenge: uuid, code: z.string().trim().regex(/^\d{6}$/, 'the code is 6 digits') }).parse(req.body);
  // Check the code outside any transaction, so a wrong try is counted (and nothing waits on a lock).
  const ch = (await pool.query("SELECT * FROM otp_challenges WHERE id = $1 AND user_id = $2 AND purpose = 'email'", [challenge, req.user.id])).rows[0];
  if (!ch || ch.used_at) throw new AppError(404, 'otp_invalid', 'this code is no longer valid; start again');
  if (new Date(ch.expires_at) < new Date()) throw new AppError(410, 'otp_expired', 'the code expired; start again');
  if (ch.attempts >= 5) throw new AppError(429, 'otp_locked', 'too many wrong codes; start again');
  if (sha(`${ch.id}:${code}`) !== ch.code_hash) {
    await pool.query('UPDATE otp_challenges SET attempts = attempts + 1 WHERE id = $1', [ch.id]);
    throw new AppError(422, 'otp_wrong', 'wrong code');
  }
  const out = await tx(async (c) => {
    const claimed = await c.query('UPDATE otp_challenges SET used_at = now() WHERE id = $1 AND used_at IS NULL RETURNING data', [ch.id]);
    if (!claimed.rowCount) throw new AppError(404, 'otp_invalid', 'this code was already used');
    const newEmail = claimed.rows[0].data.email;
    if ((await c.query('SELECT 1 FROM users WHERE lower(email) = lower($1) AND id <> $2', [newEmail, req.user.id])).rowCount) {
      throw new AppError(409, 'email_taken', 'another account uses that email now');
    }
    const old = (await c.query('SELECT email, name FROM users WHERE id = $1', [req.user.id])).rows[0];
    await c.query('UPDATE users SET email = $2, email_verified_at = now() WHERE id = $1', [req.user.id, newEmail]);
    return { old, newEmail };
  });
  await sendEmailChanged(out.old.email, { name: out.old.name, newEmail: out.newEmail }); // never throws
  authEvent(req, 'email_changed', { userId: req.user.id, email: out.newEmail });
  res.json({ ok: true, email: out.newEmail });
});

// ---------------------------------------------------------------- signed-in devices
accountRouter.get('/account/sessions', async (req, res) => res.json({ sessions: await listSessions(req.user.id, req.user.sid) }));

accountRouter.delete('/account/sessions/:id', async (req, res) => {
  const sid = uuid.parse(req.params.id);
  await revokeSession(pool, req.user.id, sid);
  disconnectSession(sid);
  authEvent(req, sid === req.user.sid ? 'signed_out' : 'device_signed_out', { userId: req.user.id, email: req.user.email });
  res.json({ ok: true, current: sid === req.user.sid });
});

// Sign out of this device (the token stops working at once, not just in this browser).
accountRouter.post('/account/logout', async (req, res) => {
  if (req.user.sid) await revokeSession(pool, req.user.id, req.user.sid);
  authEvent(req, 'signed_out', { userId: req.user.id, email: req.user.email });
  res.json({ ok: true });
});

// ---------------------------------------------------------------- backup codes
const newBackupCode = () => {
  const raw = crypto.randomBytes(5).toString('hex'); // 10 hex characters
  return `${raw.slice(0, 5)}-${raw.slice(5)}`;
};

accountRouter.get('/account/backup-codes', async (req, res) => {
  const r = (
    await pool.query('SELECT count(*) FILTER (WHERE used_at IS NULL)::int AS remaining, count(*)::int AS total, max(created_at) AS created_at FROM backup_codes WHERE user_id = $1', [req.user.id])
  ).rows[0];
  res.json(r);
});

accountRouter.post('/account/backup-codes', async (req, res) => {
  const { password } = z.object({ password: z.string() }).parse(req.body);
  await confirmPassword(req, password);
  const codes = Array.from({ length: 10 }, newBackupCode);
  await tx(async (c) => {
    await c.query('DELETE FROM backup_codes WHERE user_id = $1', [req.user.id]); // new set replaces the old one
    for (const code of codes) await c.query('INSERT INTO backup_codes (user_id, code_hash) VALUES ($1, $2)', [req.user.id, sha(code.replace(/-/g, ''))]);
  });
  authEvent(req, 'backup_codes_created', { userId: req.user.id, email: req.user.email });
  res.json({ codes }); // shown once; only hashes are stored
});

// ---------------------------------------------------------------- trusted devices
accountRouter.get('/account/trusted-devices', async (req, res) => {
  const { rows } = await pool.query(
    'SELECT id, device, created_at, last_used_at, expires_at FROM trusted_devices WHERE user_id = $1 AND expires_at > now() ORDER BY created_at DESC',
    [req.user.id],
  );
  res.json({ devices: rows });
});
accountRouter.delete('/account/trusted-devices/:id', async (req, res) => {
  await pool.query('DELETE FROM trusted_devices WHERE id = $1 AND user_id = $2', [uuid.parse(req.params.id), req.user.id]);
  res.json({ ok: true });
});
accountRouter.delete('/account/trusted-devices', async (req, res) => {
  await pool.query('DELETE FROM trusted_devices WHERE user_id = $1', [req.user.id]);
  res.json({ ok: true });
});

// ---------------------------------------------------------------- security checkup
accountRouter.get('/account/checkup', async (req, res) => {
  const u = await me(req.user.id);
  const q = async (sql, p = [u.id]) => (await pool.query(sql, p)).rows[0];
  const backup = await q('SELECT count(*) FILTER (WHERE used_at IS NULL)::int AS left, count(*)::int AS total FROM backup_codes WHERE user_id = $1');
  const failed = await q("SELECT count(*)::int AS n FROM auth_events WHERE user_id = $1 AND kind IN ('login_failed','login_locked','otp_failed') AND created_at > now() - interval '7 days'");
  const sessions = await listSessions(u.id, req.user.sid);
  const stale = sessions.filter((s) => !s.current && Date.now() - new Date(s.last_seen_at).getTime() > 30 * 864e5).length;
  const pwDate = u.password_changed_at ?? u.created_at;
  const pwDays = Math.floor((Date.now() - new Date(pwDate).getTime()) / 864e5);
  const items = [
    { key: 'email', ok: Boolean(u.email_verified_at), title: 'Email confirmed', fix: 'Confirm your email so password resets and sign-in codes reach you.', action: 'profile' },
    { key: 'otp', ok: Boolean(u.otp_enabled), title: 'Sign-in codes on', fix: 'Turn on sign-in codes: a stolen password alone is then not enough.', action: 'otp' },
    {
      key: 'backup',
      ok: !u.otp_enabled || backup.left > 0,
      title: u.otp_enabled ? `Backup codes (${backup.left} left)` : 'Backup codes',
      fix: backup.total ? 'You have used all your backup codes; make a new set.' : 'Make backup codes so you can still sign in if your email is unavailable.',
      action: 'backup',
    },
    { key: 'password', ok: pwDays <= 180, title: `Password changed ${pwDays} day${pwDays === 1 ? '' : 's'} ago`, fix: 'Your password is over 6 months old; change it.', action: 'password' },
    { key: 'devices', ok: stale === 0, title: `${sessions.length} signed-in device${sessions.length === 1 ? '' : 's'}`, fix: `${stale} device${stale === 1 ? ' has' : 's have'} not been used for 30+ days; sign ${stale === 1 ? 'it' : 'them'} out.`, action: 'devices' },
    { key: 'failed', ok: failed.n === 0, title: failed.n ? `${failed.n} failed sign-in${failed.n === 1 ? '' : 's'} this week` : 'No failed sign-ins this week', fix: 'Someone tried wrong passwords or codes. If it was not you, change your password and turn on sign-in codes.', action: 'password' },
    { key: 'phone', ok: Boolean(u.phone), title: 'Phone number added', fix: 'Add a phone number so your admin can reach you and WhatsApp alerts can work.', action: 'profile' },
  ];
  const score = Math.round((items.filter((i) => i.ok).length / items.length) * 100);
  res.json({ score, items });
});

// ---------------------------------------------------------------- download your information
accountRouter.get('/account/export', async (req, res) => {
  hit(`export:${req.user.id}`, 5, 60 * 60_000);
  const id = req.user.id;
  const rows = async (sql) => (await pool.query(sql, [id])).rows;
  const u = await me(id);
  const data = {
    exportedAt: new Date().toISOString(),
    about: 'Everything DominoFlow holds about you. Files you attached are listed by name; download them from their tasks.',
    profile: { ...profileOut(u), otpEnabled: u.otp_enabled, passwordChangedAt: u.password_changed_at },
    workspaces: await rows(`SELECT o.name, o.kind, m.role, m.joined_at FROM memberships m JOIN orgs o ON o.id = m.org_id WHERE m.user_id = $1 AND NOT m.via_system`),
    tasks: await rows(`SELECT o.name AS workspace, d.title, d.description, d.level, d.state, d.priority, d.due_at, d.created_at, d.fell_at,
                              CASE WHEN d.owner_id = $1 THEN 'owner' ELSE 'assigned' END AS your_part
                       FROM dominoes d JOIN orgs o ON o.id = d.org_id
                       WHERE d.archived_at IS NULL AND (d.owner_id = $1 OR EXISTS (SELECT 1 FROM assignments a WHERE a.domino_id = d.id AND a.user_id = $1))
                       ORDER BY d.created_at`),
    workLogged: await rows(`SELECT d.title AS task, e.minutes_spent, e.note, e.created_at FROM executions e JOIN dominoes d ON d.id = e.domino_id WHERE e.user_id = $1 ORDER BY e.created_at`),
    comments: await rows(`SELECT d.title AS task, c.body, c.created_at FROM comments c JOIN dominoes d ON d.id = c.domino_id WHERE c.author_id = $1 AND c.deleted_at IS NULL ORDER BY c.created_at`),
    files: await rows(`SELECT d.title AS task, a.filename, a.size_bytes, a.created_at FROM attachments a JOIN dominoes d ON d.id = a.domino_id WHERE a.uploader_id = $1 AND a.deleted_at IS NULL ORDER BY a.created_at`),
    assistantChats: await rows(`SELECT role, content, created_at FROM assistant_messages WHERE user_id = $1 ORDER BY created_at`),
    notifications: await rows(`SELECT kind, title, body, created_at, read_at FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1000`),
    signInHistory: await rows(`SELECT kind, ip, user_agent, created_at FROM auth_events WHERE user_id = $1 ORDER BY created_at DESC`),
    devices: await rows(`SELECT device, ip, created_at, last_seen_at, revoked_at FROM sessions WHERE user_id = $1 ORDER BY created_at DESC`),
  };
  authEvent(req, 'data_exported', { userId: id, email: u.email });
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('content-disposition', `attachment; filename="dominoflow-my-data-${new Date().toISOString().slice(0, 10)}.json"`);
  res.send(JSON.stringify(data, null, 2));
});

// ---------------------------------------------------------------- deactivate / delete
async function signOutEverywhere(userId) {
  await pool.query('UPDATE users SET token_version = token_version + 1 WHERE id = $1', [userId]);
  await revokeOtherSessions(pool, userId, null);
  await pool.query('DELETE FROM trusted_devices WHERE user_id = $1', [userId]);
  setTimeout(() => disconnectUser(userId), 300);
}

/** Team workspaces this person owns, or is the only admin of, while others remain: they must hand over first. */
async function soleAdminOf(userId) {
  const { rows } = await pool.query(
    `SELECT o.name FROM memberships m JOIN orgs o ON o.id = m.org_id
     WHERE m.user_id = $1 AND m.role = 'admin' AND o.kind = 'team' AND NOT m.via_system
       AND (o.owner_id = $1 OR NOT EXISTS (SELECT 1 FROM memberships x WHERE x.org_id = o.id AND x.role = 'admin' AND x.user_id <> $1 AND NOT x.via_system))
       AND EXISTS (SELECT 1 FROM memberships y WHERE y.org_id = o.id AND y.user_id <> $1 AND NOT y.via_system)`,
    [userId],
  );
  return rows.map((r) => r.name);
}

accountRouter.post('/account/deactivate', async (req, res) => {
  const { password } = z.object({ password: z.string() }).parse(req.body);
  const u = await confirmPassword(req, password);
  await pool.query('UPDATE users SET deactivated_at = now() WHERE id = $1', [u.id]);
  authEvent(req, 'account_deactivated', { userId: u.id, email: u.email });
  await signOutEverywhere(u.id);
  res.json({ ok: true, message: 'Your account is deactivated. Sign in any time to come back.' });
});

accountRouter.post('/account/delete', async (req, res) => {
  const { password, confirm } = z.object({ password: z.string(), confirm: z.string() }).parse(req.body);
  if (confirm.trim().toUpperCase() !== 'DELETE') throw new AppError(422, 'confirm', 'type DELETE to confirm');
  const u = await confirmPassword(req, password);
  if (envSuperEmails().includes(u.email.toLowerCase())) throw new AppError(409, 'super_admin', 'you are super admin through SUPER_ADMIN_EMAILS in server/.env; remove yourself there first');
  const sole = await soleAdminOf(u.id);
  if (sole.length) throw new AppError(409, 'sole_admin', `hand over ${sole.join(', ')} first: make someone else admin, or transfer ownership in Settings → Workspace`);
  await pool.query('UPDATE users SET delete_requested_at = now(), deactivated_at = now() WHERE id = $1', [u.id]);
  authEvent(req, 'account_delete_requested', { userId: u.id, email: u.email });
  sendDeletion(u.email, { name: u.name, days: DELETE_AFTER_DAYS }).catch(() => {});
  await signOutEverywhere(u.id);
  res.json({ ok: true, deleteAfterDays: DELETE_AFTER_DAYS, message: `Your account will be deleted in ${DELETE_AFTER_DAYS} days. Sign in before then to cancel.` });
});

/**
 * Delete for good (after the waiting period): personal workspace and personal data go; work done in team
 * workspaces stays with the team under "Former member".
 */
export async function purgeUser(userId) {
  await tx(async (c) => {
    const teams = (await c.query("SELECT m.org_id FROM memberships m JOIN orgs o ON o.id = m.org_id WHERE m.user_id = $1 AND o.kind = 'team'", [userId])).rows;
    for (const t of teams) await removeMember(c, t.org_id, userId);
    await c.query("DELETE FROM orgs WHERE kind = 'personal' AND owner_id = $1", [userId]);
    for (const table of ['sessions', 'backup_codes', 'trusted_devices', 'contact_points', 'push_subscriptions', 'assistant_messages', 'notifications', 'auth_events', 'otp_challenges', 'password_resets']) {
      await c.query(`DELETE FROM ${table} WHERE user_id = $1`, [userId]);
    }
    await c.query(
      `UPDATE users SET name = 'Former member', email = 'deleted-' || id || '@deleted.invalid', password_hash = $2, phone = NULL,
         avatar_key = NULL, avatar_mime = NULL, otp_enabled = false, is_super_admin = false, active_org_id = NULL,
         disabled_at = now(), deleted_at = now(), token_version = token_version + 1
       WHERE id = $1`,
      [userId, crypto.randomBytes(32).toString('hex')],
    );
  });
}

/** Run daily: delete accounts whose waiting period is over. */
export async function purgeDueAccounts() {
  const { rows } = await pool.query(
    'SELECT id FROM users WHERE delete_requested_at IS NOT NULL AND deleted_at IS NULL AND delete_requested_at < now() - make_interval(days => $1)',
    [DELETE_AFTER_DAYS],
  );
  for (const r of rows) await purgeUser(r.id);
  return rows.length;
}

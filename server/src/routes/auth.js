import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { pool, tx } from '../db/pool.js';
import { AppError } from '../engine/errors.js';
import crypto from 'node:crypto';
import { setting } from '../engine/settings.js';
import { isSuperAdmin } from '../engine/system.js';
import { disconnectUser } from '../realtime.js';
import { createSession, deviceLabel, revokeOtherSessions } from '../engine/sessions.js';
import { signToken, requireAuth } from '../middleware/auth.js';
import { assertNotLocked, authEvent, checkPassword, clearFailures, hit, limitByIp, recordFailure } from '../middleware/security.js';
import { sendNewSignIn } from '../notify/mail.js';
import { appUrl } from '../notify/dispatch.js';
import { begin as oauthBegin, collect as oauthCollect, identify, label as oauthLabel, oauthProviders, stash as oauthStash, takeState } from '../engine/oauth.js';
import { emailReady, resetLink, sendOtp, sendPasswordChanged, sendReset, sendWelcome } from '../notify/mail.js';
import {
  activeWorkspace,
  createPersonalWorkspace,
  listWorkspaces,
  membership,
  publicUser,
  setActive,
} from '../engine/workspaces.js';

export const authRouter = Router();

const registerSchema = z.object({
  name: z.string().min(1).max(100),
  email: z.string().email(),
  password: z.string().min(8).max(200),
  // Optional: also create a team workspace with this name (everyone gets a personal one).
  orgName: z.string().min(1).max(100).optional(),
  timezone: z.string().max(64).optional(),
  // Join an existing workspace through an invite link (Phase 3).
  inviteToken: z.string().min(10).max(100).optional(),
});

const validTz = (tz) => {
  if (!tz) return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return null;
  }
};

/** Read an invite for update and check it can still be used by this email. */
async function usableInvite(client, token, email) {
  const invite = (await client.query('SELECT * FROM invites WHERE token = $1 FOR UPDATE', [token])).rows[0];
  if (!invite || invite.accepted_at) throw new AppError(404, 'invite_invalid', 'this invite link is not valid any more');
  if (new Date(invite.expires_at) < new Date()) throw new AppError(410, 'invite_expired', 'this invite has expired; ask for a new one');
  if (invite.email.toLowerCase() !== email.toLowerCase()) {
    throw new AppError(422, 'invite_email', `this invite is for ${invite.email}`);
  }
  return invite;
}

async function acceptInvite(client, invite, userId) {
  await client.query(
    'INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT (org_id, user_id) DO NOTHING',
    [invite.org_id, userId, invite.role],
  );
  for (const d of invite.domino_ids ?? []) {
    await client.query('INSERT INTO guest_access (org_id, user_id, domino_id, granted_by) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [invite.org_id, userId, d, invite.invited_by]);
  }
  await client.query('UPDATE invites SET accepted_at = now() WHERE id = $1', [invite.id]);
  if (invite.team_id) {
    await client.query(
      "INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'member') ON CONFLICT DO NOTHING",
      [invite.team_id, userId],
    );
  }
}

/**
 * Token + user + workspace list. A new sign-in (req without a signed-in user) starts a session for this device;
 * { alert: true } emails the person when that device is new to them.
 */
async function session(client, user, req = null, { alert = false } = {}) {
  const ws = await activeWorkspace(client, user);
  let sid = req?.user?.sid ?? null;
  if (!sid && req) {
    const s = await createSession(client, user.id, req);
    sid = s.id;
    if (alert && s.newDevice) {
      sendNewSignIn(user.email, { name: user.name, device: s.device, ip: String(req.ip ?? '').replace(/^::ffff:/, ''), when: new Date().toUTCString().slice(0, 22) + ' UTC' }).catch(() => {});
    }
  }
  return { token: signToken(user, ws.id, sid), user: publicUser(user, ws), workspaces: await listWorkspaces(client, user.id) };
}

/** Coming back undoes "deactivate" and cancels a pending deletion. */
async function welcomeBack(user) {
  if (!user.deactivated_at && !user.delete_requested_at) return user;
  const r = await pool.query('UPDATE users SET deactivated_at = NULL, delete_requested_at = NULL WHERE id = $1 RETURNING *', [user.id]);
  return { ...r.rows[0], _welcomeBack: user.delete_requested_at ? 'deletion_cancelled' : 'reactivated' };
}

// ---- trusted devices ("don't ask for a code on this device for 30 days")
const TRUST_DAYS = 30;
async function trustedDevice(userId, token) {
  if (!token || typeof token !== 'string' || token.length > 200) return false;
  const r = await pool.query(
    'UPDATE trusted_devices SET last_used_at = now() WHERE user_id = $1 AND token_hash = $2 AND expires_at > now() RETURNING id',
    [userId, crypto.createHash('sha256').update(token).digest('hex')],
  );
  return r.rowCount > 0;
}
async function trustThisDevice(userId, req) {
  const token = crypto.randomBytes(32).toString('base64url');
  await pool.query(
    "INSERT INTO trusted_devices (user_id, token_hash, device, expires_at) VALUES ($1, $2, $3, now() + make_interval(days => $4))",
    [userId, crypto.createHash('sha256').update(token).digest('hex'), deviceLabel(String(req.headers['user-agent'] ?? '')), TRUST_DAYS],
  );
  return token;
}

// Who can create an account: REGISTRATION=open (anyone) or invite (only with an invite link; the very first account is always allowed).
const signupMode = () => setting('registration');
// Public: what the sign-in screen needs to know (no secrets).
authRouter.get('/config', (_req, res) =>
  res.json({
    signup: signupMode(),
    verifyEmail: Boolean(setting('verify_email') && emailReady()),
    maintenance: setting('maintenance') ? setting('maintenance_message') : null,
    oauth: oauthProviders(),
  }),
);
const needsVerify = () => Boolean(setting('verify_email') && emailReady());
const domainOf = (email) => String(email).split('@')[1]?.toLowerCase() ?? '';

authRouter.post('/register', limitByIp('register', 10, 60 * 60_000), async (req, res) => {
  const input = registerSchema.parse(req.body);
  checkPassword(input.password, input.email);
  if (signupMode() === 'invite' && !input.inviteToken) {
    const any = (await pool.query('SELECT 1 FROM users LIMIT 1')).rowCount;
    if (any) throw new AppError(403, 'signup_closed', 'new accounts need an invite; ask your admin to invite your email');
  }
  const allowed = setting('signup_domains');
  if (allowed.length && !input.inviteToken && !allowed.includes(domainOf(input.email))) {
    throw new AppError(403, 'domain_not_allowed', `sign-up is limited to ${allowed.map((d) => '@' + d).join(', ')} addresses; ask your admin for an invite`);
  }
  if (setting('maintenance')) throw new AppError(503, 'maintenance', setting('maintenance_message'));
  const verify = needsVerify();
  const hash = await bcrypt.hash(input.password, 10);
  const out = await tx(async (client) => {
    const exists = await client.query('SELECT 1 FROM users WHERE lower(email) = lower($1)', [input.email]);
    if (exists.rowCount) throw new AppError(409, 'email_taken', 'an account with this email exists');
    const invite = input.inviteToken ? await usableInvite(client, input.inviteToken, input.email) : null;
    const tz = validTz(input.timezone);
    const user = (
      await client.query(
        `INSERT INTO users (name, email, password_hash, timezone, email_verified_at)
         VALUES ($1, $2, $3, coalesce($4, $5), CASE WHEN $6 THEN NULL ELSE now() END) RETURNING *`,
        [input.name, input.email, hash, tz, setting('default_timezone'), verify],
      )
    ).rows[0];
    const personal = await createPersonalWorkspace(client, user.id);
    let active = personal.id;
    if (invite) {
      await acceptInvite(client, invite, user.id);
      active = invite.org_id;
    } else if (input.orgName) {
      const org = await client.query("INSERT INTO orgs (name, kind, owner_id) VALUES ($1, 'team', $2) RETURNING id", [input.orgName, user.id]);
      await client.query("INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'admin')", [org.rows[0].id, user.id]);
      active = org.rows[0].id;
    }
    await setActive(client, user.id, active);
    return { ...user, active_org_id: active };
  });
  authEvent(req, 'account_created', { userId: out.id, email: out.email });
  if (verify) {
    // The account exists but can't be used until the emailed code is entered (POST /auth/verify).
    const ch = await startOtp(pool, out, 'verify');
    return res.status(201).json({ verifyRequired: true, ...ch });
  }
  sendWelcome(input.email, { name: input.name }).catch(() => {}); // best effort, after the account exists
  res.status(201).json(await session(pool, out, req));
});

// Finish sign-up (or a later sign-in of an unverified account): the 6-digit code from the email.
authRouter.post('/verify', limitByIp('verify', 30, 15 * 60_000), async (req, res) => {
  const { challenge, code } = codeSchema.parse(req.body);
  const user = await checkOtp(pool, challenge, code, 'verify');
  const fresh = (await pool.query('UPDATE users SET email_verified_at = coalesce(email_verified_at, now()) WHERE id = $1 RETURNING *', [user.id])).rows[0];
  authEvent(req, 'email_verified', { userId: user.id, email: user.email });
  sendWelcome(user.email, { name: user.name }).catch(() => {});
  res.json(await session(pool, fresh, req));
});

// ---- forgot / reset password (the answer never says whether the email has an account)
const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');

authRouter.post('/forgot', limitByIp('forgot', 5, 15 * 60_000), async (req, res) => {
  const { email } = z.object({ email: z.string().email() }).parse(req.body);
  const user = (await pool.query('SELECT id, name, email FROM users WHERE lower(email) = lower($1) AND deleted_at IS NULL', [email])).rows[0];
  let emailed = false;
  if (user) {
    const recent = await pool.query("SELECT count(*)::int AS n FROM password_resets WHERE user_id = $1 AND created_at > now() - interval '15 minutes'", [user.id]);
    if (recent.rows[0].n < 3) {
      const token = crypto.randomBytes(32).toString('base64url');
      await pool.query('INSERT INTO password_resets (user_id, token_hash) VALUES ($1, $2)', [user.id, hashToken(token)]);
      emailed = (await sendReset(user.email, { name: user.name, link: resetLink(token) })).emailed;
      if (!emailed) console.log(`password reset link for ${user.email} (email is not set up): ${resetLink(token)}`);
    }
  }
  res.json({ ok: true, message: 'If that email has an account, a reset link is on its way. Check your inbox (and spam).' });
});

authRouter.post('/reset', limitByIp('reset', 10, 15 * 60_000), async (req, res) => {
  const { token, password } = z.object({ token: z.string().min(20).max(200), password: z.string().min(8).max(200) }).parse(req.body);
  const out = await tx(async (c) => {
    const r = (await c.query('SELECT * FROM password_resets WHERE token_hash = $1 FOR UPDATE', [hashToken(token)])).rows[0];
    if (!r || r.used_at) throw new AppError(404, 'reset_invalid', 'this reset link is not valid any more; ask for a new one');
    if (new Date(r.expires_at) < new Date()) throw new AppError(410, 'reset_expired', 'this reset link has expired; ask for a new one');
    const email = (await c.query('SELECT email FROM users WHERE id = $1', [r.user_id])).rows[0]?.email;
    checkPassword(password, email);
    const hash = await bcrypt.hash(password, 10);
    // A reset ends every other session (token_version + 1) and clears a lockout.
    const user = (
      await c.query('UPDATE users SET password_hash = $2, password_changed_at = now(), token_version = token_version + 1 WHERE id = $1 RETURNING *', [r.user_id, hash])
    ).rows[0];
    await c.query('UPDATE password_resets SET used_at = now() WHERE user_id = $1 AND used_at IS NULL', [r.user_id]);
    if (user.disabled_at) return { out: { ok: true, disabled: true, message: 'Password changed, but this account is disabled; contact your administrator.' }, user };
    await c.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [user.id]);
    await c.query('DELETE FROM trusted_devices WHERE user_id = $1', [user.id]);
    return { out: await session(c, user, req), user };
  });
  clearFailures(out.user.email);
  disconnectUser(out.user.id);
  authEvent(req, 'password_reset', { userId: out.user.id, email: out.user.email });
  res.json(out.out);
});

// ---- one-time codes by email (two-step sign-in)
const OTP_TTL_MIN = 10;
const OTP_MAX_ATTEMPTS = 5;
const OTP_MAX_SENDS = 5;
const otpHash = (id, code) => crypto.createHash('sha256').update(`${id}:${code}`).digest('hex');
const newCode = () => String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
const maskEmail = (e) => e.replace(/^(.)(.*)(@.*)$/, (_m, a, b, c) => `${a}${'•'.repeat(Math.min(Math.max(b.length, 1), 6))}${c}`);
/** Must this person enter a sign-in code? Their own choice, or the system rule (everyone / admins). */
export async function otpRequired(user) {
  if (user.otp_enabled) return true;
  return otpForcedFor(user);
}
async function otpForcedFor(user) {
  const level = setting('require_otp');
  if (level === 'everyone') return true;
  if (level !== 'admins') return false;
  if (isSuperAdmin(user)) return true;
  const r = await pool.query("SELECT 1 FROM memberships m JOIN orgs o ON o.id = m.org_id WHERE m.user_id = $1 AND m.role = 'admin' AND o.kind = 'team' AND NOT m.via_system LIMIT 1", [user.id]);
  return r.rowCount > 0;
}

async function startOtp(db, user, purpose) {
  const id = crypto.randomUUID();
  const code = newCode();
  // A new code cancels any earlier unused ones for the same purpose.
  await db.query('UPDATE otp_challenges SET used_at = now() WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL', [user.id, purpose]);
  await db.query('INSERT INTO otp_challenges (id, user_id, purpose, code_hash) VALUES ($1, $2, $3, $4)', [id, user.id, purpose, otpHash(id, code)]);
  const sent = await sendOtp(user.email, { name: user.name, code, purpose });
  if (!sent.emailed) throw new AppError(503, 'email_unavailable', 'sign-in codes need email, and email is not working on the server right now');
  return { challenge: id, email: maskEmail(user.email), expiresInMin: OTP_TTL_MIN };
}

/** Check a code; returns the user. Wrong codes count (outside any transaction); 5 wrong and the challenge is spent. */
async function checkOtp(db, challenge, code, purpose) {
  const used = await db.query(
    `UPDATE otp_challenges SET used_at = now()
     WHERE id = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > now() AND attempts < $4 AND code_hash = $3 RETURNING user_id`,
    [challenge, purpose, otpHash(challenge, code), OTP_MAX_ATTEMPTS],
  );
  if (used.rowCount) return (await db.query('SELECT * FROM users WHERE id = $1', [used.rows[0].user_id])).rows[0];
  const ch = (await db.query('SELECT * FROM otp_challenges WHERE id = $1 AND purpose = $2', [challenge, purpose])).rows[0];
  if (!ch || ch.used_at) throw new AppError(404, 'otp_invalid', 'this code is no longer valid; sign in again');
  if (new Date(ch.expires_at) < new Date()) throw new AppError(410, 'otp_expired', 'the code expired; send a new one');
  if (ch.attempts >= OTP_MAX_ATTEMPTS) throw new AppError(429, 'otp_locked', 'too many wrong codes; sign in again');
  const n = (await db.query('UPDATE otp_challenges SET attempts = attempts + 1 WHERE id = $1 RETURNING attempts', [ch.id])).rows[0].attempts;
  const left = OTP_MAX_ATTEMPTS - n;
  throw new AppError(422, 'otp_wrong', left > 0 ? `wrong code; ${left} ${left === 1 ? 'try' : 'tries'} left` : 'too many wrong codes; sign in again');
}

const codeSchema = z.object({ challenge: z.string().uuid(), code: z.string().trim().regex(/^\d{6}$/, 'the code is 6 digits') });

// Same work whether or not the email exists, so timing doesn't reveal accounts.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

authRouter.post('/login', limitByIp('login', 30, 15 * 60_000), async (req, res) => {
  const { email, password, deviceToken } = z
    .object({ email: z.string().email().max(200), password: z.string().max(200), deviceToken: z.string().max(200).nullish() })
    .parse(req.body);
  assertNotLocked(email);
  const { rows } = await pool.query('SELECT * FROM users WHERE lower(email) = lower($1) AND deleted_at IS NULL', [email]);
  let user = rows[0];
  const ok = await bcrypt.compare(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !ok) {
    const locked = recordFailure(email);
    authEvent(req, locked ? 'login_locked' : 'login_failed', { userId: user?.id ?? null, email });
    throw new AppError(401, 'bad_credentials', locked ? `wrong email or password; too many tries, so this account is locked for ${setting('lockout_minutes')} minutes` : 'wrong email or password');
  }
  clearFailures(email);
  if (user.disabled_at) {
    authEvent(req, 'login_disabled', { userId: user.id, email: user.email });
    throw new AppError(403, 'account_disabled', 'this account is disabled; contact your administrator');
  }
  if (setting('maintenance') && !isSuperAdmin(user)) throw new AppError(503, 'maintenance', setting('maintenance_message'));
  if (!user.email_verified_at && needsVerify()) {
    const ch = await startOtp(pool, user, 'verify');
    authEvent(req, 'otp_sent', { userId: user.id, email: user.email });
    return res.json({ verifyRequired: true, ...ch });
  }
  if ((await otpRequired(user)) && !(await trustedDevice(user.id, deviceToken))) {
    if (emailReady()) {
      const ch = await startOtp(pool, user, 'login');
      authEvent(req, 'otp_sent', { userId: user.id, email: user.email });
      return res.json({ otpRequired: true, ...ch });
    }
    console.warn(`[auth] sign-in code skipped for ${user.email}: email is not set up on the server`);
  }
  user = await welcomeBack(user);
  authEvent(req, 'login_ok', { userId: user.id, email: user.email });
  res.json({ ...(await session(pool, user, req, { alert: true })), welcomeBack: user._welcomeBack ?? null });
});

authRouter.post('/login/otp', limitByIp('otp', 30, 15 * 60_000), async (req, res) => {
  const { challenge, code, trust } = codeSchema.extend({ trust: z.boolean().optional() }).parse(req.body);
  let user;
  try {
    user = await checkOtp(pool, challenge, code, 'login');
  } catch (err) {
    if (err.code === 'otp_wrong') authEvent(req, 'otp_failed', { email: null });
    throw err;
  }
  user = await welcomeBack(user);
  authEvent(req, 'login_ok', { userId: user.id, email: user.email });
  const deviceToken = trust ? await trustThisDevice(user.id, req) : null;
  res.json({ ...(await session(pool, user, req, { alert: true })), deviceToken, welcomeBack: user._welcomeBack ?? null });
});

// Sign in with a one-time backup code instead of the emailed code (for the same pending sign-in).
authRouter.post('/login/backup', limitByIp('otp', 30, 15 * 60_000), async (req, res) => {
  const { challenge, code } = z.object({ challenge: z.string().uuid(), code: z.string().trim().min(6).max(20) }).parse(req.body);
  const ch = (await pool.query("SELECT * FROM otp_challenges WHERE id = $1 AND purpose = 'login' AND used_at IS NULL AND expires_at > now()", [challenge])).rows[0];
  if (!ch) throw new AppError(404, 'otp_invalid', 'this sign-in has expired; sign in again');
  hit(`backup:${ch.user_id}`, 10, 15 * 60_000);
  const clean = code.toLowerCase().replace(/[^a-z0-9]/g, '');
  const used = await pool.query(
    'UPDATE backup_codes SET used_at = now() WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL RETURNING id',
    [ch.user_id, crypto.createHash('sha256').update(clean).digest('hex')],
  );
  if (!used.rowCount) {
    authEvent(req, 'otp_failed', { userId: ch.user_id });
    throw new AppError(422, 'backup_wrong', 'that backup code is not right or was already used');
  }
  await pool.query('UPDATE otp_challenges SET used_at = now() WHERE id = $1', [ch.id]);
  let user = (await pool.query('SELECT * FROM users WHERE id = $1', [ch.user_id])).rows[0];
  user = await welcomeBack(user);
  const left = (await pool.query('SELECT count(*)::int AS n FROM backup_codes WHERE user_id = $1 AND used_at IS NULL', [user.id])).rows[0].n;
  authEvent(req, 'backup_code_used', { userId: user.id, email: user.email });
  res.json({ ...(await session(pool, user, req, { alert: true })), backupCodesLeft: left });
});

// A new code for the same sign-in (at most 5, 30 seconds apart).
authRouter.post('/login/otp/resend', limitByIp('otp-resend', 10, 15 * 60_000), async (req, res) => {
  const { challenge } = z.object({ challenge: z.string().uuid() }).parse(req.body);
  const ch = (await pool.query("SELECT o.*, u.name, u.email FROM otp_challenges o JOIN users u ON u.id = o.user_id WHERE o.id = $1 AND o.purpose IN ('login', 'verify') AND o.used_at IS NULL", [challenge])).rows[0];
  if (!ch) throw new AppError(404, 'otp_invalid', 'sign in again');
  if (ch.sends >= OTP_MAX_SENDS) throw new AppError(429, 'otp_too_many', 'too many codes sent; wait a few minutes and sign in again');
  if (Date.now() - new Date(ch.sent_at).getTime() < 30_000) throw new AppError(429, 'otp_wait', 'wait 30 seconds before asking for another code');
  const code = newCode();
  await pool.query(
    "UPDATE otp_challenges SET code_hash = $2, attempts = 0, sends = sends + 1, sent_at = now(), expires_at = now() + interval '10 minutes' WHERE id = $1",
    [ch.id, otpHash(ch.id, code)],
  );
  const sent = await sendOtp(ch.email, { name: ch.name, code, purpose: ch.purpose });
  if (!sent.emailed) throw new AppError(503, 'email_unavailable', 'the code could not be emailed; try again shortly');
  res.json({ ok: true, email: maskEmail(ch.email) });
});

// ---- change password (signed in)
authRouter.post('/password', requireAuth, async (req, res) => {
  const { current, password } = z.object({ current: z.string().min(1), password: z.string().min(8).max(200) }).parse(req.body);
  hit(`pw-check:${req.user.id}`, 10, 15 * 60_000);
  const user = (await pool.query('SELECT * FROM users WHERE id = $1', [req.user.id])).rows[0];
  if (!user || !(await bcrypt.compare(current, user.password_hash))) throw new AppError(422, 'bad_password', 'your current password is not right');
  if (await bcrypt.compare(password, user.password_hash)) throw new AppError(422, 'same_password', 'choose a password different from the current one');
  checkPassword(password, user.email);
  const hash = await bcrypt.hash(password, 10);
  // Other devices are signed out; this one gets a fresh token.
  const fresh = (
    await pool.query('UPDATE users SET password_hash = $2, password_changed_at = now(), token_version = token_version + 1 WHERE id = $1 RETURNING *', [user.id, hash])
  ).rows[0];
  await pool.query('UPDATE password_resets SET used_at = now() WHERE user_id = $1 AND used_at IS NULL', [user.id]);
  sendPasswordChanged(user.email, { name: user.name, when: new Date().toUTCString().slice(0, 22) + ' UTC' }).catch(() => {});
  authEvent(req, 'password_changed', { userId: user.id, email: user.email });
  await revokeOtherSessions(pool, user.id, req.user.sid);
  await pool.query('DELETE FROM trusted_devices WHERE user_id = $1', [user.id]);
  setTimeout(() => disconnectUser(user.id), 500); // after this reply; this device reconnects with the new token
  const ws = await membership(pool, user.id, req.user.orgId);
  res.json({ ok: true, token: signToken(fresh, ws?.id ?? fresh.active_org_id, req.user.sid) });
});

// ---- sign out of every other device (this one keeps working with a new token)
authRouter.post('/logout-all', requireAuth, async (req, res) => {
  const fresh = (await pool.query('UPDATE users SET token_version = token_version + 1 WHERE id = $1 RETURNING *', [req.user.id])).rows[0];
  authEvent(req, 'signed_out_everywhere', { userId: fresh.id, email: fresh.email });
  await revokeOtherSessions(pool, fresh.id, req.user.sid);
  setTimeout(() => disconnectUser(fresh.id), 500);
  res.json({ ok: true, token: signToken(fresh, req.user.orgId, req.user.sid) });
});

// ---- my recent sign-in activity
authRouter.get('/security/events', requireAuth, async (req, res) => {
  const { rows } = await pool.query(
    'SELECT kind, ip, user_agent, created_at FROM auth_events WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20',
    [req.user.id],
  );
  res.json({ events: rows });
});

// ---- turn sign-in codes on (after proving the email works) and off (with the password)
authRouter.post('/otp/setup', requireAuth, async (req, res) => {
  hit(`otp-setup:${req.user.id}`, 5, 15 * 60_000);
  if (!emailReady()) throw new AppError(503, 'email_unavailable', 'sign-in codes need email; ask your admin to set up email on the server');
  const user = (await pool.query('SELECT * FROM users WHERE id = $1', [req.user.id])).rows[0];
  res.json(await startOtp(pool, user, 'enable'));
});

authRouter.post('/otp/enable', requireAuth, async (req, res) => {
  const { challenge, code } = codeSchema.parse(req.body);
  const u = await checkOtp(pool, challenge, code, 'enable');
  if (u.id !== req.user.id) throw new AppError(404, 'otp_invalid', 'this code is no longer valid');
  await pool.query('UPDATE users SET otp_enabled = true WHERE id = $1', [u.id]);
  authEvent(req, 'otp_on', { userId: u.id, email: u.email });
  res.json({ ok: true, otpEnabled: true });
});

authRouter.post('/otp/disable', requireAuth, async (req, res) => {
  const { password } = z.object({ password: z.string().min(1) }).parse(req.body);
  hit(`pw-check:${req.user.id}`, 10, 15 * 60_000);
  const user = (await pool.query('SELECT * FROM users WHERE id = $1', [req.user.id])).rows[0];
  if (!(await bcrypt.compare(password, user.password_hash))) throw new AppError(422, 'bad_password', 'your password is not right');
  if (await otpForcedFor(user)) throw new AppError(409, 'otp_required', 'sign-in codes are required for your account by the system policy');
  await pool.query('UPDATE users SET otp_enabled = false WHERE id = $1', [user.id]);
  authEvent(req, 'otp_off', { userId: user.id, email: user.email });
  res.json({ ok: true, otpEnabled: false });
});

authRouter.get('/me', requireAuth, async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [req.user.id]);
  if (!rows[0]) throw new AppError(401, 'unauthorized', 'user no longer exists');
  const ws = await membership(pool, req.user.id, req.user.orgId);
  res.json({ user: publicUser(rows[0], ws), workspaces: await listWorkspaces(pool, req.user.id) });
});

// Profile basics that are the same in every workspace.
authRouter.patch('/me', requireAuth, async (req, res) => {
  const input = z
    .object({ name: z.string().trim().min(1).max(100).optional(), timezone: z.string().max(64).optional() })
    .parse(req.body);
  if (input.timezone !== undefined && !validTz(input.timezone)) {
    throw new AppError(422, 'bad_timezone', 'unknown time zone');
  }
  const { rows } = await pool.query(
    'UPDATE users SET name = coalesce($2, name), timezone = coalesce($3, timezone) WHERE id = $1 RETURNING *',
    [req.user.id, input.name ?? null, input.timezone ?? null],
  );
  const ws = await membership(pool, req.user.id, req.user.orgId);
  res.json({ user: publicUser(rows[0], ws) });
});

// Someone who already has an account joins a workspace from an invite link.
authRouter.post('/invites/:token/accept', requireAuth, async (req, res) => {
  const out = await tx(async (client) => {
    const user = (await client.query('SELECT * FROM users WHERE id = $1', [req.user.id])).rows[0];
    const invite = await usableInvite(client, String(req.params.token).slice(0, 100), user.email);
    await acceptInvite(client, invite, user.id);
    await setActive(client, user.id, invite.org_id);
    return session(client, { ...user, active_org_id: invite.org_id }, req);
  });
  res.json(out);
});

// Public: what an invite link is for (shown on the sign-up screen).
authRouter.get('/invites/:token', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT i.email, i.role, i.expires_at, i.accepted_at, o.name AS org_name, t.name AS team_name, u.name AS invited_by
     FROM invites i JOIN orgs o ON o.id = i.org_id LEFT JOIN teams t ON t.id = i.team_id LEFT JOIN users u ON u.id = i.invited_by
     WHERE i.token = $1`,
    [String(req.params.token).slice(0, 100)],
  );
  const i = rows[0];
  if (!i || i.accepted_at) throw new AppError(404, 'invite_invalid', 'this invite link is not valid any more');
  if (new Date(i.expires_at) < new Date()) throw new AppError(410, 'invite_expired', 'this invite has expired; ask for a new one');
  res.json({ email: i.email, role: i.role, orgName: i.org_name, teamName: i.team_name, invitedBy: i.invited_by });
});

// ---------------------------------------------------------------- sign in with Google / Microsoft
// The page (or desktop app) asks for the provider URL, the person signs in there, the provider comes back to /callback,
// and the page collects the result with a one-time code (the desktop app polls with its own id). Tokens never go in a URL.
authRouter.post('/oauth/:provider/begin', limitByIp('oauth', 30, 15 * 60_000), async (req, res) => {
  const input = z
    .object({ invite: z.string().min(10).max(100).nullish(), desktop: z.boolean().optional(), deviceToken: z.string().max(200).nullish(), timezone: z.string().max(64).nullish() })
    .parse(req.body ?? {});
  res.json(oauthBegin(req.params.provider, { invite: input.invite ?? null, desktop: Boolean(input.desktop), deviceToken: input.deviceToken ?? null, timezone: validTz(input.timezone) }));
});

// Connect Google / Microsoft to the signed-in account (Settings → Password & security).
authRouter.post('/oauth/:provider/link', requireAuth, async (req, res) => {
  const { desktop } = z.object({ desktop: z.boolean().optional() }).parse(req.body ?? {});
  res.json(oauthBegin(req.params.provider, { linkUserId: req.user.id, desktop: Boolean(desktop) }));
});

authRouter.post('/oauth/finish', limitByIp('oauth-finish', 120, 15 * 60_000), async (req, res) => {
  const { code } = z.object({ code: z.string().min(20).max(100) }).parse(req.body);
  const r = oauthCollect(code);
  if (!r) return res.json({ pending: true });
  if (r.error) throw new AppError(r.status ?? 400, r.code ?? 'oauth_failed', r.error);
  res.json(r);
});

authRouter.get('/oauth/:provider/callback', async (req, res) => {
  let st = null;
  let result;
  try {
    st = takeState(req.query.state);
    if (st.provider !== req.params.provider) throw new AppError(400, 'oauth_state', 'this sign-in link is for another provider');
    if (req.query.error) {
      throw new AppError(400, 'oauth_cancelled', req.query.error === 'access_denied' ? 'sign-in was cancelled' : `${oauthLabel(st.provider)}: ${req.query.error_description || req.query.error}`);
    }
    const who = await identify(st.provider, req.query.code, st);
    result = await oauthSignIn(who, st, req);
  } catch (err) {
    result = { error: err.message, code: err.code, status: err.status };
  }
  if (st?.poll) {
    oauthStash(result, st.poll);
    const ok = !result.error;
    res.set('content-type', 'text/html; charset=utf-8').send(
      `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>DominoFlow</title>` +
        `<body style="font-family:system-ui;background:#16130f;color:#eee;display:grid;place-items:center;height:90vh;text-align:center">` +
        `<div><h2>${ok ? (result.linked ? 'Account connected' : 'You are signed in') : 'Sign-in did not work'}</h2>` +
        `<p>${ok ? 'Go back to the DominoFlow app. You can close this tab.' : escapeHtml(result.error)}</p></div>`,
    );
    return;
  }
  const code = oauthStash(result);
  res.redirect(302, `${appUrl()}/#oauth=${code}`);
});

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

async function oauthSignIn(who, st, req) {
  const name = oauthLabel(who.provider);
  // Connecting to an account that is already signed in.
  if (st.linkUserId) {
    const other = (await pool.query('SELECT user_id FROM user_identities WHERE provider = $1 AND subject = $2', [who.provider, who.subject])).rows[0];
    if (other && other.user_id !== st.linkUserId) throw new AppError(409, 'oauth_taken', `this ${name} account is already connected to another DominoFlow account`);
    await tx(async (c) => {
      await c.query('DELETE FROM user_identities WHERE user_id = $1 AND provider = $2', [st.linkUserId, who.provider]);
      await c.query('INSERT INTO user_identities (provider, subject, user_id, email) VALUES ($1, $2, $3, $4)', [who.provider, who.subject, st.linkUserId, who.email]);
    });
    authEvent(req, 'oauth_linked', { userId: st.linkUserId, email: who.email });
    return { linked: name, email: who.email };
  }
  let user = (
    await pool.query('SELECT u.* FROM user_identities i JOIN users u ON u.id = i.user_id WHERE i.provider = $1 AND i.subject = $2 AND u.deleted_at IS NULL', [who.provider, who.subject])
  ).rows[0];
  let created = false;
  if (!user) {
    if (!who.email || !who.emailVerified) {
      throw new AppError(403, 'oauth_unverified', `${name} did not confirm this account's email. Sign in with your email and password, then connect ${name} in Settings → Password & security.`);
    }
    user = (await pool.query('SELECT * FROM users WHERE lower(email) = lower($1) AND deleted_at IS NULL', [who.email])).rows[0];
    if (!user) {
      user = await oauthCreateUser(who, st);
      created = true;
    }
    await pool.query('INSERT INTO user_identities (provider, subject, user_id, email) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [who.provider, who.subject, user.id, who.email]);
  }
  await pool.query('UPDATE user_identities SET last_used_at = now() WHERE provider = $1 AND subject = $2', [who.provider, who.subject]);
  if (user.disabled_at) {
    authEvent(req, 'login_disabled', { userId: user.id, email: user.email });
    throw new AppError(403, 'account_disabled', 'this account is disabled; contact your administrator');
  }
  if (setting('maintenance') && !isSuperAdmin(user)) throw new AppError(503, 'maintenance', setting('maintenance_message'));
  // The provider confirmed this email, so the account's email counts as confirmed too.
  if (!user.email_verified_at && who.emailVerified && who.email?.toLowerCase() === user.email.toLowerCase()) {
    user = (await pool.query('UPDATE users SET email_verified_at = now() WHERE id = $1 RETURNING *', [user.id])).rows[0];
  }
  if (!created && (await otpRequired(user)) && !(await trustedDevice(user.id, st.deviceToken))) {
    if (emailReady()) {
      const ch = await startOtp(pool, user, 'login');
      authEvent(req, 'otp_sent', { userId: user.id, email: user.email });
      return { otpRequired: true, ...ch };
    }
  }
  user = await welcomeBack(user);
  authEvent(req, created ? 'account_created' : 'login_ok', { userId: user.id, email: user.email });
  if (created) sendWelcome(user.email, { name: user.name }).catch(() => {});
  return { ...(await session(pool, user, req, { alert: !created })), welcomeBack: user._welcomeBack ?? null, via: name, created };
}

async function oauthCreateUser(who, st) {
  if (setting('maintenance')) throw new AppError(503, 'maintenance', setting('maintenance_message'));
  if (signupMode() === 'invite' && !st.invite) {
    const any = (await pool.query('SELECT 1 FROM users LIMIT 1')).rowCount;
    if (any) throw new AppError(403, 'signup_closed', `there is no DominoFlow account for ${who.email}, and new accounts need an invite; ask your admin to invite this email`);
  }
  const allowed = setting('signup_domains');
  if (allowed.length && !st.invite && !allowed.includes(domainOf(who.email))) {
    throw new AppError(403, 'domain_not_allowed', `sign-up is limited to ${allowed.map((d) => '@' + d).join(', ')} addresses; ask your admin for an invite`);
  }
  const hash = await bcrypt.hash(crypto.randomBytes(32).toString('base64url'), 10); // no password yet: "Forgot password" sets one
  return tx(async (client) => {
    const invite = st.invite ? await usableInvite(client, st.invite, who.email) : null;
    const user = (
      await client.query('INSERT INTO users (name, email, password_hash, timezone, email_verified_at) VALUES ($1, $2, $3, $4, now()) RETURNING *', [
        (who.name || who.email.split('@')[0]).slice(0, 100),
        who.email,
        hash,
        st.timezone || setting('default_timezone'),
      ])
    ).rows[0];
    const personal = await createPersonalWorkspace(client, user.id);
    let active = personal.id;
    if (invite) {
      await acceptInvite(client, invite, user.id);
      active = invite.org_id;
    }
    await setActive(client, user.id, active);
    return { ...user, active_org_id: active };
  });
}

// Connected sign-in accounts (Settings → Password & security).
authRouter.get('/identities', requireAuth, async (req, res) => {
  const { rows } = await pool.query('SELECT provider, email, created_at, last_used_at FROM user_identities WHERE user_id = $1 ORDER BY provider', [req.user.id]);
  res.json({ identities: rows, available: oauthProviders() });
});
authRouter.delete('/identities/:provider', requireAuth, async (req, res) => {
  await pool.query('DELETE FROM user_identities WHERE user_id = $1 AND provider = $2', [req.user.id, String(req.params.provider)]);
  authEvent(req, 'oauth_unlinked', { userId: req.user.id, email: req.user.email });
  res.status(204).end();
});

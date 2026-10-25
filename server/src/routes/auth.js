import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { pool, tx } from '../db/pool.js';
import { AppError } from '../engine/errors.js';
import crypto from 'node:crypto';
import { signToken, requireAuth } from '../middleware/auth.js';
import { resetLink, sendReset, sendWelcome } from '../notify/mail.js';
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
  await client.query('UPDATE invites SET accepted_at = now() WHERE id = $1', [invite.id]);
  if (invite.team_id) {
    await client.query(
      "INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'member') ON CONFLICT DO NOTHING",
      [invite.team_id, userId],
    );
  }
}

/** Token + user + workspace list for a signed-in session. */
async function session(client, user) {
  const ws = await activeWorkspace(client, user);
  return { token: signToken(user, ws.id), user: publicUser(user, ws), workspaces: await listWorkspaces(client, user.id) };
}

authRouter.post('/register', async (req, res) => {
  const input = registerSchema.parse(req.body);
  const hash = await bcrypt.hash(input.password, 10);
  const out = await tx(async (client) => {
    const exists = await client.query('SELECT 1 FROM users WHERE email = $1', [input.email]);
    if (exists.rowCount) throw new AppError(409, 'email_taken', 'an account with this email exists');
    const invite = input.inviteToken ? await usableInvite(client, input.inviteToken, input.email) : null;
    const tz = validTz(input.timezone);
    const user = (
      await client.query(
        `INSERT INTO users (name, email, password_hash, timezone)
         VALUES ($1, $2, $3, coalesce($4, 'Africa/Dar_es_Salaam')) RETURNING *`,
        [input.name, input.email, hash, tz],
      )
    ).rows[0];
    const personal = await createPersonalWorkspace(client, user.id);
    let active = personal.id;
    if (invite) {
      await acceptInvite(client, invite, user.id);
      active = invite.org_id;
    } else if (input.orgName) {
      const org = await client.query("INSERT INTO orgs (name, kind) VALUES ($1, 'team') RETURNING id", [input.orgName]);
      await client.query("INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'admin')", [org.rows[0].id, user.id]);
      active = org.rows[0].id;
    }
    await setActive(client, user.id, active);
    return session(client, { ...user, active_org_id: active });
  });
  sendWelcome(input.email, { name: input.name }).catch(() => {}); // best effort, after the account exists
  res.status(201).json(out);
});

// ---- forgot / reset password (the answer never says whether the email has an account)
const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');

authRouter.post('/forgot', async (req, res) => {
  const { email } = z.object({ email: z.string().email() }).parse(req.body);
  const user = (await pool.query('SELECT id, name, email FROM users WHERE lower(email) = lower($1)', [email])).rows[0];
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

authRouter.post('/reset', async (req, res) => {
  const { token, password } = z.object({ token: z.string().min(20).max(200), password: z.string().min(8).max(200) }).parse(req.body);
  const out = await tx(async (c) => {
    const r = (await c.query('SELECT * FROM password_resets WHERE token_hash = $1 FOR UPDATE', [hashToken(token)])).rows[0];
    if (!r || r.used_at) throw new AppError(404, 'reset_invalid', 'this reset link is not valid any more; ask for a new one');
    if (new Date(r.expires_at) < new Date()) throw new AppError(410, 'reset_expired', 'this reset link has expired; ask for a new one');
    const hash = await bcrypt.hash(password, 10);
    const user = (await c.query('UPDATE users SET password_hash = $2 WHERE id = $1 RETURNING *', [r.user_id, hash])).rows[0];
    await c.query('UPDATE password_resets SET used_at = now() WHERE user_id = $1 AND used_at IS NULL', [r.user_id]);
    return session(c, user);
  });
  res.json(out);
});

authRouter.post('/login', async (req, res) => {
  const { email, password } = z.object({ email: z.string().email(), password: z.string() }).parse(req.body);
  const { rows } = await pool.query('SELECT * FROM users WHERE lower(email) = lower($1)', [email]);
  const user = rows[0];
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    throw new AppError(401, 'bad_credentials', 'wrong email or password');
  }
  res.json(await session(pool, user));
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
    return session(client, { ...user, active_org_id: invite.org_id });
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

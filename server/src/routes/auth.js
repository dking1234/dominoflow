import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { pool, tx } from '../db/pool.js';
import { AppError } from '../engine/errors.js';
import { signToken, requireAuth } from '../middleware/auth.js';

export const authRouter = Router();

const registerSchema = z.object({
  name: z.string().min(1).max(100),
  email: z.string().email(),
  password: z.string().min(8).max(200),
  orgName: z.string().min(1).max(100).optional(),
  // Join an existing workspace through an invite link (Phase 3).
  inviteToken: z.string().min(10).max(100).optional(),
});

const publicUser = (u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, orgId: u.org_id });

authRouter.post('/register', async (req, res) => {
  const input = registerSchema.parse(req.body);
  const hash = await bcrypt.hash(input.password, 10);
  const user = await tx(async (client) => {
    const exists = await client.query('SELECT 1 FROM users WHERE email = $1', [input.email]);
    if (exists.rowCount) throw new AppError(409, 'email_taken', 'an account with this email exists');
    let orgId;
    let role = 'member';
    let invite = null;
    if (input.inviteToken) {
      invite = (
        await client.query('SELECT * FROM invites WHERE token = $1 FOR UPDATE', [input.inviteToken])
      ).rows[0];
      if (!invite || invite.accepted_at) throw new AppError(404, 'invite_invalid', 'this invite link is not valid any more');
      if (new Date(invite.expires_at) < new Date()) throw new AppError(410, 'invite_expired', 'this invite has expired; ask for a new one');
      if (invite.email.toLowerCase() !== input.email.toLowerCase()) {
        throw new AppError(422, 'invite_email', `this invite is for ${invite.email}`);
      }
      orgId = invite.org_id;
      role = invite.role;
    } else {
      const org = await client.query('INSERT INTO orgs (name) VALUES ($1) RETURNING id', [
        input.orgName || `${input.name}'s space`,
      ]);
      orgId = org.rows[0].id;
      role = 'admin';
    }
    const { rows } = await client.query(
      'INSERT INTO users (org_id, name, email, password_hash, role) VALUES ($1, $2, $3, $4, $5) RETURNING *',
      [orgId, input.name, input.email, hash, role],
    );
    if (invite) {
      await client.query('UPDATE invites SET accepted_at = now() WHERE id = $1', [invite.id]);
      if (invite.team_id) {
        await client.query(
          "INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'member') ON CONFLICT DO NOTHING",
          [invite.team_id, rows[0].id],
        );
      }
    }
    return rows[0];
  });
  res.status(201).json({ token: signToken(user), user: publicUser(user) });
});

authRouter.post('/login', async (req, res) => {
  const { email, password } = z.object({ email: z.string().email(), password: z.string() }).parse(req.body);
  const { rows } = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
  const user = rows[0];
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    throw new AppError(401, 'bad_credentials', 'wrong email or password');
  }
  res.json({ token: signToken(user), user: publicUser(user) });
});

authRouter.get('/me', requireAuth, async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [req.user.id]);
  if (!rows[0]) throw new AppError(401, 'unauthorized', 'user no longer exists');
  res.json({ user: publicUser(rows[0]) });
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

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
  // Join an existing org instead of creating one (Phase 1: invite by org id).
  orgId: z.string().uuid().optional(),
});

const publicUser = (u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, orgId: u.org_id });

authRouter.post('/register', async (req, res) => {
  const input = registerSchema.parse(req.body);
  const hash = await bcrypt.hash(input.password, 10);
  const user = await tx(async (client) => {
    const exists = await client.query('SELECT 1 FROM users WHERE email = $1', [input.email]);
    if (exists.rowCount) throw new AppError(409, 'email_taken', 'an account with this email exists');
    let orgId = input.orgId;
    let role = 'member';
    if (orgId) {
      const org = await client.query('SELECT id FROM orgs WHERE id = $1', [orgId]);
      if (!org.rowCount) throw new AppError(404, 'not_found', 'organisation not found');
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

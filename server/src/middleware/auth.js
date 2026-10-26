import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { AppError } from '../engine/errors.js';
import { pool } from '../db/pool.js';
import { membership } from '../engine/workspaces.js';

/** A token is tied to one workspace; switching workspace issues a new one. */
export function signToken(user, orgId = user.active_org_id ?? user.org_id) {
  // tv = the user's token version: "sign out everywhere" and password changes raise it, which ends older tokens.
  return jwt.sign({ sub: user.id, org: orgId, name: user.name, tv: user.token_version ?? 0 }, config.jwtSecret, { expiresIn: '7d' });
}

export function verifyToken(token) {
  const p = jwt.verify(token, config.jwtSecret);
  return { id: p.sub, orgId: p.org, name: p.name, tv: p.tv ?? 0 };
}

/** Verify the token and load the caller's current role in that workspace (roles can change, people can leave). */
export async function loadSession(token) {
  const user = verifyToken(token);
  const tv = (await pool.query('SELECT token_version FROM users WHERE id = $1', [user.id])).rows[0];
  if (!tv) throw new AppError(401, 'unauthorized', 'this account no longer exists');
  if ((tv.token_version ?? 0) !== user.tv) throw new AppError(401, 'session_ended', 'you were signed out (password changed or signed out everywhere); sign in again');
  const ws = await membership(pool, user.id, user.orgId);
  if (!ws) throw new AppError(401, 'not_a_member', 'you are no longer a member of this workspace');
  return { ...user, role: ws.role, orgKind: ws.kind };
}

export async function requireAuth(req, _res, next) {
  if (req.user) return next(); // already checked by an earlier router on this path
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return next(new AppError(401, 'unauthorized', 'missing token'));
  try {
    req.user = await loadSession(token);
    next();
  } catch (err) {
    if (err instanceof AppError) return next(err);
    if (err?.name === 'JsonWebTokenError' || err?.name === 'TokenExpiredError') {
      return next(new AppError(401, 'unauthorized', 'invalid or expired token'));
    }
    next(err);
  }
}

import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { setting } from '../engine/settings.js';
import { AppError } from '../engine/errors.js';
import { pool } from '../db/pool.js';
import { membership } from '../engine/workspaces.js';
import { isSuperAdmin } from '../engine/system.js';
import { touchSession } from '../engine/sessions.js';

/** A token is tied to one workspace; switching workspace issues a new one. */
export function signToken(user, orgId = user.active_org_id ?? user.org_id, sid = null) {
  // tv = the user's token version: "sign out everywhere" and password changes raise it, which ends older tokens.
  return jwt.sign({ sub: user.id, org: orgId, name: user.name, tv: user.token_version ?? 0, ...(sid ? { sid } : {}) }, config.jwtSecret, { expiresIn: `${setting('session_days')}d` });
}

export function verifyToken(token) {
  const p = jwt.verify(token, config.jwtSecret);
  return { id: p.sub, orgId: p.org, name: p.name, tv: p.tv ?? 0, sid: p.sid ?? null };
}

/** Verify the token and load the caller's current role in that workspace (roles can change, people can leave). */
export async function loadSession(token, req = null) {
  const user = verifyToken(token);
  const tv = (
    await pool.query(
      `SELECT u.token_version, u.email, u.is_super_admin, u.admin_roles, u.disabled_at, u.deleted_at, s.revoked_at AS session_revoked
       FROM users u LEFT JOIN sessions s ON s.id = $2 AND s.user_id = u.id WHERE u.id = $1`,
      [user.id, user.sid],
    )
  ).rows[0];
  if (!tv) throw new AppError(401, 'unauthorized', 'this account no longer exists');
  if (tv.deleted_at) throw new AppError(401, 'unauthorized', 'this account was deleted');
  if (user.sid && tv.session_revoked) throw new AppError(401, 'session_ended', 'this device was signed out; sign in again');
  if (tv.disabled_at) throw new AppError(401, 'account_disabled', 'this account is disabled; contact your administrator');
  if (setting('maintenance') && !isSuperAdmin(tv)) throw new AppError(503, 'maintenance', setting('maintenance_message'));
  if ((tv.token_version ?? 0) !== user.tv) throw new AppError(401, 'session_ended', 'you were signed out (password changed or signed out everywhere); sign in again');
  const ws = await membership(pool, user.id, user.orgId);
  if (!ws) throw new AppError(401, 'not_a_member', 'you are no longer a member of this workspace');
  touchSession(user.sid, req);
  return { ...user, email: tv.email, isSuper: isSuperAdmin(tv), adminRoles: tv.admin_roles ?? [], role: ws.role, orgKind: ws.kind };
}

export async function requireAuth(req, _res, next) {
  if (req.user) return next(); // already checked by an earlier router on this path
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return next(new AppError(401, 'unauthorized', 'missing token'));
  try {
    req.user = await loadSession(token, req);
    next();
  } catch (err) {
    if (err instanceof AppError) return next(err);
    if (err?.name === 'JsonWebTokenError' || err?.name === 'TokenExpiredError') {
      return next(new AppError(401, 'unauthorized', 'invalid or expired token'));
    }
    next(err);
  }
}

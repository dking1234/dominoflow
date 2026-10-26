// Guests: people outside the team. They see only the plans shared with them (and everything inside those plans),
// work only on tasks given to them, and comment. Everything else in the workspace is closed to them.
import { pool } from '../db/pool.js';
import { AppError } from './errors.js';
import { loadSession } from '../middleware/auth.js';

/** Every domino a guest may see: the shared ones and all their descendants. */
export async function guestVisibleIds(db, orgId, userId) {
  const { rows } = await db.query(
    `SELECT DISTINCT c.descendant AS id FROM guest_access g
     JOIN domino_closure c ON c.ancestor = g.domino_id
     WHERE g.org_id = $1 AND g.user_id = $2`,
    [orgId, userId],
  );
  return new Set(rows.map((r) => r.id));
}

/** The plans shared directly with a guest (shown as their top level). */
export async function guestRoots(db, orgId, userId) {
  const { rows } = await db.query('SELECT domino_id FROM guest_access WHERE org_id = $1 AND user_id = $2', [orgId, userId]);
  return new Set(rows.map((r) => r.domino_id));
}

// What a guest may call. Anything not listed is refused.
const OPEN = [
  /^GET \/(auth|account)\b/,
  /^(POST|PATCH|PUT|DELETE) \/(auth|account)\b/,
  /^(GET|POST) \/workspaces(\/[^/]+\/(switch|leave))?$/,
  /^GET \/(notifications|me\/notification-prefs|push\/vapid-key|today|habits|me\/next|rewards\/me)$/,
  /^(POST|PUT|DELETE) \/(notifications\/read|me\/notification-prefs|me\/push|me\/contacts\/whatsapp(\/verify)?|me\/notifications\/test|today|focus-sessions|me\/avatar)$/,
  /^GET \/(dominoes|edges|users)$/,
];
// Per-task routes: allowed when the task is inside a shared plan.
const TASK = /^(GET|POST|PUT|PATCH|DELETE) \/dominoes\/([0-9a-f-]{36})\/(detail|tree|comments|attachments|start|executions|block|unblock)$|^GET \/dominoes\/([0-9a-f-]{36})\/doc$/;
const COMMENT = /^(PATCH|DELETE) \/comments\/(\d+)$/;
const FILE = /^(GET|DELETE) \/attachments\/([0-9a-f-]{36})$/;

/** Express middleware on /api/v1: closes everything a guest may not use. */
export async function guestGate(req, res, next) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return next();
  try {
    if (!req.user) req.user = await loadSession(header.slice(7), req);
  } catch {
    return next(); // the route's own auth check reports it
  }
  if (req.user.role !== 'guest') return next();
  const key = `${req.method} ${req.path}`;
  try {
    if (OPEN.some((re) => re.test(key))) return next();
    let dominoId = null;
    const t = TASK.exec(key);
    if (t) dominoId = t[2] ?? t[4];
    const c = COMMENT.exec(key);
    if (c) dominoId = (await pool.query('SELECT domino_id FROM comments WHERE id = $1 AND org_id = $2', [c[2], req.user.orgId])).rows[0]?.domino_id;
    const f = FILE.exec(key);
    if (f) dominoId = (await pool.query('SELECT domino_id FROM attachments WHERE id = $1 AND org_id = $2', [f[2], req.user.orgId])).rows[0]?.domino_id;
    if (dominoId && (await guestVisibleIds(pool, req.user.orgId, req.user.id)).has(dominoId)) return next();
    next(new AppError(403, 'guest', dominoId ? 'that task is not shared with you' : 'guests only see the plans shared with them'));
  } catch (err) {
    next(err);
  }
}

// Signed-in devices. Every sign-in creates a session; tokens carry its id, so one device can be signed out on its own.
import { pool } from '../db/pool.js';

/** "Chrome on Windows", "Desktop app on Mac", … from a browser's user agent. */
export function deviceLabel(ua = '') {
  if (!ua) return 'Unknown device';
  const app = /Electron\//.test(ua)
    ? 'Desktop app'
    : /Edg\//.test(ua)
      ? 'Edge'
      : /OPR\//.test(ua)
        ? 'Opera'
        : /Chrome\//.test(ua)
          ? 'Chrome'
          : /Firefox\//.test(ua)
            ? 'Firefox'
            : /Safari\//.test(ua)
              ? 'Safari'
              : /Expo|okhttp|CFNetwork/.test(ua)
                ? 'Phone app'
                : 'Browser';
  const os = /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${app} on ${os}` : app;
}

const clientIp = (req) => String(req?.ip ?? '').replace(/^::ffff:/, '') || null;

/** Start a session for a sign-in. Returns its id and whether this device is new for the person. */
export async function createSession(client, userId, req) {
  const ua = String(req?.headers?.['user-agent'] ?? '').slice(0, 300);
  const device = deviceLabel(ua);
  const seen = await client.query('SELECT count(*)::int AS n, count(*) FILTER (WHERE device = $2)::int AS same FROM sessions WHERE user_id = $1', [userId, device]);
  const { rows } = await client.query('INSERT INTO sessions (user_id, device, ip, user_agent) VALUES ($1, $2, $3, $4) RETURNING id', [userId, device, clientIp(req), ua || null]);
  return { id: rows[0].id, device, newDevice: seen.rows[0].n > 0 && seen.rows[0].same === 0 };
}

// "Last active" is written at most every 5 minutes per session.
const touched = new Map();
export function touchSession(sid, req) {
  if (!sid) return;
  const now = Date.now();
  if (now - (touched.get(sid) ?? 0) < 5 * 60_000) return;
  touched.set(sid, now);
  pool.query('UPDATE sessions SET last_seen_at = now(), ip = coalesce($2, ip) WHERE id = $1', [sid, clientIp(req)]).catch(() => {});
}

export async function listSessions(userId, currentSid) {
  const { rows } = await pool.query(
    `SELECT id, device, ip, created_at, last_seen_at FROM sessions
     WHERE user_id = $1 AND revoked_at IS NULL AND last_seen_at > now() - interval '90 days'
     ORDER BY (id = $2) DESC, last_seen_at DESC LIMIT 50`,
    [userId, currentSid ?? '00000000-0000-0000-0000-000000000000'],
  );
  return rows.map((s) => ({ ...s, current: s.id === currentSid }));
}

export const revokeSession = (db, userId, sid) => db.query('UPDATE sessions SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL', [sid, userId]);
export const revokeOtherSessions = (db, userId, keepSid) =>
  db.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL AND ($2::uuid IS NULL OR id <> $2)', [userId, keepSid ?? null]);

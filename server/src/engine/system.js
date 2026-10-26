// Super admins: people who run this DominoFlow server. They see every workspace and the System settings.
// Who: anyone flagged in the database, plus the emails in SUPER_ADMIN_EMAILS (server/.env), which can't be removed in the app.
import { pool } from '../db/pool.js';

export const envSuperEmails = () =>
  (process.env.SUPER_ADMIN_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);

export const isSuperAdmin = (u) => Boolean(u && (u.is_super_admin || envSuperEmails().includes(String(u.email || '').toLowerCase())));

/** Record what a super admin did (who, what, to what). Never throws. */
export async function audit(req, action, { type = null, id = null, label = null, detail = null } = {}) {
  try {
    await pool.query(
      `INSERT INTO admin_audit (actor_id, actor_email, action, target_type, target_id, target_label, detail, ip)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [req.user?.id ?? null, req.user?.email ?? null, action, type, id == null ? null : String(id), label, detail ? JSON.stringify(detail) : null, req.ip ?? null],
    );
  } catch (err) {
    console.error('[audit] could not record:', err.message);
  }
}

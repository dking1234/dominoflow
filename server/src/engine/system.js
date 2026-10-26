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

// ---- delegated admin roles: a part of System settings each, without being super admin.
export const ADMIN_ROLES = {
  user_manager: { label: 'User manager', about: 'Sees all users; can disable and enable accounts, confirm emails, sign people out and send password resets.', areas: ['overview', 'users'] },
  settings_admin: { label: 'Settings admin', about: 'Changes sign-up, sign-in and server settings, and checks email and AI.', areas: ['overview', 'settings', 'email'] },
  auditor: { label: 'Auditor', about: 'Read only: the audit log, the user list and the workspace list.', areas: ['overview', 'audit', 'users:read', 'workspaces:read'] },
};
export const cleanRoles = (roles) => [...new Set((roles ?? []).filter((r) => r in ADMIN_ROLES))];

/** The parts of System settings someone may use: 'all' for super admins, else a set of areas from their roles. */
export function systemAreas(u) {
  if (isSuperAdmin(u) || u?.isSuper) return 'all';
  const areas = new Set();
  for (const r of cleanRoles(u?.admin_roles ?? u?.adminRoles)) for (const a of ADMIN_ROLES[r].areas) areas.add(a);
  if (areas.has('users')) areas.add('users:read');
  if (areas.has('workspaces')) areas.add('workspaces:read');
  return areas;
}

// Which area each System route needs. Anything not listed is for super admins only.
const ROUTE_AREAS = [
  [/^GET \/system\/overview$/, 'overview'],
  [/^GET \/system\/users$/, 'users:read'],
  [/^POST \/system\/users\/[0-9a-f-]{36}\/(disable|enable|verify|signout|reset-password)$/, 'users'],
  [/^GET \/system\/workspaces$/, 'workspaces:read'],
  [/^(GET|PUT) \/system\/settings(\/[a-z_]+)?$/, 'settings'],
  [/^(GET|POST) \/system\/(email|email\/test|ai)$/, 'email'],
  [/^GET \/system\/audit$/, 'audit'],
];
export function areaFor(method, path) {
  const key = `${method} ${path}`;
  return ROUTE_AREAS.find(([re]) => re.test(key))?.[1] ?? null;
}

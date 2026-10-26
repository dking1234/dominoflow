// Workspaces (Phase 5 plan, step 1): every user owns one personal workspace and may belong to
// any number of team workspaces. A membership row carries the person's role in that workspace.
import { AppError } from './errors.js';
import { isSuperAdmin } from './system.js';
import { setting } from './settings.js';

export async function membership(client, userId, orgId) {
  if (!orgId) return null;
  const { rows } = await client.query(
    `SELECT m.role, o.id, o.name, o.kind, o.owner_id FROM memberships m JOIN orgs o ON o.id = m.org_id
     WHERE m.user_id = $1 AND m.org_id = $2`,
    [userId, orgId],
  );
  return rows[0] ?? null;
}

export async function personalWorkspace(client, userId) {
  const { rows } = await client.query(
    `SELECT 'admin' AS role, o.id, o.name, o.kind FROM orgs o WHERE o.kind = 'personal' AND o.owner_id = $1`,
    [userId],
  );
  return rows[0] ?? null;
}

/** Create the personal workspace for a new user (inside the sign-up transaction). */
export async function createPersonalWorkspace(client, userId) {
  const { rows } = await client.query(
    "INSERT INTO orgs (name, kind, owner_id) VALUES ('Personal', 'personal', $1) RETURNING id, name, kind",
    [userId],
  );
  await client.query("INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'admin')", [rows[0].id, userId]);
  return { ...rows[0], role: 'admin' };
}

/** The workspace to open: the last one used if the person still belongs to it, else their personal one. */
export async function activeWorkspace(client, user) {
  const ws = (await membership(client, user.id, user.active_org_id)) ?? (await personalWorkspace(client, user.id));
  if (!ws) throw new AppError(500, 'no_workspace', 'this account has no workspace');
  return ws;
}

export async function setActive(client, userId, orgId) {
  await client.query('UPDATE users SET active_org_id = $2 WHERE id = $1', [userId, orgId]);
}

export async function listWorkspaces(client, userId) {
  const { rows } = await client.query(
    `SELECT o.id, o.name, o.kind, m.role, m.joined_at,
            (SELECT count(*)::int FROM memberships x WHERE x.org_id = o.id) AS member_count,
            (SELECT count(*)::int FROM dominoes d
              WHERE d.org_id = o.id AND d.archived_at IS NULL AND d.state <> 'fallen') AS open_dominoes
     FROM memberships m JOIN orgs o ON o.id = m.org_id
     WHERE m.user_id = $1
     ORDER BY (o.kind = 'personal') DESC, lower(o.name)`,
    [userId],
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    kind: r.kind,
    role: r.role,
    memberCount: r.member_count,
    openDominoes: r.open_dominoes,
  }));
}

export const publicWorkspace = (ws) => ({ id: ws.id, name: ws.name, kind: ws.kind, role: ws.role, ownerId: ws.owner_id ?? null });

/** The shape the web and mobile apps keep as "the signed-in user" (for the active workspace). */
export const publicUser = (u, ws) => ({
  id: u.id,
  name: u.name,
  email: u.email,
  timezone: u.timezone,
  avatar: u.avatar_key ? `/api/v1/avatars/${u.avatar_key}` : null,
  otpEnabled: Boolean(u.otp_enabled),
  isSuperAdmin: isSuperAdmin(u),
  adminRoles: isSuperAdmin(u) ? [] : (u.admin_roles ?? []),
  announcement: setting('announcement') || null,
  passwordChangedAt: u.password_changed_at ?? null,
  role: ws.role,
  orgId: ws.id,
  workspace: publicWorkspace(ws),
});

export const isPersonal = (ws) => ws?.kind === 'personal';

/** Drop a person's membership and everything that ties them to this workspace's work. */
export async function removeMember(c, orgId, userId) {
  await c.query('DELETE FROM team_members tm USING teams t WHERE t.id = tm.team_id AND t.org_id = $1 AND tm.user_id = $2', [orgId, userId]);
  await c.query('DELETE FROM assignments a USING dominoes d WHERE d.id = a.domino_id AND d.org_id = $1 AND a.user_id = $2', [orgId, userId]);
  await c.query('DELETE FROM memberships WHERE org_id = $1 AND user_id = $2', [orgId, userId]);
  const u = (await c.query('SELECT active_org_id FROM users WHERE id = $1', [userId])).rows[0];
  if (u?.active_org_id === orgId) {
    const personal = await personalWorkspace(c, userId);
    await setActive(c, userId, personal?.id ?? null);
  }
}

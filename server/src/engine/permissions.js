// Who may do what (Phase 3).
// Workspace roles (memberships.role): admin > lead > member > viewer. A team "lead" has lead rights over that team's dominoes.
//   viewer        read only
//   member        create dominoes; work on (start / log / block / reopen) dominoes they own, are assigned to,
//                 or that nobody owns; edit or archive dominoes they own
//   lead, admin   everything on dominoes; manage teams and invites
//   admin only    change people's org roles, delete teams, invite admins
import { AppError } from './errors.js';

export const forbidden = (msg = 'you do not have permission to do that') => new AppError(403, 'forbidden', msg);

/** Fresh role from the database (a token may be older than a role change). */
export async function actor(client, user) {
  const { rows } = await client.query(
    `SELECT u.id, u.name, m.role, m.org_id, o.kind FROM users u
     JOIN memberships m ON m.user_id = u.id AND m.org_id = $2 JOIN orgs o ON o.id = m.org_id
     WHERE u.id = $1`,
    [user.id, user.orgId],
  );
  if (!rows[0]) throw new AppError(401, 'not_a_member', 'you are no longer a member of this workspace');
  return { id: rows[0].id, orgId: rows[0].org_id, role: rows[0].role, name: rows[0].name, orgKind: rows[0].kind };
}

/** Team features (teams, invites) only exist in team workspaces. */
export function requireTeamWorkspace(who, what = 'this') {
  if (who.orgKind === 'personal') {
    throw new AppError(409, 'personal_workspace', `${what} is for team workspaces; create one from the workspace menu`);
  }
}

export async function teamRole(client, userId, teamId) {
  if (!teamId) return null;
  const { rows } = await client.query('SELECT role FROM team_members WHERE team_id = $1 AND user_id = $2', [teamId, userId]);
  return rows[0]?.role ?? null;
}

const isLeadish = (who, tRole) => who.role === 'admin' || who.role === 'lead' || tRole === 'lead';

/** Load what a permission check needs about a domino. */
async function dominoAccess(client, who, dominoId) {
  const { rows } = await client.query(
    `SELECT d.id, d.owner_id, d.team_id,
            coalesce(array_agg(a.user_id) FILTER (WHERE a.user_id IS NOT NULL), '{}') AS assignees
     FROM dominoes d LEFT JOIN assignments a ON a.domino_id = d.id
     WHERE d.id = $1 AND d.org_id = $2 AND d.archived_at IS NULL
     GROUP BY d.id`,
    [dominoId, who.orgId],
  );
  if (!rows[0]) throw new AppError(404, 'not_found', 'domino not found');
  return { ...rows[0], tRole: await teamRole(client, who.id, rows[0].team_id) };
}

export function canWork(who, d) {
  if (who.role === 'viewer') return false;
  if (who.role === 'guest') return d.owner_id === who.id || d.assignees.includes(who.id); // only work given to them
  if (isLeadish(who, d.tRole)) return true;
  if (d.tRole === 'viewer') return false;
  const assigned = d.assignees.includes(who.id);
  return d.owner_id === who.id || assigned || (!d.owner_id && d.assignees.length === 0);
}

export function canEdit(who, d) {
  if (who.role === 'viewer' || who.role === 'guest') return false;
  return isLeadish(who, d.tRole) || d.owner_id === who.id;
}

/**
 * Assert a permission and return the fresh actor (with teamRole for the domino's team).
 * mode: 'work' | 'edit' | 'create' (domino = the parent, may be null)
 */
export async function authorize(client, user, mode, dominoId = null) {
  const who = await actor(client, user);
  if (who.role === 'viewer') throw forbidden('viewers have read-only access');
  if (who.role === 'guest' && mode === 'create') throw forbidden('guests cannot add tasks; ask the team');
  if (!dominoId) return who;
  const d = await dominoAccess(client, who, dominoId);
  who.teamRole = d.tRole;
  const ok = mode === 'edit' ? canEdit(who, d) : canWork(who, d); // create under a parent = can work on it
  if (!ok) {
    throw forbidden(
      mode === 'edit'
        ? 'only the owner or a lead can change this domino'
        : 'this domino belongs to someone else; ask them or a lead to assign you',
    );
  }
  return who;
}

/** Org-level gates. */
export async function requireRole(client, user, roles, msg) {
  const who = await actor(client, user);
  if (!roles.includes(who.role)) throw forbidden(msg);
  return who;
}

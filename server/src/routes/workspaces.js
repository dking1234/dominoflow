// Workspaces: list, create a team workspace, switch, rename, leave; move a plan between workspaces.
import { Router } from 'express';
import { z } from 'zod';
import { pool, tx } from '../db/pool.js';
import { AppError } from '../engine/errors.js';
import { createContext } from '../engine/context.js';
import { movePlan } from '../engine/cascade.js';
import { actor, authorize, forbidden } from '../engine/permissions.js';
import { signToken } from '../middleware/auth.js';
import { publish } from '../realtime.js';
import {
  listWorkspaces,
  membership,
  personalWorkspace,
  publicUser,
  removeMember,
  setActive,
} from '../engine/workspaces.js';

export const workspacesRouter = Router();
const uuid = z.string().uuid();
const name = z.string().trim().min(1).max(80);

/** Open a workspace: new token + user + list (the client swaps its token and reloads the board). */
export async function openWorkspace(client, userId, orgId, sid = null) {
  const ws = await membership(client, userId, orgId);
  if (!ws) throw new AppError(404, 'not_found', 'workspace not found');
  await setActive(client, userId, orgId);
  const user = (await client.query('SELECT * FROM users WHERE id = $1', [userId])).rows[0];
  return { token: signToken(user, orgId, sid), user: publicUser(user, ws), workspaces: await listWorkspaces(client, userId) };
}

workspacesRouter.get('/workspaces', async (req, res) => {
  res.json({ workspaces: await listWorkspaces(pool, req.user.id), activeId: req.user.orgId });
});

workspacesRouter.post('/workspaces', async (req, res) => {
  const input = z.object({ name }).parse(req.body);
  const out = await tx(async (c) => {
    const { rows } = await c.query("INSERT INTO orgs (name, kind, owner_id) VALUES ($1, 'team', $2) RETURNING id", [input.name, req.user.id]);
    await c.query("INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'admin')", [rows[0].id, req.user.id]);
    return openWorkspace(c, req.user.id, rows[0].id, req.user.sid);
  });
  res.status(201).json(out);
});

workspacesRouter.post('/workspaces/:id/switch', async (req, res) => {
  const id = uuid.parse(req.params.id);
  res.json(await tx((c) => openWorkspace(c, req.user.id, id, req.user.sid)));
});

workspacesRouter.patch('/workspaces/:id', async (req, res) => {
  const id = uuid.parse(req.params.id);
  const input = z.object({ name }).parse(req.body);
  const ws = await tx(async (c) => {
    const m = await membership(c, req.user.id, id);
    if (!m) throw new AppError(404, 'not_found', 'workspace not found');
    if (m.kind === 'team' && m.role !== 'admin') throw forbidden('only admins can rename a workspace');
    await c.query('UPDATE orgs SET name = $2 WHERE id = $1', [id, input.name]);
    return { ...m, name: input.name };
  });
  res.json({ workspace: { id: ws.id, name: ws.name, kind: ws.kind, role: ws.role } });
});

// Leave a team workspace. The last admin has to hand over first (unless they're the only member).
workspacesRouter.post('/workspaces/:id/leave', async (req, res) => {
  const id = uuid.parse(req.params.id);
  const out = await tx(async (c) => {
    const m = await membership(c, req.user.id, id);
    if (!m) throw new AppError(404, 'not_found', 'workspace not found');
    if (m.kind === 'personal') throw new AppError(409, 'personal_workspace', 'you cannot leave your personal workspace');
    const counts = (
      await c.query(
        "SELECT count(*)::int AS members, count(*) FILTER (WHERE role = 'admin')::int AS admins FROM memberships WHERE org_id = $1",
        [id],
      )
    ).rows[0];
    if (m.role === 'admin' && counts.admins <= 1 && counts.members > 1) {
      throw new AppError(409, 'last_admin', 'make someone else an admin before you leave');
    }
    if (m.owner_id === req.user.id && counts.members > 1) {
      throw new AppError(409, 'owner', 'you own this workspace: transfer ownership (Settings → Workspace) before you leave');
    }
    await removeMember(c, id, req.user.id);
    const personal = await personalWorkspace(c, req.user.id);
    return openWorkspace(c, req.user.id, personal.id, req.user.sid);
  });
  res.json(out);
});

// ---- ownership: one owner per team workspace; only they (or a super admin) transfer or delete it
async function ownerOnly(c, req, id) {
  const org = (await c.query('SELECT id, name, kind, owner_id FROM orgs WHERE id = $1 FOR UPDATE', [id])).rows[0];
  if (!org) throw new AppError(404, 'not_found', 'workspace not found');
  if (org.kind !== 'team') throw new AppError(409, 'personal_workspace', 'personal workspaces belong to their person');
  if (org.owner_id !== req.user.id && !req.user.isSuper) throw forbidden('only the workspace owner can do that');
  return org;
}

workspacesRouter.post('/workspaces/:id/transfer', async (req, res) => {
  const id = uuid.parse(req.params.id);
  const { userId } = z.object({ userId: uuid }).parse(req.body);
  const out = await tx(async (c) => {
    const org = await ownerOnly(c, req, id);
    const m = (await c.query("SELECT role FROM memberships WHERE org_id = $1 AND user_id = $2 AND NOT via_system", [id, userId])).rows[0];
    if (!m) throw new AppError(422, 'not_member', 'the new owner must be a member of this workspace');
    if (m.role === 'guest') throw new AppError(422, 'guest', 'a guest cannot own the workspace');
    await c.query("UPDATE memberships SET role = 'admin' WHERE org_id = $1 AND user_id = $2", [id, userId]);
    await c.query('UPDATE orgs SET owner_id = $2 WHERE id = $1', [id, userId]);
    await c.query("INSERT INTO events (org_id, actor_id, type, payload) VALUES ($1, $2, 'workspace.transferred', $3)", [id, req.user.id, JSON.stringify({ from: org.owner_id, to: userId })]);
    return openWorkspace(c, req.user.id, id, req.user.sid);
  });
  res.json(out);
});

workspacesRouter.delete('/workspaces/:id', async (req, res) => {
  const id = uuid.parse(req.params.id);
  const { confirmName } = z.object({ confirmName: z.string() }).parse(req.body ?? {});
  const out = await tx(async (c) => {
    const org = await ownerOnly(c, req, id);
    if (confirmName.trim() !== org.name) throw new AppError(422, 'confirm', `type the workspace name (${org.name}) to confirm`);
    await c.query('DELETE FROM orgs WHERE id = $1', [id]); // tasks, teams, files, invites go with it
    const personal = await personalWorkspace(c, req.user.id);
    return openWorkspace(c, req.user.id, personal.id, req.user.sid);
  });
  // Attached files on disk for that workspace.
  const { rm } = await import('node:fs/promises');
  const { config } = await import('../config.js');
  await rm(`${config.uploadDir}/${id}`, { recursive: true, force: true }).catch(() => {});
  res.json(out);
});

// Move a top-level plan into another workspace you belong to.
workspacesRouter.post('/dominoes/:id/move', async (req, res) => {
  const id = uuid.parse(req.params.id);
  const { workspaceId } = z.object({ workspaceId: uuid }).parse(req.body);
  if (workspaceId === req.user.orgId) throw new AppError(422, 'same_workspace', 'the plan is already in this workspace');
  const source = createContext({ orgId: req.user.orgId, actorId: req.user.id });
  const target = createContext({ orgId: workspaceId, actorId: req.user.id });
  const result = await tx(async (c) => {
    await authorize(c, req.user, 'edit', id);
    const dest = await actor(c, { id: req.user.id, orgId: workspaceId }).catch(() => null);
    if (!dest) throw new AppError(404, 'not_found', 'workspace not found');
    if (dest.role === 'viewer') throw forbidden('you have read-only access in that workspace');
    return movePlan(c, source, target, id);
  });
  publish(source);
  publish(target);
  res.json(result);
});

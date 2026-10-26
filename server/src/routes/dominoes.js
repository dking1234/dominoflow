import { Router } from 'express';
import { guestRoots, guestVisibleIds } from '../engine/guests.js';
import { z } from 'zod';
import { pool, tx } from '../db/pool.js';
import { createContext } from '../engine/context.js';
import * as engine from '../engine/cascade.js';
import { nextBest } from '../engine/leverage.js';
import { userRewards } from '../engine/rewards.js';
import { publish } from '../realtime.js';
import { authorize, actor, teamRole, forbidden } from '../engine/permissions.js';
import { setAssignees, suggestAssignees, workloadInsights } from '../engine/assign.js';
import { notifyApprovalRequested } from '../engine/collab.js';

export const apiRouter = Router();

/** Run an engine command in a transaction, then push its events. */
async function command(req, fn) {
  const ctx = createContext({ orgId: req.user.orgId, actorId: req.user.id });
  const result = await tx((client) => fn(client, ctx));
  publish(ctx);
  return { result, unlocked: ctx.unlocked, fell: ctx.fell, credits: ctx.credits };
}

/** A "work on it" command: permission check + engine call in one transaction. */
function work(req, fn) {
  const id = uuid.parse(req.params.id);
  return command(req, async (c, ctx) => {
    await authorize(c, req.user, 'work', id);
    return fn(c, ctx, id);
  });
}

const level = z.enum(['objective', 'project', 'task', 'action']);
const verification = z.enum(['none', 'self', 'peer', 'lead', 'evidence']);
const uuid = z.string().uuid();

const createSchema = z.object({
  title: z.string().min(1).max(200),
  description: z.string().max(5000).nullish(),
  level: level.optional(),
  parentId: uuid.nullish(),
  execRequired: z.number().int().min(1).max(10000).optional(),
  impact: z.number().int().min(1).max(6).optional(),
  priority: z.enum(['urgent', 'high', 'normal', 'low']).optional(),
  effortEstMin: z.number().int().positive().nullish(),
  dueAt: z.string().datetime({ offset: true }).nullish(),
  ownerId: uuid.nullish(),
  verification: verification.optional(),
  teamId: uuid.nullish(),
  skills: z.array(z.string().max(40)).max(20).optional(),
  recurrence: z.enum(['daily', 'weekdays', 'weekly']).nullish(),
  remindAt: z.string().datetime({ offset: true }).nullish(),
  requiresApproval: z.boolean().optional(),
  // Names for each execution, in order (one per line in the UI).
  execSteps: z.array(z.string().trim().max(120)).max(200).nullish(),
});

const patchSchema = createSchema
  .omit({ parentId: true, level: true })
  .partial()
  .extend({ version: z.number().int().optional() });

// ---- dominoes
apiRouter.get('/dominoes', async (req, res) => {
  // Habits done in an earlier day/week stand back up first (the scheduler also does this every minute).
  const renewCtx = createContext({ orgId: req.user.orgId, actorId: null });
  if ((await tx((c) => engine.renewHabits(c, renewCtx))).length) publish(renewCtx);
  const { rows } = await pool.query(
    `SELECT d.*, u.name AS owner_name, t.name AS team_name,
       CASE WHEN u.avatar_key IS NOT NULL THEN '/api/v1/avatars/' || u.avatar_key END AS owner_avatar,
       (SELECT count(*)::int FROM dominoes c WHERE c.parent_id = d.id AND c.archived_at IS NULL) AS child_count,
       EXISTS (SELECT 1 FROM reward_ledger rl WHERE rl.domino_id = d.id AND rl.status = 'pending') AS pending_review,
       (SELECT count(*)::int FROM comments cm WHERE cm.domino_id = d.id AND cm.deleted_at IS NULL) AS comment_count,
       (SELECT count(*)::int FROM attachments at WHERE at.domino_id = d.id AND at.deleted_at IS NULL) AS attachment_count,
       (SELECT json_object_agg(fv.field_id, fv.value) FROM domino_field_values fv WHERE fv.domino_id = d.id) AS fields,
       coalesce((SELECT json_agg(json_build_object('id', au.id, 'name', au.name,
                   'avatar', CASE WHEN au.avatar_key IS NOT NULL THEN '/api/v1/avatars/' || au.avatar_key END) ORDER BY au.name)
                 FROM assignments a JOIN users au ON au.id = a.user_id WHERE a.domino_id = d.id), '[]') AS assignees,
       -- The executions counted in exec_done (latest ones; older rows belong to an earlier round).
       CASE WHEN d.exec_required > 1 AND d.exec_done > 0 THEN
         (SELECT json_agg(x ORDER BY x.at) FROM (
            SELECT ex.note, eu.name AS by, ex.created_at AS at
            FROM executions ex LEFT JOIN users eu ON eu.id = ex.user_id
            WHERE ex.domino_id = d.id ORDER BY ex.created_at DESC, ex.id LIMIT d.exec_done) x)
       END AS executions
     FROM dominoes d LEFT JOIN users u ON u.id = d.owner_id LEFT JOIN teams t ON t.id = d.team_id
     WHERE d.org_id = $1 AND d.archived_at IS NULL ORDER BY d.seq`,
    [req.user.orgId],
  );
  if (req.user.role === 'guest') {
    // Guests see the shared plans (as their top level) and what's inside them.
    const [vis, roots] = await Promise.all([guestVisibleIds(pool, req.user.orgId, req.user.id), guestRoots(pool, req.user.orgId, req.user.id)]);
    return res.json({ dominoes: rows.filter((d) => vis.has(d.id)).map((d) => (roots.has(d.id) ? { ...d, parent_id: null } : d)) });
  }
  res.json({ dominoes: rows });
});

apiRouter.post('/dominoes', async (req, res) => {
  const input = createSchema.parse(req.body);
  const out = await command(req, async (c, ctx) => {
    await authorize(c, req.user, input.parentId ? 'work' : 'create', input.parentId ?? null);
    return engine.createDomino(c, ctx, input);
  });
  res.status(201).json({ domino: out.result });
});

apiRouter.get('/dominoes/:id/tree', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT d.*, c.depth FROM domino_closure c JOIN dominoes d ON d.id = c.descendant
     WHERE c.ancestor = $1 AND d.org_id = $2 AND d.archived_at IS NULL ORDER BY c.depth, d.created_at`,
    [uuid.parse(req.params.id), req.user.orgId],
  );
  res.json({ tree: rows });
});

apiRouter.patch('/dominoes/:id', async (req, res) => {
  const patch = patchSchema.parse(req.body);
  const id = uuid.parse(req.params.id);
  const out = await command(req, async (c, ctx) => {
    await authorize(c, req.user, 'edit', id);
    return engine.updateDomino(c, ctx, id, patch);
  });
  res.json({ domino: out.result });
});

apiRouter.delete('/dominoes/:id', async (req, res) => {
  const id = uuid.parse(req.params.id);
  await command(req, async (c, ctx) => {
    await authorize(c, req.user, 'edit', id);
    return engine.archiveDomino(c, ctx, id);
  });
  res.status(204).end();
});

apiRouter.post('/dominoes/:id/start', async (req, res) => {
  const out = await work(req, (c, ctx, id) => engine.startDomino(c, ctx, id));
  res.json(out);
});

apiRouter.post('/dominoes/:id/executions', async (req, res) => {
  const body = z
    .object({
      minutes: z.number().int().positive().optional(),
      evidenceUrl: z.string().url().optional(),
      note: z.string().trim().max(300).optional(),
    })
    .parse(req.body ?? {});
  const out = await work(req, async (c, ctx, id) => {
    const r = await engine.logExecution(c, ctx, id, body);
    if (r.awaitingApproval) await notifyApprovalRequested(c, ctx, id); // tell the leads who can sign it off
    return r;
  });
  res.json(out);
});

apiRouter.post('/dominoes/:id/reopen', async (req, res) => {
  const out = await work(req, (c, ctx, id) => engine.reopenDomino(c, ctx, id));
  res.json(out);
});

apiRouter.post('/dominoes/:id/block', async (req, res) => {
  const out = await work(req, (c, ctx, id) => engine.setBlocked(c, ctx, id, true));
  res.json(out);
});

apiRouter.post('/dominoes/:id/unblock', async (req, res) => {
  const out = await work(req, (c, ctx, id) => engine.setBlocked(c, ctx, id, false));
  res.json(out);
});

apiRouter.post('/dominoes/:id/verify', async (req, res) => {
  const id = uuid.parse(req.params.id);
  const out = await command(req, async (c, ctx) => {
    const who = await actor(c, req.user);
    if (who.role === 'viewer') throw forbidden('viewers have read-only access');
    const team = (await c.query('SELECT team_id FROM dominoes WHERE id = $1 AND org_id = $2', [id, who.orgId])).rows[0];
    who.teamRole = await teamRole(c, who.id, team?.team_id);
    return engine.verifyDomino(c, ctx, id, who);
  });
  res.json(out);
});

// ---- edges
const edgeSchema = z.object({
  fromId: uuid,
  toId: uuid,
  type: z.enum(['full', 'partial', 'join_all', 'join_any', 'soft']).default('full'),
  threshold: z.number().gt(0).lte(1).optional(),
});

apiRouter.get('/edges', async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM edges WHERE org_id = $1', [req.user.orgId]);
  if (req.user.role === 'guest') {
    const vis = await guestVisibleIds(pool, req.user.orgId, req.user.id);
    return res.json({ edges: rows.filter((e) => vis.has(e.from_id) && vis.has(e.to_id)) });
  }
  res.json({ edges: rows });
});

apiRouter.post('/edges', async (req, res) => {
  const input = edgeSchema.parse(req.body);
  const out = await command(req, async (c, ctx) => {
    await authorize(c, req.user, 'edit', input.toId);
    return engine.addEdge(c, ctx, input);
  });
  res.status(201).json({ edge: out.result, unlocked: out.unlocked });
});

apiRouter.delete('/edges/:id', async (req, res) => {
  const edgeId = uuid.parse(req.params.id);
  await command(req, async (c, ctx) => {
    const e = (await c.query('SELECT to_id FROM edges WHERE id = $1 AND org_id = $2', [edgeId, req.user.orgId])).rows[0];
    if (e) await authorize(c, req.user, 'edit', e.to_id);
    return engine.removeEdge(c, ctx, edgeId);
  });
  res.status(204).end();
});

// ---- me, rewards, feed, people
apiRouter.get('/me/next', async (req, res) => {
  const client = await pool.connect();
  try {
    let next = await nextBest(client, { orgId: req.user.orgId, userId: req.user.id, limit: req.user.role === 'guest' ? 50 : 3 });
    if (req.user.role === 'guest') {
      const vis = await guestVisibleIds(client, req.user.orgId, req.user.id);
      next = next.filter((n) => vis.has(n.id)).slice(0, 3);
    }
    res.json({ next });
  } finally {
    client.release();
  }
});

apiRouter.get('/rewards/me', async (req, res) => {
  const client = await pool.connect();
  try {
    res.json(await userRewards(client, req.user.id));
  } finally {
    client.release();
  }
});

apiRouter.get('/rewards/leaderboard', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT u.id, u.name, coalesce(sum(l.points) FILTER (WHERE l.status = 'settled'), 0)::int AS points,
            count(l.id) FILTER (WHERE l.kind = 'fall' AND l.status <> 'reversed')::int AS falls,
            coalesce(sum(l.points) FILTER (WHERE l.kind = 'team_cascade' AND l.status = 'settled'), 0)::int AS team_points
     FROM memberships m JOIN users u ON u.id = m.user_id
     LEFT JOIN reward_ledger l ON l.user_id = u.id AND l.org_id = m.org_id
     WHERE m.org_id = $1 AND NOT m.via_system AND ($2::uuid IS NULL OR u.id IN (SELECT user_id FROM team_members WHERE team_id = $2))
     GROUP BY u.id ORDER BY points DESC LIMIT 20`,
    [req.user.orgId, req.query.teamId ? uuid.parse(req.query.teamId) : null],
  );
  res.json({ leaderboard: rows });
});

apiRouter.get('/events', async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 30, 100);
  const { rows } = await pool.query(
    `SELECT e.*, d.title, u.name AS actor_name FROM events e
     LEFT JOIN dominoes d ON d.id = e.domino_id LEFT JOIN users u ON u.id = e.actor_id
     WHERE e.org_id = $1 ORDER BY e.id DESC LIMIT $2`,
    [req.user.orgId, limit],
  );
  res.json({ events: rows });
});


// ---- assignment (Phase 3)
apiRouter.put('/dominoes/:id/assignees', async (req, res) => {
  const { userIds } = z.object({ userIds: z.array(uuid).max(10) }).parse(req.body);
  const id = uuid.parse(req.params.id);
  const out = await command(req, async (c, ctx) => {
    await authorize(c, req.user, 'edit', id);
    return setAssignees(c, ctx, id, userIds);
  });
  res.json({ assignees: out.result });
});

// A member takes an unowned, unassigned domino.
apiRouter.post('/dominoes/:id/claim', async (req, res) => {
  const id = uuid.parse(req.params.id);
  const out = await command(req, async (c, ctx) => {
    await authorize(c, req.user, 'work', id);
    return setAssignees(c, ctx, id, [req.user.id]);
  });
  res.json({ assignees: out.result });
});

apiRouter.get('/dominoes/:id/suggest-assignees', async (req, res) => {
  const client = await pool.connect();
  try {
    res.json({ suggestions: await suggestAssignees(client, req.user.orgId, uuid.parse(req.params.id)) });
  } finally {
    client.release();
  }
});

apiRouter.get('/insights/workload', async (req, res) => {
  const client = await pool.connect();
  try {
    res.json({ warnings: await workloadInsights(client, req.user.orgId) });
  } finally {
    client.release();
  }
});

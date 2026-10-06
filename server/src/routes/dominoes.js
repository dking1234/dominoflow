import { Router } from 'express';
import { z } from 'zod';
import { pool, tx } from '../db/pool.js';
import { createContext } from '../engine/context.js';
import * as engine from '../engine/cascade.js';
import { nextBest } from '../engine/leverage.js';
import { userRewards } from '../engine/rewards.js';
import { publish } from '../realtime.js';

export const apiRouter = Router();

/** Run an engine command in a transaction, then push its events. */
async function command(req, fn) {
  const ctx = createContext({ orgId: req.user.orgId, actorId: req.user.id });
  const result = await tx((client) => fn(client, ctx));
  publish(ctx);
  return { result, unlocked: ctx.unlocked, fell: ctx.fell, credits: ctx.credits };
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
  effortEstMin: z.number().int().positive().nullish(),
  dueAt: z.string().datetime({ offset: true }).nullish(),
  ownerId: uuid.nullish(),
  verification: verification.optional(),
});

const patchSchema = createSchema
  .omit({ parentId: true, level: true })
  .partial()
  .extend({ version: z.number().int().optional() });

// ---- dominoes
apiRouter.get('/dominoes', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT d.*, u.name AS owner_name,
       (SELECT count(*)::int FROM dominoes c WHERE c.parent_id = d.id AND c.archived_at IS NULL) AS child_count
     FROM dominoes d LEFT JOIN users u ON u.id = d.owner_id
     WHERE d.org_id = $1 AND d.archived_at IS NULL ORDER BY d.created_at`,
    [req.user.orgId],
  );
  res.json({ dominoes: rows });
});

apiRouter.post('/dominoes', async (req, res) => {
  const input = createSchema.parse(req.body);
  const out = await command(req, (c, ctx) => engine.createDomino(c, ctx, input));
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
  const out = await command(req, (c, ctx) => engine.updateDomino(c, ctx, uuid.parse(req.params.id), patch));
  res.json({ domino: out.result });
});

apiRouter.delete('/dominoes/:id', async (req, res) => {
  await command(req, (c, ctx) => engine.archiveDomino(c, ctx, uuid.parse(req.params.id)));
  res.status(204).end();
});

apiRouter.post('/dominoes/:id/start', async (req, res) => {
  const out = await command(req, (c, ctx) => engine.startDomino(c, ctx, uuid.parse(req.params.id)));
  res.json(out);
});

apiRouter.post('/dominoes/:id/executions', async (req, res) => {
  const body = z
    .object({ minutes: z.number().int().positive().optional(), evidenceUrl: z.string().url().optional() })
    .parse(req.body ?? {});
  const out = await command(req, (c, ctx) => engine.logExecution(c, ctx, uuid.parse(req.params.id), body));
  res.json(out);
});

apiRouter.post('/dominoes/:id/reopen', async (req, res) => {
  const out = await command(req, (c, ctx) => engine.reopenDomino(c, ctx, uuid.parse(req.params.id)));
  res.json(out);
});

apiRouter.post('/dominoes/:id/block', async (req, res) => {
  const out = await command(req, (c, ctx) => engine.setBlocked(c, ctx, uuid.parse(req.params.id), true));
  res.json(out);
});

apiRouter.post('/dominoes/:id/unblock', async (req, res) => {
  const out = await command(req, (c, ctx) => engine.setBlocked(c, ctx, uuid.parse(req.params.id), false));
  res.json(out);
});

apiRouter.post('/dominoes/:id/verify', async (req, res) => {
  const out = await command(req, (c, ctx) => engine.verifyDomino(c, ctx, uuid.parse(req.params.id), req.user));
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
  res.json({ edges: rows });
});

apiRouter.post('/edges', async (req, res) => {
  const input = edgeSchema.parse(req.body);
  const out = await command(req, (c, ctx) => engine.addEdge(c, ctx, input));
  res.status(201).json({ edge: out.result, unlocked: out.unlocked });
});

apiRouter.delete('/edges/:id', async (req, res) => {
  await command(req, (c, ctx) => engine.removeEdge(c, ctx, uuid.parse(req.params.id)));
  res.status(204).end();
});

// ---- me, rewards, feed, people
apiRouter.get('/me/next', async (req, res) => {
  const client = await pool.connect();
  try {
    res.json({ next: await nextBest(client, { orgId: req.user.orgId, userId: req.user.id }) });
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
    `SELECT u.id, u.name, coalesce(sum(l.points) FILTER (WHERE l.status = 'settled'), 0)::int AS points
     FROM users u LEFT JOIN reward_ledger l ON l.user_id = u.id
     WHERE u.org_id = $1 GROUP BY u.id ORDER BY points DESC LIMIT 20`,
    [req.user.orgId],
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

apiRouter.get('/users', async (req, res) => {
  const { rows } = await pool.query('SELECT id, name, email, role FROM users WHERE org_id = $1 ORDER BY name', [
    req.user.orgId,
  ]);
  res.json({ users: rows });
});

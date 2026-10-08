// Personal productivity endpoints: today, habits, focus sessions, weekly review, notifications.
import { Router } from 'express';
import { z } from 'zod';
import { pool, tx } from '../db/pool.js';
import { createContext } from '../engine/context.js';
import { renewHabits } from '../engine/cascade.js';
import { publish } from '../realtime.js';
import { habits, logFocus, MAX_PICKS, saveReflection, setPicks, today, weeklyReview } from '../engine/personal.js';

export const personalRouter = Router();
const uuid = z.string().uuid();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const who = (req) => ({ orgId: req.user.orgId, userId: req.user.id });

/** Habits finished in an earlier period stand back up before we read anything. */
async function freshHabits(req) {
  const ctx = createContext({ orgId: req.user.orgId, actorId: null });
  const renewed = await tx((c) => renewHabits(c, ctx));
  if (renewed.length) publish(ctx);
}

personalRouter.get('/today', async (req, res) => {
  await freshHabits(req);
  res.json(await today(pool, who(req)));
});

personalRouter.put('/today', async (req, res) => {
  const { dominoIds } = z.object({ dominoIds: z.array(uuid).max(MAX_PICKS * 2) }).parse(req.body);
  res.json(await tx((c) => setPicks(c, who(req), dominoIds)));
});

personalRouter.get('/habits', async (req, res) => {
  await freshHabits(req);
  res.json({ habits: await habits(pool, who(req)) });
});

personalRouter.post('/focus-sessions', async (req, res) => {
  const input = z
    .object({ dominoId: uuid.nullish(), minutes: z.number().int().min(1).max(240), completed: z.boolean().optional() })
    .parse(req.body);
  res.status(201).json(await tx((c) => logFocus(c, who(req), input)));
});

personalRouter.get('/review', async (req, res) => {
  const week = req.query.week ? day.parse(req.query.week) : null;
  res.json(await weeklyReview(pool, who(req), week));
});

personalRouter.put('/review', async (req, res) => {
  const input = z
    .object({
      weekStart: day,
      wins: z.string().max(4000).optional(),
      blockers: z.string().max(4000).optional(),
      nextFocus: z.string().max(4000).optional(),
    })
    .parse(req.body);
  res.json(await tx((c) => saveReflection(c, who(req), input)));
});

personalRouter.get('/notifications', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT n.id, n.kind, n.title, n.body, n.domino_id, n.created_at, n.read_at, d.title AS domino_title, d.state AS domino_state
     FROM notifications n LEFT JOIN dominoes d ON d.id = n.domino_id
     WHERE n.user_id = $1 AND n.org_id = $2 ORDER BY n.created_at DESC LIMIT 40`,
    [req.user.id, req.user.orgId],
  );
  const unread = (
    await pool.query('SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND org_id = $2 AND read_at IS NULL', [
      req.user.id,
      req.user.orgId,
    ])
  ).rows[0].n;
  res.json({ notifications: rows, unread });
});

personalRouter.post('/notifications/read', async (req, res) => {
  const { ids } = z.object({ ids: z.array(z.number().int()).max(200).optional() }).parse(req.body ?? {});
  await pool.query(
    `UPDATE notifications SET read_at = now()
     WHERE user_id = $1 AND org_id = $2 AND read_at IS NULL AND ($3::bigint[] IS NULL OR id = ANY($3))`,
    [req.user.id, req.user.orgId, ids ?? null],
  );
  res.status(204).end();
});

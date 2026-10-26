// Goals and the portfolio: every plan on one page (progress, forecast, risks), and goals measured by their plans.
import { Router } from 'express';
import { z } from 'zod';
import { pool, tx } from '../db/pool.js';
import { AppError } from '../engine/errors.js';
import { requireRole } from '../engine/permissions.js';
import { chanceBy, forecastOrg, summarize } from '../engine/forecast.js';

export const goalsRouter = Router();
const uuid = z.string().uuid();

/** Plans (top-level dominoes) with progress, forecast and risk, keyed by id. */
async function planFacts(c, orgId) {
  const plans = (
    await c.query(
      `SELECT d.id, d.title, d.state, d.progress, d.due_at, d.priority, d.created_at, d.fell_at, u.name AS owner_name, t.name AS team_name,
              (SELECT count(*)::int FROM domino_closure x JOIN dominoes k ON k.id = x.descendant
                 WHERE x.ancestor = d.id AND x.depth > 0 AND k.archived_at IS NULL
                   AND NOT EXISTS (SELECT 1 FROM dominoes g WHERE g.parent_id = k.id AND g.archived_at IS NULL)) AS tasks,
              (SELECT count(*)::int FROM domino_closure x JOIN dominoes k ON k.id = x.descendant
                 WHERE x.ancestor = d.id AND x.depth > 0 AND k.archived_at IS NULL AND k.state = 'fallen'
                   AND NOT EXISTS (SELECT 1 FROM dominoes g WHERE g.parent_id = k.id AND g.archived_at IS NULL)) AS done,
              (SELECT count(*)::int FROM domino_closure x JOIN dominoes k ON k.id = x.descendant
                 WHERE x.ancestor = d.id AND k.archived_at IS NULL AND k.state IN ('blocked', 'stalled')) AS stuck,
              (SELECT count(*)::int FROM alerts a JOIN domino_closure x ON x.descendant = a.domino_id
                 WHERE x.ancestor = d.id AND a.resolved_at IS NULL) AS risks,
              (SELECT max(e.created_at) FROM events e JOIN domino_closure x ON x.descendant = e.domino_id WHERE x.ancestor = d.id) AS last_activity
       FROM dominoes d LEFT JOIN users u ON u.id = d.owner_id LEFT JOIN teams t ON t.id = d.team_id
       WHERE d.org_id = $1 AND d.parent_id IS NULL AND d.archived_at IS NULL`,
      [orgId],
    )
  ).rows;
  let f = null;
  try {
    f = await forecastOrg(c, orgId);
  } catch {
    /* no forecast: still show the facts */
  }
  const out = new Map();
  for (const p of plans) {
    const s = f && f.model.byId.has(p.id) ? summarize(f.model, f.sim, p.id) : null;
    out.set(p.id, {
      ...p,
      progress: Number(p.progress),
      p50: s?.p50 ?? null,
      p90: s?.p90 ?? null,
      onTime: s?.onTime ?? null,
      health: p.state === 'fallen' ? 'done' : (s?.onTime != null && s.onTime < 0.5) || p.risks > 2 || p.stuck > 2 ? 'off_track' : (s?.onTime != null && s.onTime < 0.8) || p.risks > 0 || p.stuck > 0 ? 'at_risk' : 'on_track',
    });
  }
  return { plans: out, f };
}

goalsRouter.get('/portfolio', async (req, res) => {
  const client = await pool.connect();
  try {
    const { plans } = await planFacts(client, req.user.orgId);
    const goals = (
      await client.query('SELECT gp.domino_id, g.title FROM goal_plans gp JOIN goals g ON g.id = gp.goal_id WHERE g.org_id = $1 AND g.archived_at IS NULL', [req.user.orgId])
    ).rows;
    const list = [...plans.values()].map((p) => ({ ...p, goals: goals.filter((g) => g.domino_id === p.id).map((g) => g.title) }));
    const order = { off_track: 0, at_risk: 1, on_track: 2, done: 3 };
    list.sort((a, b) => order[a.health] - order[b.health] || (a.p50 ?? '9').localeCompare(b.p50 ?? '9'));
    const count = (h) => list.filter((p) => p.health === h).length;
    res.json({ plans: list, summary: { total: list.length, onTrack: count('on_track'), atRisk: count('at_risk'), offTrack: count('off_track'), done: count('done') } });
  } finally {
    client.release();
  }
});

goalsRouter.get('/goals', async (req, res) => {
  const client = await pool.connect();
  try {
    const goals = (
      await client.query(
        `SELECT g.*, u.name AS owner_name, coalesce(array_agg(gp.domino_id) FILTER (WHERE gp.domino_id IS NOT NULL), '{}') AS plan_ids
         FROM goals g LEFT JOIN users u ON u.id = g.owner_id LEFT JOIN goal_plans gp ON gp.goal_id = g.id
         WHERE g.org_id = $1 AND g.archived_at IS NULL GROUP BY g.id, u.name ORDER BY g.due_at NULLS LAST, g.created_at`,
        [req.user.orgId],
      )
    ).rows;
    const { plans, f } = await planFacts(client, req.user.orgId);
    const out = goals.map((g) => {
      const linked = g.plan_ids.map((id) => plans.get(id)).filter(Boolean);
      const progress = linked.length ? linked.reduce((s, p) => s + p.progress, 0) / linked.length : 0;
      // Chance every linked plan finishes by the goal date (plans treated as independent).
      let chance = null;
      if (g.due_at && f && linked.length) {
        const due = `${g.due_at.toISOString?.().slice(0, 10) ?? g.due_at}T23:59:00Z`;
        chance = linked.reduce((acc, p) => acc * (p.state === 'fallen' ? 1 : f.model.byId.has(p.id) ? chanceBy(f.model, f.sim, p.id, due) : 1), 1);
        chance = Math.round(chance * 100) / 100;
      }
      const done = linked.length > 0 && linked.every((p) => p.state === 'fallen');
      const status = done
        ? 'done'
        : !linked.length
          ? 'no_plans'
          : chance != null
            ? chance >= 0.7
              ? 'on_track'
              : chance >= 0.4
                ? 'at_risk'
                : 'off_track'
            : linked.some((p) => p.health === 'off_track')
              ? 'off_track'
              : linked.some((p) => p.health === 'at_risk')
                ? 'at_risk'
                : 'on_track';
      return {
        id: g.id,
        title: g.title,
        description: g.description,
        ownerId: g.owner_id,
        ownerName: g.owner_name,
        dueAt: g.due_at,
        progress: Math.round(progress * 100) / 100,
        chance,
        status,
        plans: linked.map((p) => ({ id: p.id, title: p.title, progress: p.progress, health: p.health, p50: p.p50, state: p.state })),
      };
    });
    res.json({ goals: out });
  } finally {
    client.release();
  }
});

const goalSchema = z.object({
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(2000).nullish(),
  ownerId: uuid.nullish(),
  dueAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  planIds: z.array(uuid).max(50).default([]),
});

async function saveGoal(c, req, id, input) {
  const who = await requireRole(c, req.user, ['admin', 'lead'], 'only admins and leads set goals');
  if (input.planIds?.length) {
    const n = (await c.query('SELECT count(*)::int AS n FROM dominoes WHERE id = ANY($1) AND org_id = $2 AND parent_id IS NULL', [input.planIds, who.orgId])).rows[0].n;
    if (n !== new Set(input.planIds).size) throw new AppError(422, 'bad_plan', 'goals link to plans (top-level) in this workspace');
  }
  if (input.ownerId && !(await c.query('SELECT 1 FROM memberships WHERE org_id = $1 AND user_id = $2', [who.orgId, input.ownerId])).rowCount) {
    throw new AppError(422, 'bad_owner', 'the owner must be in this workspace');
  }
  let goalId = id;
  if (!id) {
    goalId = (
      await c.query('INSERT INTO goals (org_id, title, description, owner_id, due_at, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id', [
        who.orgId,
        input.title,
        input.description ?? null,
        input.ownerId ?? who.id,
        input.dueAt ?? null,
        who.id,
      ])
    ).rows[0].id;
  } else {
    const r = await c.query(
      `UPDATE goals SET title = coalesce($3, title), description = CASE WHEN $4::boolean THEN $5 ELSE description END,
         owner_id = CASE WHEN $6::boolean THEN $7 ELSE owner_id END, due_at = CASE WHEN $8::boolean THEN $9::date ELSE due_at END
       WHERE id = $1 AND org_id = $2 AND archived_at IS NULL`,
      [id, who.orgId, input.title ?? null, input.description !== undefined, input.description ?? null, input.ownerId !== undefined, input.ownerId ?? null, input.dueAt !== undefined, input.dueAt ?? null],
    );
    if (!r.rowCount) throw new AppError(404, 'not_found', 'goal not found');
  }
  if (input.planIds) {
    await c.query('DELETE FROM goal_plans WHERE goal_id = $1', [goalId]);
    for (const p of new Set(input.planIds)) await c.query('INSERT INTO goal_plans (goal_id, domino_id) VALUES ($1, $2)', [goalId, p]);
  }
  return goalId;
}

goalsRouter.post('/goals', async (req, res) => {
  const input = goalSchema.parse(req.body);
  const id = await tx((c) => saveGoal(c, req, null, input));
  res.status(201).json({ id });
});

goalsRouter.patch('/goals/:id', async (req, res) => {
  const input = goalSchema.partial().parse(req.body);
  await tx((c) => saveGoal(c, req, uuid.parse(req.params.id), input));
  res.json({ ok: true });
});

goalsRouter.delete('/goals/:id', async (req, res) => {
  await tx(async (c) => {
    const who = await requireRole(c, req.user, ['admin', 'lead'], 'only admins and leads set goals');
    await c.query('UPDATE goals SET archived_at = now() WHERE id = $1 AND org_id = $2', [uuid.parse(req.params.id), who.orgId]);
  });
  res.status(204).end();
});

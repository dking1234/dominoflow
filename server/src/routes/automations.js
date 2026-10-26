// Workspace rules (admins and leads): list, create, change, switch off, delete.
import { Router } from 'express';
import { z } from 'zod';
import { pool, tx } from '../db/pool.js';
import { AppError } from '../engine/errors.js';
import { requireRole } from '../engine/permissions.js';
import { TRIGGERS } from '../engine/automations.js';

export const automationsRouter = Router();
const uuid = z.string().uuid();
const PRIORITY = z.enum(['urgent', 'high', 'normal', 'low']);
const action = z.discriminatedUnion('type', [
  z.object({ type: z.literal('assign'), userIds: z.array(uuid).min(1).max(10) }),
  z.object({ type: z.literal('set_priority'), priority: PRIORITY }),
  z.object({ type: z.literal('set_due'), days: z.number().int().min(0).max(365) }),
  z.object({ type: z.literal('set_stage'), stage: z.string().trim().min(1).max(30) }),
  z.object({ type: z.literal('notify'), to: z.enum(['owner', 'assignees', 'leads', 'person']), userId: uuid.nullish(), message: z.string().trim().max(200).nullish() }),
  z.object({ type: z.literal('comment'), text: z.string().trim().min(1).max(500) }),
  z.object({ type: z.literal('add_task'), title: z.string().trim().min(1).max(200) }),
]);
const ruleSchema = z.object({
  name: z.string().trim().min(1).max(120),
  trigger: z.enum(Object.keys(TRIGGERS)),
  planId: uuid.nullish(),
  conditions: z
    .object({
      levels: z.array(z.enum(['objective', 'project', 'task', 'action'])).max(4).optional(),
      priorities: z.array(PRIORITY).max(4).optional(),
      titleContains: z.string().trim().max(80).optional(),
    })
    .default({}),
  actions: z.array(action).min(1).max(8),
  enabled: z.boolean().optional(),
});

const manager = (c, req) => requireRole(c, req.user, ['admin', 'lead'], 'only admins and leads manage rules');
const out = (r) => ({
  id: r.id,
  name: r.name,
  trigger: r.trigger,
  planId: r.plan_id,
  planTitle: r.plan_title ?? null,
  conditions: r.conditions,
  actions: r.actions,
  enabled: r.enabled,
  runCount: r.run_count,
  lastRunAt: r.last_run_at,
  lastError: r.last_error,
  createdAt: r.created_at,
});

automationsRouter.get('/automations', async (req, res) => {
  const client = await pool.connect();
  try {
    await manager(client, req);
    const { rows } = await client.query(
      `SELECT r.*, d.title AS plan_title FROM automation_rules r LEFT JOIN dominoes d ON d.id = r.plan_id
       WHERE r.org_id = $1 ORDER BY r.created_at`,
      [req.user.orgId],
    );
    res.json({ rules: rows.map(out), triggers: Object.entries(TRIGGERS).map(([key, t]) => ({ key, label: t.label })) });
  } finally {
    client.release();
  }
});

async function checkRefs(c, orgId, input) {
  if (input.planId) {
    const p = await c.query('SELECT 1 FROM dominoes WHERE id = $1 AND org_id = $2', [input.planId, orgId]);
    if (!p.rowCount) throw new AppError(422, 'bad_plan', 'that plan is not in this workspace');
  }
  const people = input.actions.flatMap((a) => (a.type === 'assign' ? a.userIds : a.type === 'notify' && a.userId ? [a.userId] : []));
  if (people.length) {
    const n = (await c.query('SELECT count(*)::int AS n FROM memberships WHERE org_id = $1 AND user_id = ANY($2)', [orgId, people])).rows[0].n;
    if (n !== new Set(people).size) throw new AppError(422, 'bad_person', 'everyone in a rule must belong to this workspace');
  }
}

automationsRouter.post('/automations', async (req, res) => {
  const input = ruleSchema.parse(req.body);
  const rule = await tx(async (c) => {
    const who = await manager(c, req);
    await checkRefs(c, who.orgId, input);
    return (
      await c.query(
        `INSERT INTO automation_rules (org_id, plan_id, name, trigger, conditions, actions, enabled, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
        [who.orgId, input.planId ?? null, input.name, input.trigger, input.conditions, JSON.stringify(input.actions), input.enabled ?? true, who.id],
      )
    ).rows[0];
  });
  res.status(201).json({ rule: out(rule) });
});

automationsRouter.patch('/automations/:id', async (req, res) => {
  const id = uuid.parse(req.params.id);
  const input = ruleSchema.partial().parse(req.body);
  const rule = await tx(async (c) => {
    const who = await manager(c, req);
    const cur = (await c.query('SELECT * FROM automation_rules WHERE id = $1 AND org_id = $2', [id, who.orgId])).rows[0];
    if (!cur) throw new AppError(404, 'not_found', 'rule not found');
    const next = {
      name: input.name ?? cur.name,
      trigger: input.trigger ?? cur.trigger,
      planId: input.planId === undefined ? cur.plan_id : input.planId,
      conditions: input.conditions ?? cur.conditions,
      actions: input.actions ?? cur.actions,
      enabled: input.enabled ?? cur.enabled,
    };
    await checkRefs(c, who.orgId, next);
    return (
      await c.query(
        `UPDATE automation_rules SET name = $2, trigger = $3, plan_id = $4, conditions = $5, actions = $6, enabled = $7 WHERE id = $1 RETURNING *`,
        [id, next.name, next.trigger, next.planId, next.conditions, JSON.stringify(next.actions), next.enabled],
      )
    ).rows[0];
  });
  res.json({ rule: out(rule) });
});

automationsRouter.delete('/automations/:id', async (req, res) => {
  await tx(async (c) => {
    const who = await manager(c, req);
    await c.query('DELETE FROM automation_rules WHERE id = $1 AND org_id = $2', [uuid.parse(req.params.id), who.orgId]);
  });
  res.status(204).end();
});

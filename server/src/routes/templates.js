// Templates (save a plan, start from one) and plan docs (a page of notes on every plan).
import { Router } from 'express';
import { z } from 'zod';
import { pool, tx } from '../db/pool.js';
import { AppError } from '../engine/errors.js';
import { authorize, requireRole } from '../engine/permissions.js';
import { createContext, addEvent } from '../engine/context.js';
import { BUILTIN, builtinList, captureTree, instantiate } from '../engine/templates.js';
import { publish } from '../realtime.js';

export const templatesRouter = Router();
const uuid = z.string().uuid();

templatesRouter.get('/templates', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT t.id, t.name, t.description, t.task_count, t.created_at, u.name AS created_by_name
     FROM plan_templates t LEFT JOIN users u ON u.id = t.created_by WHERE t.org_id = $1 ORDER BY t.created_at DESC`,
    [req.user.orgId],
  );
  res.json({ templates: [...rows.map((r) => ({ id: r.id, name: r.name, description: r.description, taskCount: r.task_count, createdBy: r.created_by_name, builtin: false })), ...builtinList()] });
});

// Save a plan as a template (anyone who can edit it).
templatesRouter.post('/templates', async (req, res) => {
  const input = z.object({ fromId: uuid, name: z.string().trim().min(1).max(120).optional(), description: z.string().trim().max(500).nullish() }).parse(req.body);
  const row = await tx(async (c) => {
    await authorize(c, req.user, 'edit', input.fromId);
    const t = await captureTree(c, req.user.orgId, input.fromId);
    return (
      await c.query('INSERT INTO plan_templates (org_id, name, description, tree, task_count, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, name, task_count', [
        req.user.orgId,
        input.name || t.title,
        input.description ?? null,
        JSON.stringify(t.tree),
        t.taskCount,
        req.user.id,
      ])
    ).rows[0];
  });
  res.status(201).json({ template: { id: row.id, name: row.name, taskCount: row.task_count } });
});

// Start a new plan from a template.
templatesRouter.post('/templates/:id/use', async (req, res) => {
  const input = z.object({ title: z.string().trim().max(200).optional(), start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(req.body ?? {});
  const id = req.params.id;
  const ctx = createContext({ orgId: req.user.orgId, actorId: req.user.id });
  const rootId = await tx(async (c) => {
    await authorize(c, req.user, 'create');
    const builtin = BUILTIN.find((t) => t.id === id);
    let tree = builtin?.tree;
    if (!tree) {
      tree = (await c.query('SELECT tree FROM plan_templates WHERE id = $1 AND org_id = $2', [uuid.parse(id), req.user.orgId])).rows[0]?.tree;
      if (!tree) throw new AppError(404, 'not_found', 'template not found');
    }
    return instantiate(c, ctx, tree, { title: input.title || undefined, start: input.start ? `${input.start}T00:00:00` : new Date() });
  });
  publish(ctx);
  res.status(201).json({ id: rootId, fell: ctx.fell, unlocked: ctx.unlocked });
});

templatesRouter.delete('/templates/:id', async (req, res) => {
  await tx(async (c) => {
    const t = (await c.query('SELECT created_by FROM plan_templates WHERE id = $1 AND org_id = $2', [uuid.parse(req.params.id), req.user.orgId])).rows[0];
    if (!t) return;
    if (t.created_by !== req.user.id) await requireRole(c, req.user, ['admin', 'lead'], 'only its creator, admins and leads can delete a template');
    await c.query('DELETE FROM plan_templates WHERE id = $1', [uuid.parse(req.params.id)]);
  });
  res.status(204).end();
});

// ---- plan docs: a page of notes, specs or meeting notes on a plan (or any domino)
templatesRouter.get('/dominoes/:id/doc', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT d.doc, d.doc_updated_at, u.name AS doc_updated_by FROM dominoes d LEFT JOIN users u ON u.id = d.doc_updated_by
     WHERE d.id = $1 AND d.org_id = $2 AND d.archived_at IS NULL`,
    [uuid.parse(req.params.id), req.user.orgId],
  );
  if (!rows[0]) throw new AppError(404, 'not_found', 'not found');
  res.json({ doc: rows[0].doc ?? '', updatedAt: rows[0].doc_updated_at, updatedBy: rows[0].doc_updated_by });
});

templatesRouter.put('/dominoes/:id/doc', async (req, res) => {
  const id = uuid.parse(req.params.id);
  const { doc, baseUpdatedAt } = z.object({ doc: z.string().max(100_000), baseUpdatedAt: z.string().nullish() }).parse(req.body);
  const ctx = createContext({ orgId: req.user.orgId, actorId: req.user.id });
  const out = await tx(async (c) => {
    await authorize(c, req.user, 'work', id);
    const cur = (await c.query('SELECT doc_updated_at FROM dominoes WHERE id = $1 FOR UPDATE', [id])).rows[0];
    // Someone else saved since this person opened it: don't overwrite their words.
    if (baseUpdatedAt !== undefined && cur.doc_updated_at && (!baseUpdatedAt || new Date(baseUpdatedAt).getTime() !== new Date(cur.doc_updated_at).getTime())) {
      throw new AppError(409, 'doc_conflict', 'someone else changed this doc since you opened it; copy your text, reload and add it again');
    }
    const r = (await c.query('UPDATE dominoes SET doc = $2, doc_updated_at = now(), doc_updated_by = $3 WHERE id = $1 RETURNING doc_updated_at', [id, doc, req.user.id])).rows[0];
    await addEvent(c, ctx, 'domino.doc', id, {});
    return r;
  });
  publish(ctx);
  res.json({ ok: true, updatedAt: out.doc_updated_at });
});

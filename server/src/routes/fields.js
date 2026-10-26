// Custom fields and stages (Jira-style): admins define them; people on a task fill them in.
import { Router } from 'express';
import { z } from 'zod';
import { pool, tx } from '../db/pool.js';
import { AppError } from '../engine/errors.js';
import { authorize, requireRole } from '../engine/permissions.js';
import { addEvent, createContext } from '../engine/context.js';
import { publish } from '../realtime.js';

export const fieldsRouter = Router();
const uuid = z.string().uuid();
const TYPES = ['text', 'number', 'choice', 'date', 'person', 'checkbox'];
const admin = (c, req) => requireRole(c, req.user, ['admin'], 'only admins set up fields and stages');

fieldsRouter.get('/fields', async (req, res) => {
  const [f, o] = await Promise.all([
    pool.query('SELECT id, name, type, options, position FROM custom_fields WHERE org_id = $1 ORDER BY position, created_at', [req.user.orgId]),
    pool.query('SELECT stages FROM orgs WHERE id = $1', [req.user.orgId]),
  ]);
  res.json({ fields: f.rows, stages: o.rows[0]?.stages ?? [] });
});

const fieldSchema = z.object({
  name: z.string().trim().min(1).max(40),
  type: z.enum(TYPES),
  options: z.array(z.string().trim().min(1).max(40)).max(30).optional(),
});

fieldsRouter.post('/fields', async (req, res) => {
  const input = fieldSchema.parse(req.body);
  if (input.type === 'choice' && !input.options?.length) throw new AppError(422, 'options', 'a choice field needs at least one option');
  const row = await tx(async (c) => {
    const who = await admin(c, req);
    const n = (await c.query('SELECT count(*)::int AS n FROM custom_fields WHERE org_id = $1', [who.orgId])).rows[0].n;
    if (n >= 20) throw new AppError(409, 'too_many', 'a workspace can have up to 20 fields');
    try {
      return (
        await c.query('INSERT INTO custom_fields (org_id, name, type, options, position) VALUES ($1, $2, $3, $4, $5) RETURNING id, name, type, options, position', [
          who.orgId,
          input.name,
          input.type,
          input.type === 'choice' ? [...new Set(input.options)] : [],
          n,
        ])
      ).rows[0];
    } catch (err) {
      if (err.code === '23505') throw new AppError(409, 'exists', 'a field with that name exists');
      throw err;
    }
  });
  res.status(201).json({ field: row });
});

fieldsRouter.patch('/fields/:id', async (req, res) => {
  const input = fieldSchema.partial().omit({ type: true }).parse(req.body);
  const row = await tx(async (c) => {
    const who = await admin(c, req);
    const r = (
      await c.query('UPDATE custom_fields SET name = coalesce($3, name), options = coalesce($4, options) WHERE id = $1 AND org_id = $2 RETURNING id, name, type, options, position', [
        uuid.parse(req.params.id),
        who.orgId,
        input.name ?? null,
        input.options ? [...new Set(input.options)] : null,
      ])
    ).rows[0];
    if (!r) throw new AppError(404, 'not_found', 'field not found');
    return r;
  });
  res.json({ field: row });
});

fieldsRouter.delete('/fields/:id', async (req, res) => {
  await tx(async (c) => {
    const who = await admin(c, req);
    await c.query('DELETE FROM custom_fields WHERE id = $1 AND org_id = $2', [uuid.parse(req.params.id), who.orgId]);
  });
  res.status(204).end();
});

fieldsRouter.put('/stages', async (req, res) => {
  const { stages } = z.object({ stages: z.array(z.string().trim().min(1).max(30)).max(8) }).parse(req.body);
  const clean = [...new Set(stages)].filter((s) => !/^(done|finished)$/i.test(s));
  await tx(async (c) => {
    const who = await admin(c, req);
    await c.query('UPDATE orgs SET stages = $2 WHERE id = $1', [who.orgId, clean]);
    await c.query('UPDATE dominoes SET stage = NULL WHERE org_id = $1 AND stage IS NOT NULL AND NOT (stage = ANY($2))', [who.orgId, clean]);
  });
  res.json({ stages: clean });
});

/** Check one value against its field's type. */
function cleanValue(f, v, memberIds) {
  if (v === null || v === '') return null;
  switch (f.type) {
    case 'text':
      return String(v).slice(0, 500);
    case 'number': {
      const n = Number(v);
      if (!Number.isFinite(n)) throw new AppError(422, 'bad_value', `${f.name} must be a number`);
      return n;
    }
    case 'choice':
      if (!f.options.includes(v)) throw new AppError(422, 'bad_value', `${f.name} must be one of: ${f.options.join(', ')}`);
      return v;
    case 'date':
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw new AppError(422, 'bad_value', `${f.name} must be a date`);
      return String(v);
    case 'person':
      if (!memberIds.has(v)) throw new AppError(422, 'bad_value', `${f.name} must be someone in this workspace`);
      return v;
    case 'checkbox':
      return Boolean(v);
    default:
      return null;
  }
}

// Fill in fields on a task (anyone who may work on it). Body: { values: { [fieldId]: value | null } }
fieldsRouter.put('/dominoes/:id/fields', async (req, res) => {
  const id = uuid.parse(req.params.id);
  const { values } = z.object({ values: z.record(z.string().uuid(), z.any()) }).parse(req.body);
  const ctx = createContext({ orgId: req.user.orgId, actorId: req.user.id });
  const out = await tx(async (c) => {
    await authorize(c, req.user, 'work', id);
    const fields = new Map((await c.query('SELECT * FROM custom_fields WHERE org_id = $1', [req.user.orgId])).rows.map((f) => [f.id, f]));
    const members = new Set((await c.query('SELECT user_id FROM memberships WHERE org_id = $1', [req.user.orgId])).rows.map((r) => r.user_id));
    for (const [fid, raw] of Object.entries(values)) {
      const f = fields.get(fid);
      if (!f) throw new AppError(422, 'bad_field', 'unknown field');
      const v = cleanValue(f, raw, members);
      if (v === null) await c.query('DELETE FROM domino_field_values WHERE domino_id = $1 AND field_id = $2', [id, fid]);
      else
        await c.query(
          `INSERT INTO domino_field_values (domino_id, field_id, value) VALUES ($1, $2, $3)
           ON CONFLICT (domino_id, field_id) DO UPDATE SET value = $3, updated_at = now()`,
          [id, fid, JSON.stringify(v)],
        );
    }
    await addEvent(c, ctx, 'domino.updated', id, { fields: Object.keys(values).length });
    return (await c.query('SELECT coalesce(json_object_agg(field_id, value), \'{}\') AS v FROM domino_field_values WHERE domino_id = $1', [id])).rows[0].v;
  });
  publish(ctx);
  res.json({ fields: out });
});

// Move a task to a stage (or clear it). Only for unfinished tasks.
fieldsRouter.put('/dominoes/:id/stage', async (req, res) => {
  const id = uuid.parse(req.params.id);
  const { stage } = z.object({ stage: z.string().trim().max(30).nullable() }).parse(req.body);
  const ctx = createContext({ orgId: req.user.orgId, actorId: req.user.id });
  await tx(async (c) => {
    await authorize(c, req.user, 'work', id);
    if (stage) {
      const ok = (await c.query('SELECT $2 = ANY(stages) AS ok FROM orgs WHERE id = $1', [req.user.orgId, stage])).rows[0]?.ok;
      if (!ok) throw new AppError(422, 'bad_stage', 'that stage is not set up in this workspace');
    }
    await c.query("UPDATE dominoes SET stage = $2, version = version + 1 WHERE id = $1 AND state <> 'fallen'", [id, stage]);
    await addEvent(c, ctx, 'domino.stage', id, { stage });
  });
  publish(ctx);
  res.json({ stage });
});

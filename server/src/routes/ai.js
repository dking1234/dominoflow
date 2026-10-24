import { Router } from 'express';
import { z } from 'zod';
import { pool, tx } from '../db/pool.js';
import { AppError, notFound } from '../engine/errors.js';
import { createContext } from '../engine/context.js';
import { scanOrg, openAlerts } from '../engine/risk.js';
import { aiHealth } from '../ai/provider.js';
import { decompose, normalizeDraft, keptRatio, materialize, flatten, blankDraft, revise } from '../ai/decomposer.js';
import { publish } from '../realtime.js';
import { requireRole } from '../engine/permissions.js';

export const aiRouter = Router();

// Simple per-user limit on AI calls (10 per minute).
const hits = new Map();
function rateLimit(userId, max = 10, windowMs = 60_000) {
  const now = Date.now();
  const recent = (hits.get(userId) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= max) throw new AppError(429, 'rate_limited', 'too many AI requests, try again in a minute');
  recent.push(now);
  hits.set(userId, recent);
}

async function withRole(req) {
  const client = await pool.connect();
  try {
    await requireRole(client, req.user, ['admin', 'lead', 'member'], 'viewers have read-only access');
  } finally {
    client.release();
  }
}

const isoDate = z.string().datetime({ offset: true }).nullish();

aiRouter.get('/ai/status', async (_req, res) => res.json(await aiHealth()));

aiRouter.post('/ai/decompose', async (req, res) => {
  const input = z
    .object({
      objective: z.string().min(3).max(500),
      dueAt: isoDate,
      context: z.string().max(4000).nullish(),
    })
    .parse(req.body);
  await withRole(req);
  rateLimit(req.user.id);
  res.status(201).json(await createPlanDraft(req.user, input));
});

/** Draft a plan with the model (or the template) and store it. Shared with the chat. */
export async function createPlanDraft(user, input) {
  const out = await decompose(input);
  const { rows } = await pool.query(
    `INSERT INTO ai_drafts (org_id, user_id, objective, provider, model, draft, due_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, created_at`,
    [user.orgId, user.id, input.objective, out.provider, out.model, JSON.stringify(out.draft), input.dueAt ?? null],
  );
  return { draftId: rows[0].id, provider: out.provider, model: out.model, draft: out.draft, size: flatten(out.draft).length };
}

/** Revise a stored draft by instruction and save it. Shared with the chat. */
export async function revisePlanDraft(user, draftId, { instruction, draft }) {
  const row = (await pool.query("SELECT * FROM ai_drafts WHERE id = $1 AND org_id = $2 AND status = 'draft'", [draftId, user.orgId])).rows[0];
  if (!row) throw new AppError(404, 'not_found', 'that plan draft is no longer open');
  const out = await revise({ draft: draft ?? row.draft, instruction, dueAt: row.due_at });
  await pool.query(
    `UPDATE ai_drafts SET draft = $2, revisions = revisions + 1, instructions = instructions || $3::jsonb, updated_at = now() WHERE id = $1`,
    [draftId, JSON.stringify(out.draft), JSON.stringify([{ instruction, by: out.by, at: new Date().toISOString() }])],
  );
  return { draftId, provider: row.provider, model: row.model, draft: out.draft, size: flatten(out.draft).length, by: out.by, note: out.note ?? null, moved: out.moved ?? [] };
}

const draftView = (row) => ({
  draftId: row.id,
  provider: row.provider,
  model: row.model,
  objective: row.objective,
  dueAt: row.due_at,
  draft: normalizeDraft(row.draft),
  revisions: row.revisions,
  instructions: row.instructions,
  size: flatten(normalizeDraft(row.draft)).length,
});

// Start a plan by hand (no AI): the objective, and one project per line of context.
aiRouter.post('/ai/drafts', async (req, res) => {
  const input = z.object({ objective: z.string().trim().min(3).max(500), dueAt: isoDate, context: z.string().max(4000).nullish() }).parse(req.body);
  await withRole(req);
  const draft = blankDraft(input);
  const { rows } = await pool.query(
    `INSERT INTO ai_drafts (org_id, user_id, objective, provider, model, draft, due_at) VALUES ($1, $2, $3, 'manual', 'by hand', $4, $5) RETURNING *`,
    [req.user.orgId, req.user.id, input.objective, JSON.stringify(draft), input.dueAt ?? null],
  );
  res.status(201).json(draftView(rows[0]));
});

aiRouter.get('/ai/drafts/:id', async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const row = (await pool.query('SELECT * FROM ai_drafts WHERE id = $1 AND org_id = $2', [id, req.user.orgId])).rows[0];
  if (!row) throw notFound('draft');
  res.json({ ...draftView(row), status: row.status, rootId: row.root_id });
});

// Save hand edits while the plan is still a draft (the planner and the chat then show the same plan).
aiRouter.put('/ai/drafts/:id', async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const body = z.object({ draft: z.any() }).parse(req.body);
  await withRole(req);
  const draft = normalizeDraft(body.draft);
  const { rows } = await pool.query(
    "UPDATE ai_drafts SET draft = $3, updated_at = now() WHERE id = $1 AND org_id = $2 AND status = 'draft' RETURNING *",
    [id, req.user.orgId, JSON.stringify(draft)],
  );
  if (!rows[0]) throw new AppError(409, 'draft_closed', 'that plan draft is no longer open');
  res.json(draftView(rows[0]));
});

// Change the plan in words: "add a testing phase", "remove marketing", "make it fit 3 weeks".
aiRouter.post('/ai/drafts/:id/revise', async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const body = z.object({ instruction: z.string().trim().min(2).max(1000), draft: z.any().optional() }).parse(req.body);
  await withRole(req);
  rateLimit(req.user.id);
  res.json(await revisePlanDraft(req.user, id, body));
});

async function loadDraft(client, req) {
  const id = z.string().uuid().parse(req.params.id);
  const { rows } = await client.query('SELECT * FROM ai_drafts WHERE id = $1 AND org_id = $2 FOR UPDATE', [
    id,
    req.user.orgId,
  ]);
  if (!rows[0]) throw notFound('draft');
  if (rows[0].status !== 'draft') throw new AppError(409, 'draft_closed', `draft was already ${rows[0].status}`);
  return rows[0];
}

aiRouter.post('/ai/drafts/:id/accept', async (req, res) => {
  const body = z.object({ draft: z.any().optional(), dueAt: isoDate, teamId: z.string().uuid().nullish() }).parse(req.body ?? {});
  const ctx = createContext({ orgId: req.user.orgId, actorId: req.user.id });
  const result = await tx(async (client) => {
    await requireRole(client, req.user, ['admin', 'lead', 'member'], 'viewers have read-only access');
    const row = await loadDraft(client, req);
    const original = normalizeDraft(row.draft);
    const edited = body.draft ? normalizeDraft(body.draft) : original;
    const made = await materialize(client, ctx, edited, { dueAt: body.dueAt ?? row.due_at ?? undefined, teamId: body.teamId ?? undefined });
    const kept = keptRatio(original, edited);
    await client.query(
      "UPDATE ai_drafts SET status = 'accepted', decided_at = now(), kept_ratio = $2, root_id = $3, draft = $4 WHERE id = $1",
      [row.id, kept, made.rootId, JSON.stringify(edited)],
    );
    return { ...made, keptRatio: kept };
  });
  publish(ctx);
  res.status(201).json(result);
});

aiRouter.post('/ai/drafts/:id/discard', async (req, res) => {
  await tx(async (client) => {
    const row = await loadDraft(client, req);
    await client.query("UPDATE ai_drafts SET status = 'discarded', decided_at = now() WHERE id = $1", [row.id]);
  });
  res.status(204).end();
});

// Phase 2 exit gate: share of AI drafts accepted (spec section 9 roadmap).
aiRouter.get('/ai/stats', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS drafts,
            count(*) FILTER (WHERE status = 'accepted')::int AS accepted,
            count(*) FILTER (WHERE status = 'discarded')::int AS discarded,
            avg(kept_ratio) FILTER (WHERE status = 'accepted') AS avg_kept
     FROM ai_drafts WHERE org_id = $1 AND provider NOT IN ('none', 'manual')`,
    [req.user.orgId],
  );
  const r = rows[0];
  const decided = r.accepted + r.discarded;
  res.json({
    drafts: r.drafts,
    accepted: r.accepted,
    discarded: r.discarded,
    acceptanceRate: decided ? r.accepted / decided : null,
    avgKept: r.avg_kept === null ? null : Number(r.avg_kept),
    target: 0.6,
  });
});

// ---- risks
aiRouter.get('/risks', async (req, res) => {
  res.json({ alerts: await openAlerts(req.user.orgId) });
});

aiRouter.post('/risks/scan', async (req, res) => {
  const ctx = createContext({ orgId: req.user.orgId, actorId: null });
  const result = await tx((client) => scanOrg(client, ctx));
  publish(ctx);
  res.json({ ...result, alerts: await openAlerts(req.user.orgId) });
});

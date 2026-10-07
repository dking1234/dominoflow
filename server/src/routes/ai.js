import { Router } from 'express';
import { z } from 'zod';
import { pool, tx } from '../db/pool.js';
import { AppError, notFound } from '../engine/errors.js';
import { createContext } from '../engine/context.js';
import { scanOrg, openAlerts } from '../engine/risk.js';
import { aiStatus } from '../ai/provider.js';
import { decompose, normalizeDraft, keptRatio, materialize, flatten } from '../ai/decomposer.js';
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

aiRouter.get('/ai/status', (_req, res) => res.json(aiStatus()));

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
  const out = await decompose(input);
  const { rows } = await pool.query(
    `INSERT INTO ai_drafts (org_id, user_id, objective, provider, model, draft)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, created_at`,
    [req.user.orgId, req.user.id, input.objective, out.provider, out.model, JSON.stringify(out.draft)],
  );
  res.status(201).json({
    draftId: rows[0].id,
    provider: out.provider,
    model: out.model,
    draft: out.draft,
    size: flatten(out.draft).length,
  });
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
    const made = await materialize(client, ctx, edited, { dueAt: body.dueAt ?? undefined, teamId: body.teamId ?? undefined });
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
     FROM ai_drafts WHERE org_id = $1 AND provider <> 'none'`,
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

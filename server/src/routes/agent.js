// Chief of staff: see suggestions, approve or dismiss them, run a check now. Admins and leads only.
import { Router } from 'express';
import { z } from 'zod';
import { pool, tx } from '../db/pool.js';
import { createContext } from '../engine/context.js';
import { requireRole } from '../engine/permissions.js';
import { publish } from '../realtime.js';
import { agentOverview, applyProposal, dismissProposal, runAgent } from '../agent/index.js';

export const agentRouter = Router();

async function leadsOnly(req) {
  const client = await pool.connect();
  try {
    return await requireRole(client, req.user, ['admin', 'lead'], 'the chief of staff is for admins and leads');
  } finally {
    client.release();
  }
}

const shape = (p) => ({
  id: Number(p.id),
  kind: p.kind,
  status: p.status,
  priority: p.priority,
  title: p.title,
  reason: p.reason,
  message: p.message,
  evidence: p.evidence,
  payload: p.payload,
  dominoId: p.domino_id,
  dominoTitle: p.domino_title ?? null,
  dominoState: p.domino_state ?? null,
  targetUserId: p.target_user_id,
  targetName: p.target_name ?? null,
  createdAt: p.created_at,
  decidedAt: p.decided_at,
  result: p.result,
});
const runShape = (r) => r && { id: Number(r.id), at: r.finished_at, mode: r.mode, briefing: r.briefing, counts: r.counts, error: r.error };

agentRouter.get('/agent', async (req, res) => {
  await leadsOnly(req);
  const o = await agentOverview(req.user.orgId);
  res.json({ proposals: o.proposals.map(shape), run: runShape(o.run) });
});

agentRouter.post('/agent/run', async (req, res) => {
  await leadsOnly(req);
  const r = await runAgent(req.user.orgId, { notifyLeads: false });
  const o = await agentOverview(req.user.orgId);
  res.json({ result: { new: r.new, expired: r.expired, proposals: r.proposals, mode: r.mode }, proposals: o.proposals.map(shape), run: runShape(o.run) });
});

const idParam = (req) => z.coerce.number().int().positive().parse(req.params.id);

agentRouter.post('/agent/proposals/:id/apply', async (req, res) => {
  await leadsOnly(req);
  const edits = z
    .object({ message: z.string().trim().max(500).optional(), dueAt: z.string().datetime({ offset: true }).optional(), userId: z.string().uuid().optional() })
    .parse(req.body ?? {});
  const ctx = createContext({ orgId: req.user.orgId, actorId: req.user.id });
  const p = await tx((c) => applyProposal(c, ctx, idParam(req), edits));
  publish(ctx);
  res.json({ proposal: shape(p) });
});

agentRouter.post('/agent/proposals/:id/dismiss', async (req, res) => {
  await leadsOnly(req);
  const client = await pool.connect();
  try {
    res.json({ proposal: shape(await dismissProposal(client, req.user.orgId, req.user.id, idParam(req))) });
  } finally {
    client.release();
  }
});


// Daily recap and meeting notes → tasks.
import { Router } from 'express';
import { z } from 'zod';
import { pool, tx } from '../db/pool.js';
import { AppError } from '../engine/errors.js';
import { authorize } from '../engine/permissions.js';
import { createContext } from '../engine/context.js';
import { createDomino } from '../engine/cascade.js';
import { setAssignees } from '../engine/assign.js';
import { publish } from '../realtime.js';
import { recapFacts, writeRecap, extractActions, aiOn } from '../engine/recap.js';

export const recapRouter = Router();
const uuid = z.string().uuid();

// AI summaries are cached for a while so opening the page again is instant and cheap.
const cache = new Map();
const TTL = 30 * 60_000;
const hits = new Map();
function rateLimit(userId, max = 6) {
  const now = Date.now();
  const recent = (hits.get(userId) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= max) throw new AppError(429, 'rate_limited', 'too many AI requests, try again in a minute');
  recent.push(now);
  hits.set(userId, recent);
}

recapRouter.get('/recap', async (req, res) => {
  const scope = req.query.scope === 'me' ? 'me' : 'workspace';
  const hours = Math.min(Math.max(Number(req.query.hours) || 24, 1), 24 * 14);
  const useAi = req.query.ai === '1';
  const facts = await recapFacts(pool, { orgId: req.user.orgId, userId: req.user.id, scope, hours });
  const key = `${req.user.id}:${req.user.orgId}:${scope}:${hours}`;
  let out;
  const hit = cache.get(key);
  if (useAi && hit && Date.now() - hit.at < TTL && req.query.fresh !== '1') out = hit.out;
  else {
    if (useAi && aiOn()) rateLimit(req.user.id);
    out = await writeRecap(facts, { useAi });
    if (useAi && out.by === 'ai') cache.set(key, { at: Date.now(), out });
  }
  res.json({ ...facts, text: out.text, by: out.by, aiAvailable: aiOn() });
});

async function people(orgId) {
  const { rows } = await pool.query(
    "SELECT u.id, u.name FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = $1 AND m.role NOT IN ('viewer', 'guest') AND u.deleted_at IS NULL ORDER BY u.name",
    [orgId],
  );
  return rows;
}

// Read meeting notes and suggest action items (nothing is created yet).
recapRouter.post('/notes/actions', async (req, res) => {
  const input = z.object({ text: z.string().trim().min(3).max(20000), ai: z.boolean().default(true) }).parse(req.body);
  const client = await pool.connect();
  try {
    await authorize(client, req.user, 'create');
  } finally {
    client.release();
  }
  if (input.ai && aiOn()) rateLimit(req.user.id);
  const ppl = await people(req.user.orgId);
  const out = await extractActions(input.text, ppl, { useAi: input.ai });
  res.json({ ...out, people: ppl, aiAvailable: aiOn() });
});

// Create the confirmed action items as tasks, under a plan or as a new plan; optionally keep the notes on the plan's doc.
recapRouter.post('/notes/tasks', async (req, res) => {
  const input = z
    .object({
      parentId: uuid.nullish(),
      newPlanTitle: z.string().trim().min(1).max(200).nullish(),
      notes: z.string().max(20000).nullish(),
      saveNotes: z.boolean().default(false),
      items: z
        .array(z.object({ title: z.string().trim().min(1).max(200), ownerId: uuid.nullish(), dueAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish() }))
        .min(1)
        .max(40),
    })
    .parse(req.body);
  if (!input.parentId && !input.newPlanTitle) throw new AppError(422, 'no_parent', 'pick a plan or name a new one');
  const ctx = createContext({ orgId: req.user.orgId, actorId: req.user.id });
  const out = await tx(async (c) => {
    let parentId = input.parentId;
    if (parentId) await authorize(c, req.user, 'work', parentId);
    else {
      await authorize(c, req.user, 'create');
      parentId = (await createDomino(c, ctx, { title: input.newPlanTitle })).id;
    }
    const ids = [];
    for (const it of input.items) {
      const d = await createDomino(c, ctx, {
        parentId,
        title: it.title,
        dueAt: it.dueAt ? `${it.dueAt}T17:00:00Z` : null,
      });
      if (it.ownerId && it.ownerId !== req.user.id) await setAssignees(c, ctx, d.id, [it.ownerId]);
      ids.push(d.id);
    }
    if (input.saveNotes && input.notes?.trim()) {
      const stamp = new Date().toISOString().slice(0, 10);
      await c.query(
        `UPDATE dominoes SET doc = left(coalesce(nullif(doc, '') || E'\\n\\n---\\n\\n', '') || $2, 100000), doc_updated_at = now(), doc_updated_by = $3 WHERE id = $1`,
        [parentId, `## Meeting notes, ${stamp}\n\n${input.notes.trim()}`, req.user.id],
      );
    }
    return { parentId, ids };
  });
  publish(ctx);
  res.status(201).json({ ...out, created: out.ids.length });
});

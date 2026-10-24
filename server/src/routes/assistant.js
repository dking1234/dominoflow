// The assistant chat: GET the conversation, POST a message, mark proposed actions done, clear.
import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { AppError, notFound } from '../engine/errors.js';
import { aiStatus } from '../ai/provider.js';
import { answer, snapshot } from '../ai/assistant.js';
import { recall } from '../brain/index.js';

export const assistantRouter = Router();

const hits = new Map();
function rateLimit(userId, max = 20, windowMs = 60_000) {
  const now = Date.now();
  const recent = (hits.get(userId) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= max) throw new AppError(429, 'rate_limited', 'too many messages, try again in a minute');
  recent.push(now);
  hits.set(userId, recent);
}

const shape = (r) => ({ id: Number(r.id), role: r.role, content: r.content, ...r.meta, at: r.created_at });

assistantRouter.get('/assistant', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT * FROM (SELECT * FROM assistant_messages WHERE org_id = $1 AND user_id = $2 ORDER BY id DESC LIMIT 60) x ORDER BY id`,
    [req.user.orgId, req.user.id],
  );
  const s = aiStatus();
  res.json({ messages: rows.map(shape), status: { mode: s.mode === 'llm' && s.ready ? 'llm' : 'rules', provider: s.provider, model: s.model } });
});

assistantRouter.post('/assistant/chat', async (req, res) => {
  const { message } = z.object({ message: z.string().trim().min(1).max(2000) }).parse(req.body);
  rateLimit(req.user.id);
  const client = await pool.connect();
  try {
    const history = (
      await client.query(
        `SELECT role, content, meta FROM (SELECT * FROM assistant_messages WHERE org_id = $1 AND user_id = $2 ORDER BY id DESC LIMIT 12) x ORDER BY id`,
        [req.user.orgId, req.user.id],
      )
    ).rows;
    const snap = await snapshot(client, { orgId: req.user.orgId, userId: req.user.id });
    // A short follow-up ("why?") is searched together with the previous question.
    const lastAsk = history.filter((m) => m.role === 'user').at(-1)?.content ?? '';
    const query = message.split(/\s+/).length < 6 && lastAsk ? `${lastAsk} ${message}` : message;
    const memory = await recall(req.user.orgId, query, { k: 8 });
    const out = await answer(snap, history, message, memory);
    const u = (
      await client.query(`INSERT INTO assistant_messages (org_id, user_id, role, content) VALUES ($1, $2, 'user', $3) RETURNING *`, [
        req.user.orgId,
        req.user.id,
        message,
      ])
    ).rows[0];
    const meta = { refs: out.refs, actions: out.actions, mode: out.mode, ...(out.sources ? { sources: out.sources } : {}), ...(out.note ? { note: out.note } : {}) };
    const a = (
      await client.query(`INSERT INTO assistant_messages (org_id, user_id, role, content, meta) VALUES ($1, $2, 'assistant', $3, $4) RETURNING *`, [
        req.user.orgId,
        req.user.id,
        out.reply,
        JSON.stringify(meta),
      ])
    ).rows[0];
    res.json({ messages: [shape(u), shape(a)] });
  } finally {
    client.release();
  }
});

// The app performs a confirmed action through the normal endpoints, then records the outcome here.
assistantRouter.patch('/assistant/messages/:id/actions/:index', async (req, res) => {
  const id = z.coerce.number().int().positive().parse(req.params.id);
  const index = z.coerce.number().int().min(0).max(2).parse(req.params.index);
  const { status, dominoId } = z.object({ status: z.enum(['done', 'dismissed']), dominoId: z.string().uuid().optional() }).parse(req.body);
  const { rows } = await pool.query(
    `UPDATE assistant_messages
     SET meta = jsonb_set(meta, ARRAY['actions', $4::text], (meta->'actions'->$3::int) || $5::jsonb)
     WHERE id = $1 AND org_id = $2 AND user_id = $6 AND role = 'assistant' AND jsonb_array_length(meta->'actions') > $3::int
     RETURNING *`,
    [id, req.user.orgId, index, String(index), JSON.stringify({ status, ...(dominoId ? { resultId: dominoId } : {}) }), req.user.id],
  );
  if (!rows[0]) throw notFound('assistant action');
  res.json({ message: shape(rows[0]) });
});

assistantRouter.delete('/assistant', async (req, res) => {
  await pool.query('DELETE FROM assistant_messages WHERE org_id = $1 AND user_id = $2', [req.user.orgId, req.user.id]);
  res.status(204).end();
});

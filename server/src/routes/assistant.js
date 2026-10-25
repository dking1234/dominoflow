// The assistant chat: GET the conversation, POST a message, mark proposed actions done, clear.
import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { AppError, notFound } from '../engine/errors.js';
import { aiHealth } from '../ai/provider.js';
import { answer, snapshot, planObjective, revisesPlan, planSummary, parseDue, findDominoes } from '../ai/assistant.js';
import { forecastOrg, summarize, driver, chanceBy, oddsSentence } from '../engine/forecast.js';
import { createPlanDraft, revisePlanDraft } from './ai.js';
import { requireRole } from '../engine/permissions.js';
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
  const s = await aiHealth();
  res.json({
    messages: rows.map(shape),
    status: { mode: s.mode === 'llm' && s.ready ? 'llm' : 'rules', provider: s.provider, model: s.model, available: s.available, detail: s.detail, fallback: s.fallback ?? null },
  });
});

/** The usual reply: memory search + the assistant. */
async function normalTurn(req, snap, history, message) {
  // A short follow-up ("why?") is searched together with the previous question.
  const lastAsk = history.filter((m) => m.role === 'user').at(-1)?.content ?? '';
  const query = message.split(/\s+/).length < 6 && lastAsk ? `${lastAsk} ${message}` : message;
  const memory = await recall(req.user.orgId, query, { k: 8 });
  return answer(snap, history, message, memory);
}

const planAction = (r, objective) => {
  const sum = planSummary(r.draft);
  return { type: 'plan', draftId: r.draftId, title: r.draft.objective.title || objective, ...sum, draft: r.draft, label: `Plan “${r.draft.objective.title}”: ${sum.count} dominoes`, status: 'proposed' };
};

/** Plans in the chat: "plan X" drafts one; while a draft is open, "add a testing phase" changes it. */
async function planTurn(client, req, history, message) {
  const objective = planObjective(message);
  const lastBot = [...history].reverse().find((m) => m.role === 'assistant');
  const open = (lastBot?.meta?.actions ?? []).findIndex((a) => a.type === 'plan' && a.status === 'proposed');
  if (!objective && !(open >= 0 && revisesPlan(message))) return null;
  await requireRole(client, req.user, ['admin', 'lead', 'member'], 'viewers have read-only access');
  try {
    if (objective) {
      const dueAt = parseDue(objective) ?? undefined;
      const r = await createPlanDraft(req.user, { objective, dueAt });
      const a = planAction(r, objective);
      const by = r.provider === 'none' ? 'a template (no AI model is set)' : r.model;
      return {
        reply: `Here’s a draft plan for **${a.title}**: ${a.count} dominoes in ${a.projects} projects, ${a.chains} chains (drafted by ${by}).\n- Tell me what to change, e.g. *add a testing phase* or *remove marketing*\n- Or **Edit in planner** to change it by hand\n- Nothing is created until you press **Create**.`,
        refs: [],
        actions: [a],
        mode: r.provider === 'none' ? 'rules' : 'llm',
      };
    }
    const prev = lastBot.meta.actions[open];
    const r = await revisePlanDraft(req.user, prev.draftId, { instruction: message });
    const a = planAction(r, prev.title);
    // The earlier card now shows as replaced by this one.
    await client.query(
      `UPDATE assistant_messages SET meta = jsonb_set(meta, ARRAY['actions', $2::text, 'status'], '"replaced"')
       WHERE id = (SELECT id FROM assistant_messages WHERE org_id = $1 AND user_id = $3 AND role = 'assistant' ORDER BY id DESC LIMIT 1)`,
      [req.user.orgId, String(open), req.user.id],
    );
    const diff = a.count - prev.count;
    return {
      reply: [
        `Updated the draft${r.by === 'rules' ? '' : ` (${r.model})`}: now ${a.count} dominoes${diff ? ` (${diff > 0 ? '+' : ''}${diff})` : ''} in ${a.projects} projects.`,
        r.note ? r.note : null,
        r.moved?.length ? `I kept ${r.moved.map((t) => `**${t}**`).join(', ')} before the release so testing happens first.` : null,
        'Anything else to change?',
      ]
        .filter(Boolean)
        .join(' '),
      refs: [],
      actions: [a],
      mode: r.by === 'rules' ? 'rules' : 'llm',
    };
  } catch (err) {
    return { reply: `I couldn’t ${objective ? 'draft that plan' : 'change the plan'}: ${err.message}`, refs: [], actions: [], mode: 'rules' };
  }
}

// "When will X finish?", "will we make the deadline?", "chances of finishing Launch by Friday?"
const FORECAST_Q = /\b(?:when will|when (?:is|are|can|could|would) .{0,60}(?:finish|done|ready|complete|land|end)|eta\b|forecast|finish date|chances?|odds|probability|how likely|likely to|will (?:we|it|i|they|this|that) (?:make|finish|hit|be done|be ready|meet)|make (?:it|the deadline)|on time|on track|itaisha lini|itakamilika lini|tutamaliza lini|uwezekano)\b/i;

/** Forecast answers straight from the Monte Carlo simulation (1,000 runs), in plain odds. */
async function forecastTurn(client, req, snap, history, message) {
  if (!FORECAST_Q.test(message)) return null;
  const f = await forecastOrg(client, req.user.orgId);
  const { model, sim, base } = f;
  const topic = message
    .replace(FORECAST_Q, ' ')
    .replace(/\b(?:the|will|we|it|be|by|before|on|of|for|is|are|what|when|how|finish|finished|done|deadline|time|plan|project|task|chance|chances|odds|our|my)\b/gi, ' ')
    .replace(/[?!.,]/g, ' ')
    .trim();
  let target = topic.length >= 3 ? findDominoes(snap, topic, { limit: 1, filter: (d) => d.state !== 'fallen' && model.byId.has(d.id) })[0] : null;
  if (!target) {
    const lastBot = [...history].reverse().find((m) => m.role === 'assistant');
    const id = (lastBot?.meta?.refs ?? []).find((x) => model.byId.has(x) && model.byId.get(x).state !== 'fallen');
    target = id ? snap.byId.get(id) : null;
  }
  const by = parseDue(message);
  const line = (id) => {
    const sm = summarize(model, sim, id);
    let t = oddsSentence(sm);
    if (by && !sm.done) {
      const pct = Math.round(chanceBy(model, sim, id, by) * 100);
      t += ` By **${new Date(by).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}**: ${pct}% chance.`;
    }
    return { sm, t };
  };
  if (target) {
    const { sm, t } = line(target.id);
    const drv = sm.done ? null : driver(model, base, target.id);
    const why = drv
      ? drv.personName
        ? ` What sets the date: **${drv.title}**${drv.waitsForPersonDays > 0.5 ? `, waiting about ${drv.waitsForPersonDays} days in ${drv.personName}’s queue` : ` (${drv.personName})`}.`
        : ` What sets the date: **${drv.title}** (nobody is assigned to it).`
      : '';
    const pace = [...new Set(model.leaves.filter((l) => model.openLeavesUnder(target.id).includes(l.id)).flatMap((l) => l.doers))]
      .map((u) => ({ u: model.people.get(u), c: model.calibOf(u) }))
      .filter((x) => x.u && x.c.calibrated)
      .map((x) => `${x.u.name.split(' ')[0]} usually takes ${x.c.bias}× the estimate`);
    return {
      reply: `${t}${why}${pace.length ? ` Learned pace: ${pace.join('; ')}.` : ''}\n\n_From ${f.runs.toLocaleString()} simulated runs of everyone’s queues, dependencies and pace._`,
      refs: [target.id],
      actions: [],
      mode: 'rules',
    };
  }
  // No task named: every open plan, soonest first.
  const roots = [...model.byId.values()].filter((d) => (!d.parent_id || !model.byId.has(d.parent_id)) && d.state !== 'fallen');
  const rows = roots.map((d) => line(d.id)).filter((x) => !x.sm.done).sort((a, b) => a.sm.p80.localeCompare(b.sm.p80)).slice(0, 6);
  if (!rows.length) return { reply: 'Nothing open to forecast.', refs: [], actions: [], mode: 'rules' };
  return {
    reply: `Forecasts (from ${f.runs.toLocaleString()} simulated runs):\n${rows.map((x) => `- ${x.t}`).join('\n')}\n\nAsk about one, e.g. *when will ${rows[0].sm.title} finish?*`,
    refs: rows.map((x) => x.sm.id),
    actions: [],
    mode: 'rules',
  };
}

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
    const out =
      (await planTurn(client, req, history, message)) ?? (await forecastTurn(client, req, snap, history, message)) ?? (await normalTurn(req, snap, history, message));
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

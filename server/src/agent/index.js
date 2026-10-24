// Chief of staff: watches a workspace, proposes actions, and carries them out once a lead approves.
import { pool, tx } from '../db/pool.js';
import { createContext, addEvent } from '../engine/context.js';
import { loadByUser, setAssignees, suggestAssignees } from '../engine/assign.js';
import { updateDomino } from '../engine/cascade.js';
import { notify } from '../engine/reminders.js';
import { AppError } from '../engine/errors.js';
import { aiStatus, completeJsonChat } from '../ai/provider.js';
import { freshen, search } from '../brain/index.js';
import { briefing, propose } from './rules.js';

// What counts as someone working on a task (not edits, assignments or the system's own alerts).
const WORK_EVENTS = ['domino.created', 'domino.started', 'domino.execution', 'domino.progress', 'domino.unblocked', 'comment.added', 'attachment.added', 'approval.requested', 'approval.rejected', 'domino.reopened'];
const COOLDOWN_DAYS = { dismissed: Number(process.env.AGENT_DISMISS_DAYS || 7), applied: 3 };

/** Everything the rules look at, for one workspace. */
export async function loadModel(client, orgId, now = Date.now()) {
  const org = (await client.query('SELECT kind FROM orgs WHERE id = $1', [orgId])).rows[0];
  const members = (
    await client.query(
      `SELECT u.id, u.name, m.role, u.capacity_hours_week AS capacity FROM memberships m JOIN users u ON u.id = m.user_id
       WHERE m.org_id = $1 AND m.role <> 'viewer'`,
      [orgId],
    )
  ).rows;
  const load = await loadByUser(client, orgId);
  const people = new Map(members.map((m) => [m.id, { ...m, openHours: load.get(m.id)?.openHours ?? 0, openCount: load.get(m.id)?.openCount ?? 0 }]));
  const leaves = (
    await client.query(
      `SELECT d.id, d.title, d.state, d.due_at, d.impact, d.owner_id, d.approval_requested_at, d.created_at, d.started_at,
              d.effort_est_min, d.exec_required, d.exec_done,
              coalesce((SELECT array_agg(a.user_id) FROM assignments a WHERE a.domino_id = d.id), '{}') AS assignees,
              (SELECT max(e.created_at) FROM events e WHERE e.domino_id = d.id AND e.type = ANY($2)) AS last_activity,
              EXISTS (SELECT 1 FROM alerts al WHERE al.domino_id = d.id AND al.kind = 'stalled' AND al.resolved_at IS NULL) AS stalled_alert
       FROM dominoes d
       WHERE d.org_id = $1 AND d.archived_at IS NULL AND d.state <> 'fallen'
         AND NOT EXISTS (SELECT 1 FROM dominoes c WHERE c.parent_id = d.id AND c.archived_at IS NULL)`,
      [orgId, WORK_EVENTS],
    )
  ).rows;
  // Assignment candidates only where a move might be proposed (overdue, unowned-and-due, or held by someone overloaded).
  const heavy = new Set([...people.values()].filter((p) => p.openHours > p.capacity * 1.1).map((p) => p.id));
  const candidates = new Map();
  if (org?.kind !== 'personal') {
    const need = leaves.filter((d) => {
      const doers = d.assignees.length ? d.assignees : d.owner_id ? [d.owner_id] : [];
      return (!doers.length && d.due_at) || doers.some((u) => heavy.has(u));
    });
    for (const d of need.slice(0, 60)) candidates.set(d.id, await suggestAssignees(client, orgId, d.id, 5));
  }
  return { now, kind: org?.kind ?? 'team', people, leaves, candidates };
}

/** Why a task is stuck, in people's own words (comments, history) from Domino Brain. */
async function evidenceFor(orgId, p, titles) {
  try {
    const r = await search(orgId, `${titles.get(p.dominoId) ?? ''} blocked waiting delayed problem reason`, { k: 12, perDomino: 4 });
    return r.hits
      .filter((h) => h.dominoId === p.dominoId && (h.type === 'comment' || h.type === 'execution' || h.type === 'file'))
      .slice(0, 2)
      .map((h) => ({ type: h.type, author: h.author, at: h.at, text: String(h.text).split('\n').slice(1).join(' ').slice(0, 280) }));
  } catch {
    return [];
  }
}

/** Let the model write the briefing and warmer messages. Falls back silently to the rule text. */
async function polish(proposals, plainBriefing, people) {
  const status = aiStatus();
  if (!(status.mode === 'llm' && status.ready) || !proposals.length) return { mode: 'rules', briefing: plainBriefing };
  const items = proposals.slice(0, 12).map((p, i) => ({
    i,
    kind: p.kind,
    to: people.get(p.targetUserId)?.name ?? null,
    title: p.title,
    reason: p.reason,
    draft: p.message,
    evidence: p.evidence.map((e) => `${e.author ?? 'someone'}: ${e.text}`),
  }));
  try {
    const raw = await completeJsonChat({
      system: [
        'You are the chief of staff of a small team using DominoFlow. You write for team leads.',
        'Given the facts and the draft suggestions, reply with ONE JSON object:',
        '{"briefing":"<3-5 short lines: what matters most today and why, plain text, no markdown headers>","messages":[{"i":<index>,"message":"<the note sent to the person, 1-2 friendly sentences, specific, use the evidence if it helps>"}]}',
        'Never invent facts. Keep names as given. English unless the evidence is in Swahili.',
      ].join('\n'),
      messages: [{ role: 'user', content: JSON.stringify({ facts: plainBriefing, suggestions: items }) }],
      maxTokens: 1200,
    });
    for (const m of Array.isArray(raw.messages) ? raw.messages : []) {
      const p = proposals[Number(m.i)];
      if (p && typeof m.message === 'string' && m.message.trim()) {
        p.message = m.message.trim().slice(0, 500);
        p.payload = { ...p.payload, polished: true };
      }
    }
    const b = typeof raw.briefing === 'string' && raw.briefing.trim() ? raw.briefing.trim().slice(0, 1500) : plainBriefing;
    return { mode: 'llm', briefing: b };
  } catch {
    return { mode: 'rules', briefing: plainBriefing };
  }
}

/** One pass over a workspace: compute proposals, store the new ones, expire the ones no longer true. */
export async function runAgent(orgId, { now = Date.now(), notifyLeads = true, useModel = true } = {}) {
  const run = (await pool.query('INSERT INTO agent_runs (org_id) VALUES ($1) RETURNING id', [orgId])).rows[0];
  try {
    const client = await pool.connect();
    let model;
    try {
      model = await loadModel(client, orgId, now);
    } finally {
      client.release();
    }
    let proposals = propose(model);
    // Respect recent decisions: a dismissed idea stays quiet for a week, an applied one for 3 days.
    const recent = (
      await pool.query(
        `SELECT dedupe_key, status, decided_at FROM agent_proposals
         WHERE org_id = $1 AND status IN ('dismissed', 'applied') AND decided_at > now() - interval '30 days'`,
        [orgId],
      )
    ).rows;
    const cooling = new Set(recent.filter((r) => now - Date.parse(r.decided_at) < COOLDOWN_DAYS[r.status] * 864e5).map((r) => r.dedupe_key));
    proposals = proposals.filter((p) => !cooling.has(p.dedupeKey));

    const open = (await pool.query("SELECT id, dedupe_key FROM agent_proposals WHERE org_id = $1 AND status = 'proposed'", [orgId])).rows;
    const openKeys = new Set(open.map((o) => o.dedupe_key));
    const fresh = proposals.filter((p) => !openKeys.has(p.dedupeKey));
    const titles = new Map(model.leaves.map((d) => [d.id, d.title]));
    if (fresh.length) await freshen(orgId, { embedCap: 64 });
    for (const p of fresh) p.evidence = await evidenceFor(orgId, p, titles);

    const plain = briefing(model, proposals);
    const { mode, briefing: text } = useModel ? await polish(fresh, plain, model.people) : { mode: 'rules', briefing: plain };

    const stillTrue = new Set(proposals.map((p) => p.dedupeKey));
    const expired = open.filter((o) => !stillTrue.has(o.dedupe_key)).map((o) => o.id);
    await tx(async (c) => {
      if (expired.length) await c.query("UPDATE agent_proposals SET status = 'expired', decided_at = now() WHERE id = ANY($1)", [expired]);
      // Still-true suggestions keep their place but get today's facts (days late, new date…).
      for (const p of proposals.filter((x) => openKeys.has(x.dedupeKey))) {
        await c.query(
          `UPDATE agent_proposals SET title = $3, reason = $4, priority = $6, target_user_id = $7,
                  message = CASE WHEN payload->>'polished' = 'true' THEN message ELSE $8 END,
                  payload = $5::jsonb || jsonb_build_object('polished', coalesce(payload->'polished', 'false'::jsonb))
           WHERE org_id = $1 AND dedupe_key = $2 AND status = 'proposed'`,
          [orgId, p.dedupeKey, p.title, p.reason, JSON.stringify(p.payload), p.priority, p.targetUserId, p.message],
        );
      }
      for (const p of fresh) {
        await c.query(
          `INSERT INTO agent_proposals (org_id, run_id, kind, domino_id, target_user_id, payload, title, reason, message, evidence, priority, dedupe_key)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) ON CONFLICT DO NOTHING`,
          [orgId, run.id, p.kind, p.dominoId, p.targetUserId, JSON.stringify(p.payload), p.title, p.reason, p.message, JSON.stringify(p.evidence ?? []), p.priority, p.dedupeKey],
        );
      }
      const counts = { proposals: proposals.length, new: fresh.length, expired: expired.length, urgent: proposals.filter((p) => p.priority === 1).length };
      await c.query('UPDATE agent_runs SET finished_at = now(), mode = $2, briefing = $3, counts = $4 WHERE id = $1', [run.id, mode, text, JSON.stringify(counts)]);
    });

    const notes = [];
    const urgentNew = fresh.filter((p) => p.priority === 1).length;
    if (notifyLeads && urgentNew) {
      const leads = [...model.people.values()].filter((p) => p.role === 'admin' || p.role === 'lead');
      await tx(async (c) => {
        for (const l of leads) {
          notes.push(
            await notify(c, {
              userId: l.id,
              orgId,
              kind: 'agent',
              title: `Chief of staff: ${urgentNew} urgent suggestion${urgentNew === 1 ? '' : 's'} need your OK`,
              body: fresh.filter((p) => p.priority === 1).slice(0, 3).map((p) => `• ${p.title}`).join('\n'),
            }),
          );
        }
      });
    }
    return { runId: run.id, mode, briefing: text, proposals: proposals.length, new: fresh.length, expired: expired.length, notifications: notes };
  } catch (err) {
    await pool.query('UPDATE agent_runs SET finished_at = now(), error = $2 WHERE id = $1', [run.id, err.message]);
    throw err;
  }
}

/** Run every workspace with open work (the background job). */
export async function runAll(opts = {}) {
  const orgs = (await pool.query("SELECT DISTINCT org_id FROM dominoes WHERE archived_at IS NULL AND state <> 'fallen'")).rows;
  const out = [];
  for (const o of orgs) {
    try {
      out.push({ orgId: o.org_id, ...(await runAgent(o.org_id, opts)) });
    } catch (err) {
      out.push({ orgId: o.org_id, error: err.message });
    }
  }
  return out;
}

/** Carry out an approved proposal as the approving person. `edits` may change the message, due date or new person. */
export async function applyProposal(client, ctx, id, edits = {}) {
  const p = (await client.query('SELECT * FROM agent_proposals WHERE id = $1 AND org_id = $2 FOR UPDATE', [id, ctx.orgId])).rows[0];
  if (!p) throw new AppError(404, 'not_found', 'suggestion not found');
  if (p.status !== 'proposed') throw new AppError(409, 'already_decided', `this suggestion was already ${p.status}`);
  const d = p.domino_id
    ? (await client.query('SELECT id, title, owner_id, state, archived_at FROM dominoes WHERE id = $1', [p.domino_id])).rows[0]
    : null;
  if (p.domino_id && (!d || d.archived_at || d.state === 'fallen')) {
    await client.query("UPDATE agent_proposals SET status = 'expired', decided_at = now(), decided_by = $2 WHERE id = $1", [id, ctx.actorId]);
    throw new AppError(409, 'stale', 'the task has changed since; this suggestion no longer applies');
  }
  const by = (await client.query('SELECT name FROM users WHERE id = $1', [ctx.actorId])).rows[0]?.name ?? 'Your lead';
  const message = (edits.message ?? p.message ?? '').trim();
  let result = {};
  if (['nudge', 'unblock', 'chase_signoff'].includes(p.kind)) {
    const target = edits.userId ?? p.target_user_id;
    const n = await notify(client, { userId: target, orgId: ctx.orgId, dominoId: p.domino_id, kind: 'nudge', title: `${by}: ${d?.title ?? 'a task'}`, body: message || null });
    ctx.notifications.push(n);
    result = { notified: target };
  } else if (p.kind === 'reassign' || p.kind === 'assign_owner') {
    const to = edits.userId ?? p.payload.to;
    const current = (await client.query('SELECT user_id FROM assignments WHERE domino_id = $1', [p.domino_id])).rows.map((r) => r.user_id);
    const next = p.kind === 'reassign' ? [...current.filter((u) => u !== p.payload.from), to] : [to];
    result = { assignees: await setAssignees(client, ctx, p.domino_id, next) };
  } else if (p.kind === 'reschedule') {
    const dueAt = edits.dueAt ?? p.payload.dueAt;
    await updateDomino(client, ctx, p.domino_id, { dueAt });
    for (const u of p.target_user_id ? [p.target_user_id] : []) {
      if (u === ctx.actorId) continue;
      ctx.notifications.push(await notify(client, { userId: u, orgId: ctx.orgId, dominoId: p.domino_id, kind: 'nudge', title: `${by} moved the deadline: ${d.title}`, body: message || null }));
    }
    result = { dueAt };
  }
  await addEvent(client, ctx, 'agent.applied', p.domino_id, { proposalId: Number(p.id), kind: p.kind });
  await client.query("UPDATE agent_proposals SET status = 'applied', decided_at = now(), decided_by = $2, result = $3 WHERE id = $1", [id, ctx.actorId, JSON.stringify(result)]);
  return { ...p, status: 'applied', result };
}

export async function dismissProposal(client, orgId, userId, id) {
  const { rows } = await client.query(
    "UPDATE agent_proposals SET status = 'dismissed', decided_at = now(), decided_by = $3 WHERE id = $1 AND org_id = $2 AND status = 'proposed' RETURNING *",
    [id, orgId, userId],
  );
  if (!rows[0]) throw new AppError(404, 'not_found', 'suggestion not found or already decided');
  return rows[0];
}

export async function agentOverview(orgId) {
  const proposals = (
    await pool.query(
      `SELECT p.*, d.title AS domino_title, d.state AS domino_state, d.due_at AS domino_due, u.name AS target_name
       FROM agent_proposals p LEFT JOIN dominoes d ON d.id = p.domino_id LEFT JOIN users u ON u.id = p.target_user_id
       WHERE p.org_id = $1 AND (p.status = 'proposed' OR p.decided_at > now() - interval '2 days')
       ORDER BY (p.status = 'proposed') DESC, p.priority, p.created_at DESC LIMIT 100`,
      [orgId],
    )
  ).rows;
  const run = (await pool.query('SELECT * FROM agent_runs WHERE org_id = $1 AND finished_at IS NOT NULL ORDER BY id DESC LIMIT 1', [orgId])).rows[0] ?? null;
  return { proposals, run };
}

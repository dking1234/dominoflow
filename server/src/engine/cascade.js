// Domino state machine + cascade engine — spec section 3.
// Every exported function runs inside a caller-provided transaction client.
import { AppError, notFound } from './errors.js';
import { addEvent } from './context.js';
import { creditExecution, creditFall, reverseCredits } from './rewards.js';
import { resolveAlerts } from './risk.js';

const NEXT_LEVEL = { objective: 'project', project: 'task', task: 'action', action: 'action' };

/** Owners and teams must belong to the caller's org. */
async function assertInOrg(client, ctx, { ownerId, teamId }) {
  if (ownerId) {
    const u = await client.query('SELECT 1 FROM memberships WHERE user_id = $1 AND org_id = $2', [ownerId, ctx.orgId]);
    if (!u.rowCount) throw new AppError(422, 'bad_owner', 'owner is not in this workspace');
  }
  if (teamId) {
    const t = await client.query('SELECT 1 FROM teams WHERE id = $1 AND org_id = $2', [teamId, ctx.orgId]);
    if (!t.rowCount) throw new AppError(422, 'bad_team', 'team is not in this workspace');
  }
}

const cleanSkills = (skills) =>
  skills ? [...new Set(skills.map((s) => String(s).trim().toLowerCase()).filter(Boolean))].slice(0, 20) : undefined;

async function getDomino(client, ctx, id, { lock = false } = {}) {
  const { rows } = await client.query(
    `SELECT * FROM dominoes WHERE id = $1 AND org_id = $2 AND archived_at IS NULL ${lock ? 'FOR UPDATE' : ''}`,
    [id, ctx.orgId],
  );
  if (!rows[0]) throw notFound();
  return rows[0];
}

async function childCount(client, id) {
  const { rows } = await client.query(
    'SELECT count(*)::int AS n FROM dominoes WHERE parent_id = $1 AND archived_at IS NULL',
    [id],
  );
  return rows[0].n;
}

/** Are all blocking incoming edges of a domino satisfied? */
export async function edgesSatisfied(client, id) {
  const { rows } = await client.query(
    `SELECT e.type, e.threshold, p.state, p.progress
     FROM edges e JOIN dominoes p ON p.id = e.from_id
     WHERE e.to_id = $1 AND e.type <> 'soft' AND p.archived_at IS NULL`,
    [id],
  );
  const sat = (r) =>
    r.state === 'fallen' || (r.type === 'partial' && r.progress >= (r.threshold ?? 1));
  const anyEdges = rows.filter((r) => r.type === 'join_any');
  const required = rows.filter((r) => r.type !== 'join_any');
  return required.every(sat) && (anyEdges.length === 0 || anyEdges.some(sat));
}

async function canStand(client, d) {
  if (d.parent_id) {
    const { rows } = await client.query('SELECT state FROM dominoes WHERE id = $1', [d.parent_id]);
    if (rows[0]?.state === 'locked') return false;
  }
  return edgesSatisfied(client, d.id);
}

/**
 * Re-check whether a domino should be locked or standing, then do the same for
 * its children (a locked parent locks its subtree).
 */
async function reevaluate(client, ctx, id, causedBy) {
  const d = (await client.query('SELECT * FROM dominoes WHERE id = $1 AND archived_at IS NULL FOR UPDATE', [id])).rows[0];
  if (!d) return;
  let changed = false;
  if (d.state === 'locked' && (await canStand(client, d))) {
    await client.query("UPDATE dominoes SET state = 'standing', version = version + 1 WHERE id = $1", [id]);
    ctx.unlocked.push(id);
    await addEvent(client, ctx, 'domino.unlocked', id, { causedBy });
    changed = true;
  } else if (d.state === 'standing' && d.exec_done === 0 && !(await canStand(client, d))) {
    await client.query("UPDATE dominoes SET state = 'locked', version = version + 1 WHERE id = $1", [id]);
    await addEvent(client, ctx, 'domino.locked', id, { causedBy });
    changed = true;
  }
  if (changed) {
    const kids = await client.query(
      "SELECT id FROM dominoes WHERE parent_id = $1 AND archived_at IS NULL AND state IN ('locked','standing')",
      [id],
    );
    for (const k of kids.rows) await reevaluate(client, ctx, k.id, causedBy);
  }
}

async function reevaluateSuccessors(client, ctx, id) {
  const { rows } = await client.query('SELECT to_id FROM edges WHERE from_id = $1', [id]);
  for (const r of rows) await reevaluate(client, ctx, r.to_id, id);
}

/** Recompute a parent's progress from its children and propagate upward. */
async function updateParent(client, ctx, parentId) {
  if (!parentId) return;
  const p = (await client.query('SELECT * FROM dominoes WHERE id = $1 FOR UPDATE', [parentId])).rows[0];
  if (!p || p.archived_at) return;
  const { rows } = await client.query(
    `SELECT coalesce(sum(progress * impact) / nullif(sum(impact), 0), 0) AS progress
     FROM dominoes WHERE parent_id = $1 AND archived_at IS NULL`,
    [parentId],
  );
  const progress = Math.min(1, Number(rows[0].progress));

  if (progress >= 1 && p.state !== 'fallen') {
    await client.query('UPDATE dominoes SET progress = 1 WHERE id = $1', [p.id]);
    return fall(client, ctx, { ...p, progress: 1 });
  }
  if (progress < 1 && p.state === 'fallen') {
    // A child was reopened or added: the parent stands back up.
    await client.query(
      "UPDATE dominoes SET state = 'tipping', progress = $2, fell_at = NULL, version = version + 1 WHERE id = $1",
      [p.id, progress],
    );
    // A habit standing back up for a new day isn't a mistake being undone: the parent keeps its points.
    if (!ctx.keepCredits) await reverseCredits(client, ctx, p.id);
    await addEvent(client, ctx, 'domino.reopened', p.id, { reason: ctx.keepCredits ? 'habit_renewed' : 'child_reopened' });
    await reevaluateSuccessors(client, ctx, p.id);
    return updateParent(client, ctx, p.parent_id);
  }
  const state = progress > 0 && p.state === 'standing' ? 'tipping' : p.state;
  await client.query(
    'UPDATE dominoes SET progress = $2, state = $3, started_at = coalesce(started_at, CASE WHEN $3 = \'tipping\' THEN now() END) WHERE id = $1',
    [p.id, progress, state],
  );
  if (progress !== Number(p.progress)) {
    await addEvent(client, ctx, 'domino.progress', p.id, { progress });
    await reevaluateSuccessors(client, ctx, p.id); // partial edges may now be met
  }
  return updateParent(client, ctx, p.parent_id);
}

/** A domino falls: unlock successors, credit rewards, roll progress upward. */
async function fall(client, ctx, d, creditTo = ctx.actorId) {
  await client.query(
    "UPDATE dominoes SET state = 'fallen', progress = 1, fell_at = now(), stage = NULL, version = version + 1 WHERE id = $1", // finished: no stage any more
    [d.id],
  );
  ctx.fell.push(d.id);
  await resolveAlerts(client, d.id); // a fallen domino carries no open risks
  const before = ctx.unlocked.length;
  await reevaluateSuccessors(client, ctx, d.id);
  const unlockedIds = ctx.unlocked.slice(before);
  const unlocked = unlockedIds.length
    ? (await client.query('SELECT id, owner_id FROM dominoes WHERE id = ANY($1)', [unlockedIds])).rows
    : [];
  await addEvent(client, ctx, 'domino.fell', d.id, { title: d.title, unlocked: unlockedIds });
  if (d.recurrence) await logHabit(client, ctx, d);
  await creditFall(client, ctx, d, unlocked, creditTo);
  await updateParent(client, ctx, d.parent_id);
}

// ---------------------------------------------------------------- commands

export async function createDomino(client, ctx, input) {
  let parent = null;
  if (input.parentId) parent = await getDomino(client, ctx, input.parentId);
  if (parent?.recurrence) {
    throw new AppError(422, 'habit_children', 'a repeating domino (habit) cannot have sub-dominoes');
  }
  await assertInOrg(client, ctx, input);
  const level = input.level || (parent ? NEXT_LEVEL[parent.level] : 'objective');
  const initialState = parent?.state === 'locked' ? 'locked' : 'standing';
  const { rows } = await client.query(
    `INSERT INTO dominoes (org_id, parent_id, level, title, description, exec_required, impact,
       effort_est_min, owner_id, due_at, verification, state, team_id, skills, recurrence, remind_at, requires_approval, exec_steps, priority)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING *`,
    [
      ctx.orgId,
      parent?.id ?? null,
      level,
      input.title,
      input.description ?? null,
      Math.max(input.execRequired ?? 1, cleanSteps(input.execSteps)?.length ?? 0),
      input.impact ?? 3,
      input.effortEstMin ?? null,
      input.ownerId === undefined ? ctx.actorId : input.ownerId,
      input.dueAt ?? null,
      input.verification ?? 'self',
      initialState,
      input.teamId === undefined ? (parent?.team_id ?? null) : input.teamId,
      cleanSkills(input.skills) ?? [],
      input.recurrence ?? null,
      input.remindAt ?? null,
      input.requiresApproval ?? false,
      cleanSteps(input.execSteps),
      input.priority ?? 'normal',
    ],
  );
  const d = rows[0];
  await client.query('INSERT INTO domino_closure (ancestor, descendant, depth) VALUES ($1, $1, 0)', [d.id]);
  if (parent) {
    await client.query(
      `INSERT INTO domino_closure (ancestor, descendant, depth)
       SELECT ancestor, $1, depth + 1 FROM domino_closure WHERE descendant = $2`,
      [d.id, parent.id],
    );
  }
  await addEvent(client, ctx, 'domino.created', d.id, { title: d.title, level });
  if (parent) await updateParent(client, ctx, parent.id);
  return d;
}

export async function startDomino(client, ctx, id) {
  const d = await getDomino(client, ctx, id, { lock: true });
  if (d.state !== 'standing') throw new AppError(409, 'invalid_state', `cannot start a ${d.state} domino`);
  await client.query(
    "UPDATE dominoes SET state = 'tipping', started_at = now(), version = version + 1 WHERE id = $1",
    [id],
  );
  await addEvent(client, ctx, 'domino.started', id);
}

/** Trim step names; drop trailing blanks; null when none are named. */
function cleanSteps(steps) {
  if (!steps) return steps === null ? null : undefined;
  const out = steps.map((s) => String(s).trim().slice(0, 120));
  while (out.length && !out[out.length - 1]) out.pop();
  return out.length ? out : null;
}

export async function logExecution(client, ctx, id, { minutes, evidenceUrl, note } = {}) {
  const d = await getDomino(client, ctx, id, { lock: true });
  if (!['standing', 'tipping', 'stalled'].includes(d.state)) {
    throw new AppError(409, 'not_actionable', `cannot log work on a ${d.state} domino`);
  }
  if ((await childCount(client, id)) > 0) {
    throw new AppError(409, 'has_children', 'log executions on the child dominoes instead');
  }
  if (d.approval_requested_at) {
    throw new AppError(409, 'awaiting_approval', 'this domino is waiting for sign-off');
  }
  await client.query(
    'INSERT INTO executions (domino_id, user_id, minutes_spent, evidence_url, note) VALUES ($1, $2, $3, $4, $5)',
    [id, ctx.actorId, minutes ?? null, evidenceUrl ?? null, note || d.exec_steps?.[d.exec_done] || null],
  );
  const execDone = d.exec_done + 1;
  const progress = Math.min(1, execDone / d.exec_required);
  await client.query(
    `UPDATE dominoes SET exec_done = $2, progress = $3, state = 'tipping',
       started_at = coalesce(started_at, now()), version = version + 1 WHERE id = $1`,
    [id, execDone, progress],
  );
  await addEvent(client, ctx, 'domino.execution', id, { execDone, execRequired: d.exec_required, note: note || d.exec_steps?.[d.exec_done] || null });
  if (d.state === 'stalled') await resolveAlerts(client, id, ['stalled']);
  await creditExecution(client, ctx, d, ctx.actorId);

  if (execDone >= d.exec_required && d.requires_approval) {
    // Done, but a lead signs it off before it falls (progress holds just short of 100%).
    await requestApproval(client, ctx, d);
    return { execDone, progress: APPROVAL_PROGRESS, fell: false, awaitingApproval: true };
  }
  if (execDone >= d.exec_required) {
    await fall(client, ctx, { ...d, exec_done: execDone, progress: 1 });
  } else {
    await addEvent(client, ctx, 'domino.progress', id, { progress });
    await reevaluateSuccessors(client, ctx, id);
    await updateParent(client, ctx, d.parent_id);
  }
  return { execDone, progress, fell: execDone >= d.exec_required };
}

export async function reopenDomino(client, ctx, id) {
  const d = await getDomino(client, ctx, id, { lock: true });
  if (d.state !== 'fallen') throw new AppError(409, 'invalid_state', 'only fallen dominoes can be reopened');
  if ((await childCount(client, id)) > 0) {
    throw new AppError(409, 'has_children', 'reopen one of its children instead');
  }
  await reverseCredits(client, ctx, id);
  const stand = await canStand(client, d);
  await client.query(
    `UPDATE dominoes SET state = $2, exec_done = 0, progress = 0, fell_at = NULL, started_at = NULL,
       version = version + 1 WHERE id = $1`,
    [id, stand ? 'standing' : 'locked'],
  );
  await addEvent(client, ctx, 'domino.reopened', id, {});
  await reevaluateSuccessors(client, ctx, id);
  await updateParent(client, ctx, d.parent_id);
}

export async function setBlocked(client, ctx, id, blocked) {
  const d = await getDomino(client, ctx, id, { lock: true });
  if (blocked) {
    if (!['standing', 'tipping', 'stalled'].includes(d.state)) {
      throw new AppError(409, 'invalid_state', `cannot block a ${d.state} domino`);
    }
    await client.query("UPDATE dominoes SET state = 'blocked', version = version + 1 WHERE id = $1", [id]);
    await addEvent(client, ctx, 'domino.blocked', id);
  } else {
    if (d.state !== 'blocked') throw new AppError(409, 'invalid_state', 'domino is not blocked');
    const next = d.exec_done > 0 || d.progress > 0 ? 'tipping' : 'standing';
    await client.query('UPDATE dominoes SET state = $2, version = version + 1 WHERE id = $1', [id, next]);
    await addEvent(client, ctx, 'domino.unblocked', id);
  }
}

export async function updateDomino(client, ctx, id, patch) {
  const d = await getDomino(client, ctx, id, { lock: true });
  if (patch.version !== undefined && patch.version !== d.version) {
    throw new AppError(409, 'version_conflict', 'domino changed since you loaded it', { version: d.version });
  }
  await assertInOrg(client, ctx, patch);
  if (patch.recurrence && (await childCount(client, id)) > 0) {
    throw new AppError(422, 'habit_children', 'only dominoes without sub-dominoes can repeat');
  }
  const started = !['locked', 'standing'].includes(d.state);
  if (started && (patch.impact !== undefined || patch.execRequired !== undefined)) {
    throw new AppError(409, 'locked_fields', 'impact and executions are locked once a domino has started');
  }
  // Naming more steps than executions grows the count (only before work starts).
  const steps = patch.execSteps === undefined ? undefined : cleanSteps(patch.execSteps);
  if (steps && !started && patch.execRequired === undefined && steps.length > d.exec_required) {
    patch = { ...patch, execRequired: steps.length };
  }
  const fields = {
    exec_steps: steps,
    title: patch.title,
    description: patch.description,
    impact: patch.impact,
    priority: patch.priority, // can change any time, even after work started
    exec_required: patch.execRequired,
    effort_est_min: patch.effortEstMin,
    due_at: patch.dueAt,
    owner_id: patch.ownerId,
    verification: patch.verification,
    team_id: patch.teamId,
    skills: cleanSkills(patch.skills),
    recurrence: patch.recurrence,
    requires_approval: patch.requiresApproval,
    remind_at: patch.remindAt,
    reminded_at: patch.remindAt !== undefined ? null : undefined, // a new reminder time fires again
  };
  const sets = [];
  const values = [id];
  for (const [col, val] of Object.entries(fields)) {
    if (val === undefined) continue;
    if (col === 'reminded_at') {
      sets.push('reminded_at = NULL');
      continue;
    }
    values.push(val);
    sets.push(`${col} = $${values.length}`);
  }
  if (sets.length === 0) return d;
  const { rows } = await client.query(
    `UPDATE dominoes SET ${sets.join(', ')}, version = version + 1 WHERE id = $1 RETURNING *`,
    values,
  );
  await addEvent(client, ctx, 'domino.updated', id, { fields: Object.keys(patch) });
  if (patch.impact !== undefined) await updateParent(client, ctx, d.parent_id);
  if (patch.requiresApproval === false && d.approval_requested_at) {
    // Sign-off no longer needed: the waiting domino falls now, credited to whoever finished it.
    await client.query('UPDATE dominoes SET approval_requested_at = NULL, approval_requested_by = NULL WHERE id = $1', [id]);
    await fall(client, ctx, { ...rows[0], progress: 1 }, d.approval_requested_by ?? ctx.actorId);
  }
  return rows[0];
}

export async function archiveDomino(client, ctx, id) {
  const d = await getDomino(client, ctx, id, { lock: true });
  await client.query(
    `UPDATE dominoes SET archived_at = now()
     WHERE id IN (SELECT descendant FROM domino_closure WHERE ancestor = $1)`,
    [id],
  );
  await addEvent(client, ctx, 'domino.archived', id);
  // Successors no longer wait on an archived domino.
  const { rows } = await client.query(
    `SELECT DISTINCT e.to_id FROM edges e JOIN domino_closure c ON c.descendant = e.from_id
     WHERE c.ancestor = $1`,
    [id],
  );
  for (const r of rows) await reevaluate(client, ctx, r.to_id, id);
  await updateParent(client, ctx, d.parent_id);
}

export async function verifyDomino(client, ctx, id, verifier) {
  await getDomino(client, ctx, id);
  const { rows } = await client.query(
    "SELECT id, user_id FROM reward_ledger WHERE domino_id = $1 AND status = 'pending'",
    [id],
  );
  if (rows.length === 0) throw new AppError(409, 'nothing_pending', 'no pending rewards on this domino');
  const isLead = ['admin', 'lead'].includes(verifier.role) || verifier.teamRole === 'lead';
  if (!isLead && rows.some((r) => r.user_id === verifier.id)) {
    throw new AppError(403, 'self_verify', 'a peer or lead must verify your own work');
  }
  await client.query("UPDATE reward_ledger SET status = 'settled' WHERE domino_id = $1 AND status = 'pending'", [id]);
  await addEvent(client, ctx, 'domino.verified', id, { by: verifier.id });
}

// ---------------------------------------------------------------- edges

export async function addEdge(client, ctx, { fromId, toId, type = 'full', threshold }) {
  if (fromId === toId) throw new AppError(422, 'self_edge', 'a domino cannot push itself');
  await getDomino(client, ctx, fromId);
  await getDomino(client, ctx, toId);
  const related = await client.query(
    `SELECT 1 FROM domino_closure WHERE (ancestor = $1 AND descendant = $2) OR (ancestor = $2 AND descendant = $1)`,
    [fromId, toId],
  );
  if (related.rowCount) {
    throw new AppError(422, 'tree_edge', 'parent/child dominoes are already linked by the tree');
  }
  const cycle = await findPath(client, toId, fromId);
  if (cycle) throw new AppError(422, 'cycle', 'this edge would create a cycle', { path: [fromId, ...cycle] });
  if (type === 'partial' && !(threshold > 0 && threshold <= 1)) {
    throw new AppError(422, 'threshold', 'partial edges need a threshold between 0 and 1');
  }
  const { rows } = await client.query(
    `INSERT INTO edges (org_id, from_id, to_id, type, threshold) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (from_id, to_id) DO UPDATE SET type = EXCLUDED.type, threshold = EXCLUDED.threshold
     RETURNING *`,
    [ctx.orgId, fromId, toId, type, type === 'partial' ? threshold : null],
  );
  await addEvent(client, ctx, 'edge.created', toId, { fromId, type });
  await reevaluate(client, ctx, toId, fromId);
  return rows[0];
}

export async function removeEdge(client, ctx, edgeId) {
  const { rows } = await client.query('DELETE FROM edges WHERE id = $1 AND org_id = $2 RETURNING *', [edgeId, ctx.orgId]);
  if (!rows[0]) throw notFound('edge');
  await addEvent(client, ctx, 'edge.removed', rows[0].to_id, { fromId: rows[0].from_id });
  await reevaluate(client, ctx, rows[0].to_id, rows[0].from_id);
}

/** Path of domino ids from `start` to `target` following edges, or null. */
async function findPath(client, start, target) {
  const { rows } = await client.query(
    `WITH RECURSIVE reach(id, path) AS (
       SELECT $1::uuid, ARRAY[$1::uuid]
       UNION ALL
       SELECT e.to_id, r.path || e.to_id FROM edges e JOIN reach r ON e.from_id = r.id
       WHERE NOT e.to_id = ANY(r.path)
     ) SELECT path FROM reach WHERE id = $2 LIMIT 1`,
    [start, target],
  );
  return rows[0]?.path ?? null;
}

// ---------------------------------------------------------------- moving a plan between workspaces

/**
 * Move a top-level plan (and everything under it) to another workspace the caller belongs to.
 * Dependencies that cross the plan's boundary can't span workspaces, so they are removed (and the
 * dominoes on both sides re-checked). Owners and assignees who aren't in the target are cleared:
 * ownership goes to the mover, assignments are dropped. Team links are dropped (teams are per workspace).
 * `ctx` is the source workspace, `target` a fresh context for the destination.
 */
export async function movePlan(client, ctx, target, rootId) {
  const root = await getDomino(client, ctx, rootId, { lock: true });
  if (root.parent_id) throw new AppError(422, 'not_a_plan', 'move the top-level plan; sub-dominoes move with it');
  const ids = (await client.query('SELECT descendant FROM domino_closure WHERE ancestor = $1', [rootId])).rows.map(
    (r) => r.descendant,
  );

  const crossing = (
    await client.query(
      `DELETE FROM edges WHERE (from_id = ANY($1)) <> (to_id = ANY($1)) AND (from_id = ANY($1) OR to_id = ANY($1))
       RETURNING from_id, to_id`,
      [ids],
    )
  ).rows;
  await client.query('UPDATE edges SET org_id = $2 WHERE from_id = ANY($1)', [ids, target.orgId]);

  const unassigned = (
    await client.query(
      `DELETE FROM assignments a WHERE a.domino_id = ANY($1)
         AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.org_id = $2 AND m.user_id = a.user_id)
       RETURNING a.user_id`,
      [ids, target.orgId],
    )
  ).rowCount;
  await client.query(
    `UPDATE dominoes d SET org_id = $2, team_id = NULL, version = version + 1,
       owner_id = CASE WHEN d.owner_id IS NULL
                         OR EXISTS (SELECT 1 FROM memberships m WHERE m.org_id = $2 AND m.user_id = d.owner_id)
                       THEN d.owner_id ELSE $3 END
     WHERE d.id = ANY($1)`,
    [ids, target.orgId, ctx.actorId],
  );
  await client.query('UPDATE alerts SET org_id = $2 WHERE domino_id = ANY($1)', [ids, target.orgId]);
  await client.query('DELETE FROM daily_picks WHERE domino_id = ANY($1)', [ids]);
  await client.query('UPDATE comments SET org_id = $2 WHERE domino_id = ANY($1)', [ids, target.orgId]);
  await client.query('UPDATE attachments SET org_id = $2 WHERE domino_id = ANY($1)', [ids, target.orgId]);
  await client.query('UPDATE forecast_snapshots SET org_id = $2 WHERE root_id = ANY($1)', [ids, target.orgId]);

  // Anything that was waiting on a removed dependency may stand up now.
  for (const e of crossing) {
    if (ids.includes(e.to_id)) await reevaluate(client, target, e.to_id, e.from_id);
    else await reevaluate(client, ctx, e.to_id, e.from_id);
  }
  await addEvent(client, ctx, 'plan.moved_out', null, { title: root.title, to: target.orgId, count: ids.length });
  await addEvent(client, target, 'plan.moved_in', rootId, { title: root.title, from: ctx.orgId, count: ids.length });
  return { moved: ids.length, dependenciesRemoved: crossing.length, assignmentsRemoved: unassigned };
}

// ---------------------------------------------------------------- habits (recurring dominoes)

/** SQL for the start of the current period of a habit, in a time zone (both are SQL expressions). */
export const periodStartSql = (recurrence, tz) =>
  `(date_trunc(CASE WHEN ${recurrence} = 'weekly' THEN 'week' ELSE 'day' END, now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz})`;

const TZ_OF = (userCol) => `coalesce((SELECT timezone FROM users WHERE id = ${userCol}), 'Africa/Dar_es_Salaam')`;

/** Record that a habit was done in this period (in the doer's time zone). */
async function logHabit(client, ctx, d) {
  await client.query(
    `INSERT INTO habit_log (domino_id, period, user_id)
     SELECT $1, date_trunc(CASE WHEN $2 = 'weekly' THEN 'week' ELSE 'day' END, now() AT TIME ZONE tz)::date, $3
     FROM (SELECT ${TZ_OF('$3::uuid')} AS tz) z
     ON CONFLICT (domino_id, period) DO NOTHING`,
    [d.id, d.recurrence, ctx.actorId],
  );
}

/**
 * Stand fallen habits back up once their period is over (a new day, or a new week for weekly ones),
 * in the owner's time zone. Points already earned are kept. Returns the ids renewed.
 */
export async function renewHabits(client, ctx) {
  const { rows } = await client.query(
    `SELECT d.* FROM dominoes d
     WHERE d.org_id = $1 AND d.recurrence IS NOT NULL AND d.archived_at IS NULL AND d.state = 'fallen'
       AND d.fell_at < ${periodStartSql('d.recurrence', TZ_OF('d.owner_id'))}
     FOR UPDATE`,
    [ctx.orgId],
  );
  const keep = ctx.keepCredits;
  ctx.keepCredits = true;
  try {
    for (const d of rows) {
      const stand = await canStand(client, d);
      await client.query(
        `UPDATE dominoes SET state = $2, exec_done = 0, progress = 0, fell_at = NULL, started_at = NULL,
           version = version + 1 WHERE id = $1`,
        [d.id, stand ? 'standing' : 'locked'],
      );
      await addEvent(client, ctx, 'habit.renewed', d.id, { title: d.title });
      await reevaluateSuccessors(client, ctx, d.id);
      await updateParent(client, ctx, d.parent_id);
    }
  } finally {
    ctx.keepCredits = keep;
  }
  return rows.map((d) => d.id);
}

// ---------------------------------------------------------------- sign-off (approvals)

export const APPROVAL_PROGRESS = 0.99;

async function requestApproval(client, ctx, d) {
  await client.query(
    `UPDATE dominoes SET exec_done = exec_required, progress = $2, approval_requested_at = now(),
       approval_requested_by = $3, version = version + 1 WHERE id = $1`,
    [d.id, APPROVAL_PROGRESS, ctx.actorId],
  );
  await addEvent(client, ctx, 'approval.requested', d.id, { title: d.title });
  await reevaluateSuccessors(client, ctx, d.id);
  await updateParent(client, ctx, d.parent_id);
  ctx.approvalRequested = [...(ctx.approvalRequested ?? []), d.id];
}

/** A lead signs off: the domino falls and the points go to whoever finished it. */
export async function approveDomino(client, ctx, id) {
  const d = await getDomino(client, ctx, id, { lock: true });
  if (!d.approval_requested_at) throw new AppError(409, 'not_awaiting', 'this domino is not waiting for sign-off');
  await client.query(
    'UPDATE dominoes SET approval_requested_at = NULL, approval_requested_by = NULL WHERE id = $1',
    [id],
  );
  await addEvent(client, ctx, 'approval.approved', id, { title: d.title, requestedBy: d.approval_requested_by });
  await fall(client, ctx, { ...d, exec_done: d.exec_required, progress: 1 }, d.approval_requested_by ?? ctx.actorId);
  return { requestedBy: d.approval_requested_by, title: d.title };
}

/** Sent back: the last execution is undone, with the reason left as a comment. */
export async function rejectDomino(client, ctx, id, reason) {
  const d = await getDomino(client, ctx, id, { lock: true });
  if (!d.approval_requested_at) throw new AppError(409, 'not_awaiting', 'this domino is not waiting for sign-off');
  const execDone = Math.max(0, d.exec_required - 1);
  await client.query(
    `UPDATE dominoes SET exec_done = $2, progress = $3, approval_requested_at = NULL, approval_requested_by = NULL,
       state = CASE WHEN $2 = 0 AND started_at IS NULL THEN 'standing' ELSE 'tipping' END, version = version + 1
     WHERE id = $1`,
    [id, execDone, execDone / d.exec_required],
  );
  await client.query(
    "INSERT INTO comments (org_id, domino_id, author_id, body, kind) VALUES ($1, $2, $3, $4, 'rejection')",
    [ctx.orgId, id, ctx.actorId, reason],
  );
  await addEvent(client, ctx, 'approval.rejected', id, { title: d.title, reason, requestedBy: d.approval_requested_by });
  await reevaluateSuccessors(client, ctx, id);
  await updateParent(client, ctx, d.parent_id);
  return { requestedBy: d.approval_requested_by, title: d.title };
}

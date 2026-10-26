import { forecastOrg } from './forecast.js';
// Leverage score v1 (spec section 5.2, without AI context fit yet):
//   S = impact × urgency × (1 + downstream_weight) / effort_remaining_hours
const DEFAULT_EFFORT_MIN = 30;
const PRODUCTIVE_HOURS_PER_DAY = 6;

export function buildGraph(dominoes, edges) {
  const byId = new Map(dominoes.map((d) => [d.id, d]));
  const succ = new Map();
  const children = new Map();
  for (const e of edges) {
    if (e.type === 'soft' || !byId.has(e.from_id) || !byId.has(e.to_id)) continue;
    if (!succ.has(e.from_id)) succ.set(e.from_id, []);
    succ.get(e.from_id).push(e.to_id);
  }
  for (const d of dominoes) {
    if (!d.parent_id) continue;
    if (!children.has(d.parent_id)) children.set(d.parent_id, []);
    children.get(d.parent_id).push(d.id);
  }
  return { byId, succ, children };
}

/** Everything this domino's fall pushes, directly or through its ancestors. */
export function downstream(graph, id) {
  const { byId, succ } = graph;
  const reached = new Map(); // id -> weight factor
  const visit = (start, factor) => {
    const stack = [...(succ.get(start) ?? [])];
    while (stack.length) {
      const next = stack.pop();
      if ((reached.get(next) ?? 0) >= factor) continue;
      reached.set(next, factor);
      stack.push(...(succ.get(next) ?? []));
    }
  };
  visit(id, 1);
  // Falling also advances ancestors, which push their own successors (half weight).
  let parent = byId.get(id)?.parent_id;
  while (parent) {
    visit(parent, 0.5);
    parent = byId.get(parent)?.parent_id;
  }
  let weight = 0;
  let direct = 0;
  const ids = [];
  for (const [rid, factor] of reached) {
    const d = byId.get(rid);
    if (!d || d.state === 'fallen') continue;
    weight += d.impact * factor;
    ids.push(rid);
  }
  const count = ids.length;
  for (const rid of succ.get(id) ?? []) if (byId.get(rid)?.state !== 'fallen') direct += 1;
  return { weight: Math.min(5, weight / 6), count, direct, ids };
}

// How much the priority you set moves a domino up or down the "do next" list.
export const PRIORITY_WEIGHT = { urgent: 2.5, high: 1.6, normal: 1, low: 0.5 };
const PRIORITY_RANK = { urgent: 4, high: 3, normal: 2, low: 1 };

export function scoreDomino(graph, d, now = Date.now(), critical = false) {
  const remaining = Math.max(1, d.exec_required - d.exec_done);
  const effortHours = Math.max(0.25, ((d.effort_est_min ?? DEFAULT_EFFORT_MIN) * remaining) / 60);
  let urgency = 1;
  let daysLeft = null;
  if (d.due_at) {
    daysLeft = (new Date(d.due_at).getTime() - now) / 864e5;
    const slack = daysLeft - effortHours / PRODUCTIVE_HOURS_PER_DAY;
    urgency = Math.min(3, 1 + Math.max(0, 1 - slack / 7));
  }
  const ds = downstream(graph, d.id);
  const prio = PRIORITY_WEIGHT[d.priority] ?? 1;
  const score = (d.impact * urgency * (1 + ds.weight) * (critical ? 1.5 : 1) * prio) / effortHours;

  const reasons = [];
  if (d.priority === 'urgent' || d.priority === 'high') reasons.push(`${d.priority} priority`);
  if (ds.count > 0) reasons.push(`pushes ${ds.count} domino${ds.count === 1 ? '' : 'es'} downstream`);
  if (daysLeft !== null) {
    reasons.push(daysLeft < 0 ? 'overdue' : `due in ${Math.ceil(daysLeft)} day${Math.ceil(daysLeft) === 1 ? '' : 's'}`);
  }
  if (critical) reasons.push('on the critical path');
  if (d.state === 'tipping') reasons.push('already in progress');
  if (effortHours <= 0.5) reasons.push(`quick win (~${Math.round(effortHours * 60)} min)`);
  if (d.impact >= 5) reasons.push('high impact');

  return {
    id: d.id,
    title: d.title,
    state: d.state,
    impact: d.impact,
    priority: d.priority ?? 'normal',
    score: Math.round(score * 100) / 100,
    downstream: ds.count,
    reason: reasons.join(' · ') || 'ready to go',
  };
}

/** Leaves on their plan's critical path (only plans with 2+ open items count). */
async function criticalIds(client, orgId) {
  try {
    const { model, cpm } = await forecastOrg(client, orgId);
    const out = new Set();
    for (const [id, c] of cpm) if (c.critical && model.openLeavesUnder(model.rootOf(id)).length > 1) out.add(id);
    return out;
  } catch {
    return new Set(); // forecasting must never break next-best
  }
}

export async function nextBest(client, { orgId, userId, limit = 3 }) {
  const dominoes = (
    await client.query(
      `SELECT d.id, d.parent_id, d.title, d.state, d.impact, d.priority, d.exec_required, d.exec_done, d.effort_est_min, d.due_at, d.seq,
              d.owner_id, coalesce(array_agg(a.user_id) FILTER (WHERE a.user_id IS NOT NULL), '{}') AS assignees
       FROM dominoes d LEFT JOIN assignments a ON a.domino_id = d.id
       WHERE d.org_id = $1 AND d.archived_at IS NULL GROUP BY d.id`,
      [orgId],
    )
  ).rows;
  const edges = (await client.query('SELECT from_id, to_id, type FROM edges WHERE org_id = $1', [orgId])).rows;
  const graph = buildGraph(dominoes, edges);
  const now = Date.now();
  const critical = await criticalIds(client, orgId);
  return dominoes
    .filter(
      (d) =>
        ['standing', 'tipping', 'stalled'].includes(d.state) &&
        !graph.children.has(d.id) &&
        // Mine: assigned to me, or owned by me and not handed to someone else, or nobody's yet.
        (d.assignees.includes(userId) ||
          (d.assignees.length === 0 && (d.owner_id === userId || d.owner_id === null))),
    )
    // Priority you set goes first (urgent → low); then a deadline (soonest first); then first in, first out.
    .sort(
      (a, b) =>
        (PRIORITY_RANK[b.priority] ?? 2) - (PRIORITY_RANK[a.priority] ?? 2) ||
        (a.due_at ? new Date(a.due_at) : Infinity) - (b.due_at ? new Date(b.due_at) : Infinity) ||
        Number(a.seq) - Number(b.seq),
    )
    .map((d) => scoreDomino(graph, d, now, critical.has(d.id)))
    .slice(0, limit);
}

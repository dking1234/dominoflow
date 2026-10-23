// Team assignment (spec 5.6): who should take a domino, and where work is piling up.
//   score = skill match × availability × on-time record
import { notify } from './reminders.js';
import { AppError } from './errors.js';
import { addEvent } from './context.js';

const DEFAULT_EFFORT_MIN = 30;

/** Remaining open effort (hours) and open leaf count per user. Shared work is split between assignees. */
export async function loadByUser(client, orgId) {
  const { rows } = await client.query(
    `SELECT d.id, d.owner_id, d.effort_est_min, d.exec_required, d.exec_done,
            coalesce(array_agg(a.user_id) FILTER (WHERE a.user_id IS NOT NULL), '{}') AS assignees
     FROM dominoes d LEFT JOIN assignments a ON a.domino_id = d.id
     WHERE d.org_id = $1 AND d.archived_at IS NULL AND d.state <> 'fallen'
       AND NOT EXISTS (SELECT 1 FROM dominoes c WHERE c.parent_id = d.id AND c.archived_at IS NULL)
     GROUP BY d.id`,
    [orgId],
  );
  const load = new Map();
  for (const d of rows) {
    const people = d.assignees.length ? d.assignees : d.owner_id ? [d.owner_id] : [];
    if (!people.length) continue;
    const hours = ((d.effort_est_min ?? DEFAULT_EFFORT_MIN) * Math.max(1, d.exec_required - d.exec_done)) / 60;
    for (const p of people) {
      const cur = load.get(p) ?? { openHours: 0, openCount: 0 };
      cur.openHours += hours / people.length;
      cur.openCount += 1;
      load.set(p, cur);
    }
  }
  return load;
}

/** Share of falls in the last 90 days that landed on time (no due date counts as on time). */
async function onTimeRates(client, orgId) {
  const { rows } = await client.query(
    `SELECT l.user_id,
            count(*)::int AS falls,
            count(*) FILTER (WHERE d.due_at IS NULL OR d.fell_at <= d.due_at)::int AS on_time
     FROM reward_ledger l JOIN dominoes d ON d.id = l.domino_id
     WHERE l.org_id = $1 AND l.kind = 'fall' AND l.status <> 'reversed' AND l.created_at > now() - interval '90 days'
     GROUP BY l.user_id`,
    [orgId],
  );
  return new Map(rows.map((r) => [r.user_id, r]));
}

export function scoreCandidate({ skillsNeeded, user, load, record }) {
  const have = new Set(user.skills ?? []);
  const matched = skillsNeeded.filter((s) => have.has(s));
  const skill = skillsNeeded.length ? (matched.length + 1) / (skillsNeeded.length + 1) : 1;
  const openHours = load?.openHours ?? 0;
  const loadRatio = Math.min(1, openHours / Math.max(1, user.capacity_hours_week));
  const availability = 1 - 0.8 * loadRatio;
  const rate = record && record.falls >= 3 ? record.on_time / record.falls : null;
  const success = rate === null ? 0.9 : 0.5 + 0.5 * rate;
  const score = Math.round(skill * availability * success * 1000) / 1000;

  const reasons = [];
  if (skillsNeeded.length) {
    reasons.push(matched.length ? `has ${matched.join(', ')}` : `missing ${skillsNeeded.join(', ')}`);
  }
  reasons.push(`${Math.round(openHours)}h open of ${user.capacity_hours_week}h/week`);
  if (rate !== null) reasons.push(`${Math.round(rate * 100)}% on time`);
  return { score, skill, availability, success, openHours: Math.round(openHours * 10) / 10, reason: reasons.join(' · ') };
}

/** Rank the people who could take a domino (team members first when it belongs to a team). */
export async function suggestAssignees(client, orgId, dominoId, limit = 5) {
  const d = (
    await client.query('SELECT id, team_id, skills FROM dominoes WHERE id = $1 AND org_id = $2 AND archived_at IS NULL', [
      dominoId,
      orgId,
    ])
  ).rows[0];
  if (!d) throw new AppError(404, 'not_found', 'domino not found');
  const users = (
    await client.query(
      `SELECT u.id, u.name, m.role, u.skills, u.capacity_hours_week, tm.role AS team_role
       FROM memberships m JOIN users u ON u.id = m.user_id
       LEFT JOIN team_members tm ON tm.user_id = u.id AND tm.team_id = $2
       WHERE m.org_id = $1 AND m.role <> 'viewer' AND (tm.role IS NULL OR tm.role <> 'viewer')`,
      [orgId, d.team_id],
    )
  ).rows;
  const load = await loadByUser(client, orgId);
  const records = await onTimeRates(client, orgId);
  return users
    .map((u) => ({
      userId: u.id,
      name: u.name,
      inTeam: Boolean(u.team_role),
      ...scoreCandidate({ skillsNeeded: d.skills, user: u, load: load.get(u.id), record: records.get(u.id) }),
    }))
    .sort((a, b) => Number(b.inTeam && d.team_id !== null) - Number(a.inTeam && d.team_id !== null) || b.score - a.score)
    .slice(0, limit);
}

export async function setAssignees(client, ctx, dominoId, userIds) {
  const unique = [...new Set(userIds)];
  if (unique.length) {
    const { rows } = await client.query(
      "SELECT user_id FROM memberships WHERE org_id = $1 AND user_id = ANY($2) AND role <> 'viewer'",
      [ctx.orgId, unique],
    );
    if (rows.length !== unique.length) throw new AppError(422, 'bad_assignee', 'assignees must be non-viewer members of this workspace');
  }
  const before = new Set((await client.query('SELECT user_id FROM assignments WHERE domino_id = $1', [dominoId])).rows.map((r) => r.user_id));
  await client.query('DELETE FROM assignments WHERE domino_id = $1', [dominoId]);
  for (const u of unique) await client.query('INSERT INTO assignments (domino_id, user_id) VALUES ($1, $2)', [dominoId, u]);
  await addEvent(client, ctx, 'domino.assigned', dominoId, { userIds: unique });
  // Tell the people newly put on it (not whoever assigned themselves).
  const added = unique.filter((u) => !before.has(u) && u !== ctx.actorId);
  if (added.length) {
    const d = (await client.query('SELECT d.title, u.name AS by FROM dominoes d LEFT JOIN users u ON u.id = $2 WHERE d.id = $1', [dominoId, ctx.actorId])).rows[0];
    for (const userId of added) {
      const n = await notify(client, { userId, orgId: ctx.orgId, dominoId, kind: 'assigned', title: `${d?.by ?? 'Someone'} assigned you: ${d?.title ?? 'a task'}` });
      ctx.notifications?.push(n);
    }
  }
  return unique;
}

/**
 * Where work is piling up: one person holding > 40% of a plan's open effort
 * (with 3+ open items), or open effort above someone's weekly capacity.
 */
export async function workloadInsights(client, orgId) {
  const users = (
    await client.query(
      'SELECT u.id, u.name, u.capacity_hours_week FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = $1',
      [orgId],
    )
  ).rows;
  const byUser = new Map(users.map((u) => [u.id, u]));
  const load = await loadByUser(client, orgId);
  const warnings = [];
  for (const [userId, l] of load) {
    const u = byUser.get(userId);
    if (u && l.openHours > u.capacity_hours_week) {
      warnings.push({
        kind: 'overload',
        userId,
        name: u.name,
        openHours: Math.round(l.openHours),
        capacity: u.capacity_hours_week,
        message: `${u.name} has ${Math.round(l.openHours)}h of open work against ${u.capacity_hours_week}h/week.`,
      });
    }
  }
  // Concentration per top-level plan.
  const { rows } = await client.query(
    `SELECT r.id AS root_id, r.title AS root_title, d.owner_id, d.effort_est_min, d.exec_required, d.exec_done,
            coalesce(array_agg(a.user_id) FILTER (WHERE a.user_id IS NOT NULL), '{}') AS assignees
     FROM dominoes r
     JOIN domino_closure c ON c.ancestor = r.id
     JOIN dominoes d ON d.id = c.descendant
     LEFT JOIN assignments a ON a.domino_id = d.id
     WHERE r.org_id = $1 AND r.parent_id IS NULL AND r.archived_at IS NULL AND r.state <> 'fallen'
       AND d.archived_at IS NULL AND d.state <> 'fallen'
       AND NOT EXISTS (SELECT 1 FROM dominoes k WHERE k.parent_id = d.id AND k.archived_at IS NULL)
     GROUP BY r.id, r.title, d.id`,
    [orgId],
  );
  const plans = new Map();
  for (const r of rows) {
    const plan = plans.get(r.root_id) ?? { title: r.root_title, total: 0, items: 0, people: new Map() };
    const people = r.assignees.length ? r.assignees : r.owner_id ? [r.owner_id] : [];
    const hours = ((r.effort_est_min ?? DEFAULT_EFFORT_MIN) * Math.max(1, r.exec_required - r.exec_done)) / 60;
    plan.total += hours;
    plan.items += 1;
    for (const p of people) {
      const cur = plan.people.get(p) ?? { hours: 0, items: 0 };
      cur.hours += hours / people.length;
      cur.items += 1;
      plan.people.set(p, cur);
    }
    plans.set(r.root_id, plan);
  }
  for (const [rootId, plan] of plans) {
    if (plan.items < 4 || plan.people.size < 1) continue;
    for (const [userId, p] of plan.people) {
      const share = p.hours / plan.total;
      if (share > 0.4 && p.items >= 3 && plan.people.size >= 2) {
        const u = byUser.get(userId);
        warnings.push({
          kind: 'concentration',
          rootId,
          rootTitle: plan.title,
          userId,
          name: u?.name,
          share: Math.round(share * 100) / 100,
          message: `${u?.name ?? 'One person'} holds ${Math.round(share * 100)}% of the open work in “${plan.title}”.`,
        });
      }
    }
  }
  return warnings;
}

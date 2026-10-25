// Company report: delivery, prediction (forecasts, critical path, risk), people, teams, quality and
// what to do next — for one period compared with the one before it. Optionally scoped to one team.
import { timing, dataHealth, trainingReadiness } from './insights.js';
import { forecastOrg, summarize, driver, accuracy } from './forecast.js';
import { loadByUser } from './assign.js';
import { localToday } from './personal.js';

const DAY = 864e5;
const r1 = (x) => (x == null || Number.isNaN(x) ? null : Math.round(x * 10) / 10);
const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);
const delta = (cur, prev) => (prev ? Math.round(((cur - prev) / prev) * 100) : cur ? null : 0);
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Period presets → { from, to } as local YYYY-MM-DD (inclusive). */
export function resolvePeriod(preset, today, from, to) {
  const d = (s) => new Date(`${s}T00:00:00Z`);
  const iso = (x) => x.toISOString().slice(0, 10);
  const t = d(today);
  const add = (x, n) => new Date(x.getTime() + n * DAY);
  const monday = add(t, -((t.getUTCDay() + 6) % 7));
  switch (preset) {
    case 'this-week':
      return { from: iso(monday), to: today, label: 'This week' };
    case 'last-week':
      return { from: iso(add(monday, -7)), to: iso(add(monday, -1)), label: 'Last week' };
    case 'this-month':
      return { from: `${today.slice(0, 7)}-01`, to: today, label: 'This month' };
    case 'last-month': {
      const first = d(`${today.slice(0, 7)}-01`);
      const lastPrev = add(first, -1);
      return { from: `${iso(lastPrev).slice(0, 7)}-01`, to: iso(lastPrev), label: 'Last month' };
    }
    case 'this-quarter': {
      const q = Math.floor(t.getUTCMonth() / 3) * 3;
      return { from: `${today.slice(0, 4)}-${String(q + 1).padStart(2, '0')}-01`, to: today, label: 'This quarter' };
    }
    case 'last-90':
      return { from: iso(add(t, -89)), to: today, label: 'Last 90 days' };
    case 'all-time':
      return { from: from && from <= today ? from : iso(add(t, -364)), to: today, label: 'All time' };
    case 'custom':
      if (from && to && from <= to) return { from, to, label: 'Custom' };
      break;
    default:
  }
  return { from: iso(add(t, -29)), to: today, label: 'Last 30 days' };
}

export async function companyReport(client, { orgId, userId, preset = 'last-30', from, to, teamId = null }) {
  const { today, tz } = await localToday(client, userId);
  if (preset === 'all-time') {
    // From the first thing ever created in the workspace.
    const first = (await client.query('SELECT (min(created_at) AT TIME ZONE $2)::date::text AS d FROM dominoes WHERE org_id = $1', [orgId, tz])).rows[0].d;
    from = first ?? today;
  }
  const period = resolvePeriod(preset, today, from, to);
  const days = Math.round((Date.parse(`${period.to}T00:00:00Z`) - Date.parse(`${period.from}T00:00:00Z`)) / DAY) + 1;
  const prevTo = new Date(Date.parse(`${period.from}T00:00:00Z`) - DAY).toISOString().slice(0, 10);
  const prevFrom = new Date(Date.parse(`${period.from}T00:00:00Z`) - days * DAY).toISOString().slice(0, 10);
  const range = (
    await client.query(
      `SELECT ($1::date)::timestamp AT TIME ZONE $4 AS start, (($2::date) + 1)::timestamp AT TIME ZONE $4 AS "end",
              ($3::date)::timestamp AT TIME ZONE $4 AS pstart`,
      [period.from, period.to, prevFrom, tz],
    )
  ).rows[0];
  const org = (await client.query('SELECT id, name, kind FROM orgs WHERE id = $1', [orgId])).rows[0];
  const team = teamId ? (await client.query('SELECT id, name FROM teams WHERE id = $1 AND org_id = $2', [teamId, orgId])).rows[0] ?? null : null;
  const tId = team?.id ?? null;

  // Every query runs over the same scope: the workspace, or one team's dominoes.
  const S = `s AS (
    SELECT d.*, NOT EXISTS (SELECT 1 FROM dominoes k WHERE k.parent_id = d.id AND k.archived_at IS NULL) AS is_leaf
    FROM dominoes d WHERE d.org_id = $1 AND d.archived_at IS NULL AND ($2::uuid IS NULL OR d.team_id = $2))`;
  const q = async (sql, extra = []) => (await client.query(`WITH ${S} ${sql}`, [orgId, tId, ...extra])).rows;
  const P = [range.pstart, range.end, tz]; // $3 previous-period start, $4 end, $5 time zone
  const C = [range.start, range.end]; // $3 start, $4 end (current period only)
  const inCur = (t) => t >= range.start && t < range.end;

  // ---- people in scope
  const people = (
    await client.query(
      `SELECT u.id, u.name, m.role, u.capacity_hours_week,
              CASE WHEN u.avatar_key IS NOT NULL THEN '/api/v1/avatars/' || u.avatar_key END AS avatar
       FROM memberships m JOIN users u ON u.id = m.user_id
       WHERE m.org_id = $1 AND ($2::uuid IS NULL OR u.id IN (SELECT user_id FROM team_members WHERE team_id = $2))
       ORDER BY u.name`,
      [orgId, tId],
    )
  ).rows;
  const pIds = people.map((p) => p.id);

  // ---- delivery: falls, new work, executions (current + previous period), by day
  const falls = await q(
    `SELECT e.domino_id, e.created_at, s.due_at, to_char(e.created_at AT TIME ZONE $5, 'YYYY-MM-DD') AS day
     FROM events e JOIN s ON s.id = e.domino_id
     WHERE e.org_id = $1 AND e.type = 'domino.fell' AND s.is_leaf AND e.created_at >= $3 AND e.created_at < $4`,
    P,
  );
  const created = await q(
    `SELECT s.created_at, to_char(s.created_at AT TIME ZONE $5, 'YYYY-MM-DD') AS day FROM s
     WHERE s.is_leaf AND s.created_at >= $3 AND s.created_at < $4`,
    P,
  );
  const execs = await q(
    `SELECT x.user_id, x.created_at, x.minutes_spent, to_char(x.created_at AT TIME ZONE $5, 'YYYY-MM-DD') AS day
     FROM executions x JOIN s ON s.id = x.domino_id WHERE x.created_at >= $3 AND x.created_at < $4`,
    P,
  );
  // Who finished what: the fall credit goes to the person who did the last execution.
  const credits = await q(
    `SELECT l.user_id, l.created_at, l.points, l.status, s.id AS domino_id, s.due_at, s.started_at, s.fell_at
     FROM reward_ledger l JOIN s ON s.id = l.domino_id
     WHERE l.org_id = $1 AND l.kind = 'fall' AND l.status <> 'reversed' AND l.created_at >= $3 AND l.created_at < $4`,
    [range.pstart, range.end],
  );
  const points = await q(
    `SELECT l.user_id, sum(l.points)::int AS pts FROM reward_ledger l
     WHERE l.org_id = $1 AND l.status = 'settled' AND l.created_at >= $3 AND l.created_at < $4
       AND ($2::uuid IS NULL OR l.domino_id IN (SELECT id FROM s)) GROUP BY l.user_id`,
    C,
  );
  const events = await q(
    `SELECT e.type, e.actor_id, e.created_at FROM events e JOIN s ON s.id = e.domino_id
     WHERE e.org_id = $1 AND e.type = ANY('{approval.approved,approval.rejected,approval.requested,domino.reopened,domino.blocked,comment.added,attachment.added}')
       AND e.created_at >= $3 AND e.created_at < $4`,
    [range.pstart, range.end],
  );
  const focus = await q(
    `SELECT f.user_id, sum(f.minutes)::int AS minutes, count(*)::int AS sessions FROM focus_sessions f
     WHERE f.org_id = $1 AND f.ended_at >= $3 AND f.ended_at < $4 AND ($2::uuid IS NULL OR f.domino_id IN (SELECT id FROM s))
     GROUP BY f.user_id`,
    C,
  );
  const habits = await q(
    `SELECT count(*) FILTER (WHERE s.recurrence IS NOT NULL AND s.is_leaf)::int AS habits,
            (SELECT count(*)::int FROM habit_log h JOIN s s2 ON s2.id = h.domino_id WHERE h.created_at >= $3 AND h.created_at < $4) AS done
     FROM s`,
    [range.start, range.end],
  );

  // ---- state right now
  const leaves = await q(
    `SELECT s.id, s.title, s.state, s.due_at, s.parent_id, s.team_id, s.owner_id, s.approval_requested_at, s.created_at, s.started_at,
            s.effort_est_min, s.exec_required, s.exec_done, s.level,
            EXISTS (SELECT 1 FROM reward_ledger rl WHERE rl.domino_id = s.id AND rl.status = 'pending') AS pending_review,
            coalesce((SELECT array_agg(a.user_id) FROM assignments a WHERE a.domino_id = s.id), '{}') AS assignees,
            (SELECT max(x.created_at) FROM executions x WHERE x.domino_id = s.id) AS last_exec
     FROM s WHERE s.is_leaf`,
  );
  const nowMs = Date.now();
  const open = leaves.filter((d) => d.state !== 'fallen');
  const doersOf = (d) => (d.assignees.length ? d.assignees : d.owner_id ? [d.owner_id] : []);
  const overdue = open.filter((d) => d.due_at && Date.parse(d.due_at) < nowMs);

  // ---- KPIs
  const fallsCur = falls.filter((f) => inCur(f.created_at));
  const fallsPrev = falls.filter((f) => !inCur(f.created_at));
  const withDue = (xs) => xs.filter((f) => f.due_at);
  const onTime = (xs) => withDue(xs).filter((f) => f.created_at <= f.due_at).length;
  const execCur = execs.filter((x) => inCur(x.created_at));
  const execPrev = execs.filter((x) => !inCur(x.created_at));
  const createdCur = created.filter((c) => inCur(c.created_at));
  const createdPrev = created.filter((c) => !inCur(c.created_at));
  const cycles = (xs) => xs.filter((c) => c.started_at && c.fell_at).map((c) => (Date.parse(c.fell_at) - Date.parse(c.started_at)) / 3600e3);
  const creditsCur = credits.filter((c) => inCur(c.created_at));
  const creditsPrev = credits.filter((c) => !inCur(c.created_at));
  const evCount = (type, cur = true) => events.filter((e) => e.type === type && inCur(e.created_at) === cur).length;
  const weeks = days / 7;
  const doneAll = leaves.length - open.length;

  const kpis = {
    completed: { value: fallsCur.length, previous: fallsPrev.length, delta: delta(fallsCur.length, fallsPrev.length) },
    created: { value: createdCur.length, previous: createdPrev.length, delta: delta(createdCur.length, createdPrev.length) },
    executions: { value: execCur.length, previous: execPrev.length, delta: delta(execCur.length, execPrev.length) },
    onTimeRate: {
      value: pct(onTime(fallsCur), withDue(fallsCur).length),
      previous: pct(onTime(fallsPrev), withDue(fallsPrev).length),
      withDeadline: withDue(fallsCur).length,
    },
    cycleTimeHours: { value: r1(median(cycles(creditsCur))), previous: r1(median(cycles(creditsPrev))) },
    throughputPerWeek: { value: r1(fallsCur.length / weeks), previous: r1(fallsPrev.length / weeks) },
    completion: { value: pct(doneAll, leaves.length), done: doneAll, total: leaves.length },
    open: open.length,
    overdue: overdue.length,
    blocked: open.filter((d) => d.state === 'blocked').length,
    waiting: open.filter((d) => d.state === 'locked').length,
    stalled: open.filter((d) => d.state === 'stalled').length,
    netFlow: fallsCur.length - createdCur.length,
    focusMinutes: focus.reduce((t, f) => t + f.minutes, 0),
    points: points.reduce((t, p) => t + p.pts, 0),
  };

  // ---- trend (daily for short periods, weekly otherwise)
  const weekly = days > 35;
  const monthly = days > 400;
  const step = monthly ? 30 : weekly ? 7 : 1;
  const buckets = [];
  for (let i = 0; i < days; i += step) {
    const start = new Date(Date.parse(`${period.from}T00:00:00Z`) + i * DAY).toISOString().slice(0, 10);
    const end = new Date(Date.parse(`${period.from}T00:00:00Z`) + Math.min(days, i + step) * DAY - DAY).toISOString().slice(0, 10);
    buckets.push({ from: start, to: end, completed: 0, created: 0, executions: 0 });
  }
  const bucketOf = (day) => buckets.find((b) => day >= b.from && day <= b.to);
  for (const f of fallsCur) bucketOf(f.day) && (bucketOf(f.day).completed += 1);
  for (const c of createdCur) bucketOf(c.day) && (bucketOf(c.day).created += 1);
  for (const x of execCur) bucketOf(x.day) && (bucketOf(x.day).executions += 1);

  // ---- prediction: forecasts per plan, critical path, drivers
  const f = await forecastOrg(client, orgId);
  const alerts = await q(
    `SELECT al.id, al.kind, al.severity, al.message, al.created_at, al.domino_id, s.title
     FROM alerts al JOIN s ON s.id = al.domino_id WHERE al.resolved_at IS NULL ORDER BY al.created_at`,
  );
  const closure = await q(
    `SELECT c.ancestor, c.descendant FROM domino_closure c JOIN s ON s.id = c.descendant WHERE c.depth > 0`,
  );
  const under = new Map();
  for (const c of closure) (under.get(c.ancestor) ?? under.set(c.ancestor, new Set()).get(c.ancestor)).add(c.descendant);
  const roots = (await q(`SELECT s.id, s.title, s.level, s.state, s.due_at, s.progress, s.owner_id, s.team_id FROM s WHERE s.parent_id IS NULL OR s.parent_id NOT IN (SELECT id FROM s) ORDER BY s.seq`))
    .filter((r) => under.has(r.id)); // plans = roots with something inside
  const nameOf = new Map(people.map((p) => [p.id, p.name]));
  const allNames = new Map([...f.model.people.values()].map((p) => [p.id, p.name]));
  const fallsByDomino = new Set(fallsCur.map((x) => x.domino_id));
  const portfolio = roots.map((r) => {
    const kids = under.get(r.id);
    const leafKids = leaves.filter((l) => kids.has(l.id));
    const doneKids = leafKids.filter((l) => l.state === 'fallen').length;
    const s = f.model.byId.has(r.id) ? summarize(f.model, f.sim, r.id) : { done: r.state === 'fallen' };
    const crit = s.done
      ? []
      : f.model
          .openLeavesUnder(r.id)
          .filter((id) => f.cpm.get(id)?.critical)
          .map((id) => {
            const leaf = f.model.leaves[f.model.leafIndex.get(id)];
            return { id, title: leaf.title, who: leaf.doers.map((p) => allNames.get(p)).filter(Boolean), slackDays: r1(f.cpm.get(id).slack) };
          });
    const drv = s.done ? null : driver(f.model, f.base, r.id);
    const risks = alerts.filter((a) => kids.has(a.domino_id) || a.domino_id === r.id).length;
    let status = 'no-deadline';
    if (s.done || r.state === 'fallen') status = 'done';
    else if (r.due_at && Date.parse(r.due_at) < nowMs) status = 'late';
    else if (s.onTime != null) status = s.onTime >= 0.8 ? 'on-track' : s.onTime >= 0.5 ? 'at-risk' : 'off-track';
    return {
      id: r.id,
      title: r.title,
      level: r.level,
      owner: allNames.get(r.owner_id) ?? null,
      progress: Math.round(Number(r.progress) * 100),
      tasks: leafKids.length,
      done: doneKids,
      overdue: leafKids.filter((l) => l.state !== 'fallen' && l.due_at && Date.parse(l.due_at) < nowMs).length,
      completedInPeriod: leafKids.filter((l) => fallsByDomino.has(l.id)).length,
      dueAt: r.due_at,
      p50: s.p50 ?? null,
      p90: s.p90 ?? null,
      onTimeChance: s.onTime ?? null,
      status,
      risks,
      critical: crit.slice(0, 5),
      criticalCount: crit.length,
      driver: drv ? { title: drv.title, person: drv.personName, waitsForPersonDays: drv.waitsForPersonDays } : null,
    };
  });
  const STATUS_ORDER = { late: 0, 'off-track': 1, 'at-risk': 2, 'on-track': 3, 'no-deadline': 4, done: 5 };
  portfolio.sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || (a.p90 ?? '').localeCompare(b.p90 ?? ''));
  const acc = await accuracy(client, orgId);
  const prediction = {
    plans: portfolio.length,
    onTrack: portfolio.filter((p) => p.status === 'on-track').length,
    atRisk: portfolio.filter((p) => p.status === 'at-risk').length,
    offTrack: portfolio.filter((p) => p.status === 'off-track' || p.status === 'late').length,
    criticalItems: portfolio.reduce((t, p) => t + p.criticalCount, 0),
    accuracy: { plans: acc.plans, checks: acc.checks, hitRate: acc.hitRate == null ? null : Math.round(acc.hitRate * 100) },
    generatedAt: f.generatedAt,
    runs: f.runs,
  };

  // ---- risks
  const SEV = { high: 0, medium: 1, low: 2 };
  const risks = {
    open: alerts.length,
    bySeverity: { high: 0, medium: 0, low: 0, ...Object.fromEntries(['high', 'medium', 'low'].map((k) => [k, alerts.filter((a) => a.severity === k).length])) },
    byKind: Object.fromEntries(['stalled', 'drifting', 'overdue', 'at_risk'].map((k) => [k, alerts.filter((a) => a.kind === k).length])),
    items: alerts
      .sort((a, b) => SEV[a.severity] - SEV[b.severity] || Date.parse(a.created_at) - Date.parse(b.created_at))
      .slice(0, 15)
      .map((a) => ({ id: a.id, dominoId: a.domino_id, title: a.title, kind: a.kind, severity: a.severity, message: a.message, ageDays: Math.floor((nowMs - Date.parse(a.created_at)) / DAY) })),
  };

  // ---- people
  const load = await loadByUser(client, orgId);
  const pts = new Map(points.map((p) => [p.user_id, p.pts]));
  const foc = new Map(focus.map((x) => [x.user_id, x]));
  const peopleRows = people.map((p) => {
    const mine = creditsCur.filter((c) => c.user_id === p.id);
    const dueOnes = mine.filter((c) => c.due_at);
    const openMine = open.filter((d) => doersOf(d).includes(p.id));
    const l = load.get(p.id) ?? { openHours: 0, openCount: 0 };
    return {
      id: p.id,
      name: p.name,
      role: p.role,
      avatar: p.avatar,
      completed: mine.length,
      completedPrev: creditsPrev.filter((c) => c.user_id === p.id).length,
      executions: execCur.filter((x) => x.user_id === p.id).length,
      onTimeRate: pct(dueOnes.filter((c) => c.fell_at && c.fell_at <= c.due_at).length, dueOnes.length),
      cycleTimeHours: r1(median(cycles(mine))),
      open: openMine.length,
      overdue: openMine.filter((d) => d.due_at && Date.parse(d.due_at) < nowMs).length,
      blocked: openMine.filter((d) => d.state === 'blocked' || d.state === 'stalled').length,
      openHours: r1(l.openHours),
      capacityHours: p.capacity_hours_week,
      utilization: pct(l.openHours, p.capacity_hours_week),
      points: pts.get(p.id) ?? 0,
      focusMinutes: foc.get(p.id)?.minutes ?? 0,
      comments: events.filter((e) => e.type === 'comment.added' && e.actor_id === p.id && inCur(e.created_at)).length,
      signoffsGiven: events.filter((e) => e.type === 'approval.approved' && e.actor_id === p.id && inCur(e.created_at)).length,
    };
  });
  peopleRows.sort((a, b) => b.completed - a.completed || b.executions - a.executions);

  // ---- teams (only for the whole workspace)
  let teams = [];
  if (!tId) {
    const ts = (await client.query(
      `SELECT t.id, t.name, (SELECT count(*)::int FROM team_members tm WHERE tm.team_id = t.id) AS members FROM teams t WHERE t.org_id = $1 ORDER BY t.name`,
      [orgId],
    )).rows;
    teams = ts.map((t) => {
      const ls = leaves.filter((l) => l.team_id === t.id);
      const os = ls.filter((l) => l.state !== 'fallen');
      return {
        id: t.id,
        name: t.name,
        members: t.members,
        tasks: ls.length,
        open: os.length,
        overdue: os.filter((l) => l.due_at && Date.parse(l.due_at) < nowMs).length,
        completedInPeriod: ls.filter((l) => fallsByDomino.has(l.id)).length,
        completion: pct(ls.length - os.length, ls.length),
      };
    });
    const none = leaves.filter((l) => !l.team_id);
    if (teams.length && none.length) {
      const os = none.filter((l) => l.state !== 'fallen');
      teams.push({ id: null, name: 'No team', members: null, tasks: none.length, open: os.length, overdue: os.filter((l) => l.due_at && Date.parse(l.due_at) < nowMs).length, completedInPeriod: none.filter((l) => fallsByDomino.has(l.id)).length, completion: pct(none.length - os.length, none.length) });
    }
  }

  // ---- quality
  const approved = evCount('approval.approved');
  const rejected = evCount('approval.rejected');
  const quality = {
    signoffsApproved: approved,
    signoffsSentBack: rejected,
    sentBackRate: pct(rejected, approved + rejected),
    awaitingSignoff: open.filter((d) => d.approval_requested_at).length,
    awaitingVerification: leaves.filter((d) => d.pending_review).length,
    reopened: evCount('domino.reopened'),
    reopenedPrev: evCount('domino.reopened', false),
    blockedEvents: evCount('domino.blocked'),
    comments: evCount('comment.added'),
    files: evCount('attachment.added'),
    habits: { count: habits[0].habits, completions: habits[0].done },
  };

  // ---- upcoming deadlines (next 14 days)
  const upcoming = open
    .filter((d) => d.due_at && Date.parse(d.due_at) >= nowMs && Date.parse(d.due_at) <= nowMs + 14 * DAY)
    .sort((a, b) => Date.parse(a.due_at) - Date.parse(b.due_at))
    .slice(0, 15)
    .map((d) => ({ id: d.id, title: d.title, dueAt: d.due_at, state: d.state, who: doersOf(d).map((u) => allNames.get(u)).filter(Boolean) }));
  const overdueList = overdue
    .sort((a, b) => Date.parse(a.due_at) - Date.parse(b.due_at))
    .slice(0, 15)
    .map((d) => ({ id: d.id, title: d.title, dueAt: d.due_at, daysLate: Math.ceil((nowMs - Date.parse(d.due_at)) / DAY), who: doersOf(d).map((u) => allNames.get(u)).filter(Boolean) }));

  const report = {
    meta: {
      workspace: org.name,
      kind: org.kind,
      team: team ? { id: team.id, name: team.name } : null,
      period: { ...period, days, preset, previous: { from: prevFrom, to: prevTo } },
      timezone: tz,
      generatedAt: new Date().toISOString(),
      granularity: monthly ? 'month' : weekly ? 'week' : 'day',
    },
    kpis,
    trend: buckets,
    prediction,
    portfolio,
    risks,
    people: peopleRows,
    teams,
    quality,
    upcoming,
    overdue: overdueList,
    timing: await timing(client, { orgId, teamId: tId, start: range.start, end: range.end }),
    dataHealth: await dataHealth(client, { orgId, teamId: tId }),
    training: await trainingReadiness(client, { orgId }),
  };
  report.findings = findings(report);
  report.summary = summaryText(report);
  return report;
}

/** Plain-language highlights, concerns and recommendations from the numbers. */
export function findings(r) {
  const k = r.kpis;
  const good = [];
  const watch = [];
  const actions = [];
  if (k.completed.delta != null && k.completed.delta > 0) good.push(`Delivery is up ${k.completed.delta}%: ${k.completed.value} tasks finished vs ${k.completed.previous} the period before.`);
  if (k.completed.delta != null && k.completed.delta < -15) watch.push(`Delivery is down ${Math.abs(k.completed.delta)}%: ${k.completed.value} tasks finished vs ${k.completed.previous}.`);
  if (k.onTimeRate.value != null) (k.onTimeRate.value >= 80 ? good : watch).push(`${k.onTimeRate.value}% of tasks with a deadline finished on time (${k.onTimeRate.withDeadline} had one).`);
  if (k.netFlow < 0) watch.push(`More work came in than went out: ${r.kpis.created.value} new vs ${k.completed.value} finished, so the backlog grew by ${-k.netFlow}.`);
  else if (k.completed.value) good.push(`The backlog shrank by ${k.netFlow} (${k.completed.value} finished, ${k.created.value} new).`);
  const late = r.portfolio.filter((p) => p.status === 'late' || p.status === 'off-track');
  for (const p of late.slice(0, 3)) {
    watch.push(`**${p.title}** is ${p.status === 'late' ? 'past its deadline' : `unlikely to make its deadline (${Math.round((p.onTimeChance ?? 0) * 100)}% chance)`}${p.p90 ? `; 90% forecast ${new Date(p.p90).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}` : ''}.`);
    if (p.driver) actions.push(`Unblock **${p.driver.title}** in ${p.title}${p.driver.person ? ` (${p.driver.person}${p.driver.waitsForPersonDays > 0 ? `, waiting ${p.driver.waitsForPersonDays} days for them to be free` : ''})` : ''}: it sets the finish date.`);
  }
  const onTrack = r.portfolio.filter((p) => p.status === 'on-track').length;
  if (onTrack) good.push(`${onTrack} plan${onTrack === 1 ? ' is' : 's are'} on track to meet the deadline.`);
  const over = r.people.filter((p) => p.utilization != null && p.utilization > 100);
  for (const p of over.slice(0, 3)) actions.push(`Rebalance **${p.name}**: ${p.openHours}h of open work for ${p.capacityHours}h a week (${p.utilization}%).`);
  const idle = r.people.filter((p) => p.open === 0 && p.role !== 'viewer');
  if (idle.length && over.length) actions.push(`${idle.map((p) => p.name).join(', ')} ${idle.length === 1 ? 'has' : 'have'} nothing open and could take some of it.`);
  if (k.overdue) {
    watch.push(`${k.overdue} task${k.overdue === 1 ? ' is' : 's are'} overdue.`);
    actions.push(`Agree new dates or owners for the ${k.overdue} overdue task${k.overdue === 1 ? '' : 's'}.`);
  }
  if (r.risks.bySeverity.high) watch.push(`${r.risks.bySeverity.high} high-severity risk alert${r.risks.bySeverity.high === 1 ? '' : 's'} open.`);
  if (k.blocked + k.stalled) actions.push(`Clear ${k.blocked} blocked and ${k.stalled} stalled task${k.blocked + k.stalled === 1 ? '' : 's'}.`);
  if (r.quality.sentBackRate != null && r.quality.sentBackRate > 25) watch.push(`${r.quality.sentBackRate}% of sign-offs were sent back; agree clearer "done" criteria.`);
  if (r.quality.awaitingSignoff) actions.push(`Sign off ${r.quality.awaitingSignoff} finished task${r.quality.awaitingSignoff === 1 ? '' : 's'} waiting for a lead.`);
  if (r.prediction.accuracy.hitRate != null) (r.prediction.accuracy.hitRate >= 70 ? good : watch).push(`Forecasts landed within 15% ${r.prediction.accuracy.hitRate}% of the time (${r.prediction.accuracy.plans} finished plan${r.prediction.accuracy.plans === 1 ? '' : 's'}).`);
  const tm = r.timing;
  if (tm?.medianVsEstimate != null && tm.measured >= 3) {
    if (tm.medianVsEstimate > 1.5) watch.push(`Tasks take ${tm.medianVsEstimate}× their estimate (median of ${tm.measured}); estimates are too optimistic.`);
    else if (tm.medianVsEstimate <= 1.1) good.push(`Tasks finish close to their estimates (${tm.medianVsEstimate}×, median of ${tm.measured}).`);
  }
  if (tm?.medianWaitHours != null && tm.medianWaitHours > 48) watch.push(`Tasks wait a median of ${Math.round(tm.medianWaitHours / 24)} days before anyone starts them.`);
  if (tm?.finished && tm.clickedThrough / tm.finished > 0.5) actions.push(`${tm.clickedThrough} of ${tm.finished} finished tasks were started and finished at once, so their time can't be measured: press Start when work begins.`);
  for (const i of (r.dataHealth?.items ?? []).filter((x) => x.status === 'poor').slice(0, 2)) actions.push(`Data: only ${i.pct}% of ${i.label.toLowerCase()}. ${i.how}`);
  return { highlights: good, concerns: watch, recommendations: actions };
}

function summaryText(r) {
  const k = r.kpis;
  const scope = r.meta.team ? `The ${r.meta.team.name} team` : r.meta.workspace;
  const parts = [
    `${scope} finished ${k.completed.value} task${k.completed.value === 1 ? '' : 's'} in ${r.meta.period.label.toLowerCase()} (${r.meta.period.from} to ${r.meta.period.to})${
      k.completed.value === k.completed.previous ? (k.completed.value ? ', the same as the period before' : '') : k.completed.delta != null ? `, ${k.completed.delta > 0 ? 'up' : 'down'} ${Math.abs(k.completed.delta)}% on the period before` : `, up from ${k.completed.previous}`
    }.`,
    `${k.completion.value ?? 0}% of all work is done; ${k.open} task${k.open === 1 ? ' is' : 's are'} open${k.overdue ? `, ${k.overdue} overdue` : ''}.`,
  ];
  if (r.prediction.plans) {
    parts.push(`Of ${r.prediction.plans} plan${r.prediction.plans === 1 ? '' : 's'}, ${r.prediction.onTrack} ${r.prediction.onTrack === 1 ? 'is' : 'are'} on track, ${r.prediction.atRisk} at risk and ${r.prediction.offTrack} likely late.`);
  }
  if (r.risks.open) parts.push(`${r.risks.open} risk alert${r.risks.open === 1 ? ' is' : 's are'} open.`);
  return parts.join(' ');
}

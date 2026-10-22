// Dashboard metrics: counts, a 28-day daily series (falls, executions, new work), cycle time.
// One query per aggregate, all over the same scope (workspace → optional plan → optional "mine").
import { localToday } from './personal.js';

const DAYS = 28;

function scopeCte() {
  return `s AS (
    SELECT d.*, NOT EXISTS (SELECT 1 FROM dominoes k WHERE k.parent_id = d.id AND k.archived_at IS NULL) AS is_leaf
    FROM dominoes d
    WHERE d.org_id = $1 AND d.archived_at IS NULL
      AND ($2::uuid IS NULL OR EXISTS (SELECT 1 FROM domino_closure c WHERE c.ancestor = $2 AND c.descendant = d.id))
      AND (NOT $3::boolean OR d.owner_id = $4
           OR EXISTS (SELECT 1 FROM assignments a WHERE a.domino_id = d.id AND a.user_id = $4)))`;
}

const sum = (arr, from, to) => arr.slice(Math.max(0, from), Math.max(0, to)).reduce((t, n) => t + n, 0);
const delta = (cur, prev) => (prev ? Math.round(((cur - prev) / prev) * 100) : cur ? null : 0);

export async function metrics(client, { orgId, userId, scope = 'all', rootId = null }) {
  const { tz } = await localToday(client, userId);
  const base = [orgId, rootId, scope === 'mine', userId];
  const params = [...base, tz]; // only the daily series needs the time zone

  const counts = (
    await client.query(
      `WITH ${scopeCte()}
       SELECT count(*) FILTER (WHERE is_leaf)::int AS leaves,
              count(*) FILTER (WHERE is_leaf AND state <> 'fallen')::int AS open,
              count(*) FILTER (WHERE is_leaf AND state = 'fallen')::int AS done,
              count(*) FILTER (WHERE is_leaf AND state <> 'fallen' AND due_at < now())::int AS overdue,
              count(*) FILTER (WHERE is_leaf AND state = 'blocked')::int AS blocked,
              count(*) FILTER (WHERE is_leaf AND state IN ('tipping', 'stalled', 'blocked') AND approval_requested_at IS NULL)::int AS doing,
              count(*) FILTER (WHERE is_leaf AND state IN ('locked', 'standing') AND approval_requested_at IS NULL)::int AS todo,
              count(*) FILTER (WHERE is_leaf AND (approval_requested_at IS NOT NULL OR (state = 'fallen'
                AND EXISTS (SELECT 1 FROM reward_ledger rl WHERE rl.domino_id = s.id AND rl.status = 'pending'))))::int AS review,
              (SELECT count(*) FROM alerts al WHERE al.resolved_at IS NULL AND al.domino_id IN (SELECT id FROM s))::int AS at_risk
       FROM s`,
      base,
    )
  ).rows[0];

  const series = (
    await client.query(
      `WITH ${scopeCte()},
       days AS (SELECT generate_series((now() AT TIME ZONE $5)::date - ${DAYS - 1}, (now() AT TIME ZONE $5)::date, interval '1 day')::date AS day),
       f AS (SELECT (fell_at AT TIME ZONE $5)::date AS day, count(*)::int AS n FROM s WHERE is_leaf AND state = 'fallen' AND fell_at IS NOT NULL GROUP BY 1),
       x AS (SELECT (e.created_at AT TIME ZONE $5)::date AS day, count(*)::int AS n FROM executions e JOIN s ON s.id = e.domino_id GROUP BY 1),
       c AS (SELECT (created_at AT TIME ZONE $5)::date AS day, count(*)::int AS n FROM s WHERE is_leaf GROUP BY 1)
       SELECT to_char(days.day, 'YYYY-MM-DD') AS day, coalesce(f.n, 0) AS falls, coalesce(x.n, 0) AS executions, coalesce(c.n, 0) AS created
       FROM days LEFT JOIN f USING (day) LEFT JOIN x USING (day) LEFT JOIN c USING (day) ORDER BY days.day`,
      params,
    )
  ).rows;

  const cycle = (
    await client.query(
      `WITH ${scopeCte()}
       SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM fell_at - started_at))
                FILTER (WHERE fell_at >= now() - interval '30 days') AS cur,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM fell_at - started_at))
                FILTER (WHERE fell_at < now() - interval '30 days' AND fell_at >= now() - interval '60 days') AS prev
       FROM s WHERE is_leaf AND state = 'fallen' AND started_at IS NOT NULL AND fell_at IS NOT NULL`,
      base,
    )
  ).rows[0];

  const dueSoon = (
    await client.query(
      `WITH ${scopeCte()}
       SELECT id, title, due_at, state, level FROM s
       WHERE is_leaf AND state <> 'fallen' AND due_at IS NOT NULL ORDER BY due_at, seq LIMIT 5`,
      base,
    )
  ).rows;

  // Weeks start on Monday in the person's time zone; compare with the same span of last week.
  const last = DAYS - 1;
  const dow = new Date(`${series[last].day}T00:00:00Z`).getUTCDay();
  const intoWeek = (dow + 6) % 7; // days since Monday
  const falls = series.map((d) => d.falls);
  const execs = series.map((d) => d.executions);
  const week = (arr) => ({ cur: sum(arr, last - intoWeek, last + 1), prev: sum(arr, last - intoWeek - 7, last - 6) });
  const fw = week(falls);
  const xw = week(execs);
  const t14 = sum(falls, DAYS - 14, DAYS);
  const p14 = sum(falls, 0, DAYS - 14);
  const hours = (sec) => (sec == null ? null : Math.round((sec / 3600) * 10) / 10);

  return {
    timezone: tz,
    counts: { ...counts, completion: counts.leaves ? Math.round((counts.done / counts.leaves) * 100) : 0 },
    doneThisWeek: { value: fw.cur, previous: fw.prev, delta: delta(fw.cur, fw.prev) },
    executions: { today: execs[last], week: xw.cur, previous: xw.prev, delta: delta(xw.cur, xw.prev) },
    throughput: { last14: t14, previous14: p14, perDay: Math.round((t14 / 14) * 10) / 10, delta: delta(t14, p14) },
    cycleTimeHours: { value: hours(cycle.cur), previous: hours(cycle.prev), delta: cycle.cur && cycle.prev ? delta(cycle.cur, cycle.prev) : null },
    series,
    dueSoon,
  };
}

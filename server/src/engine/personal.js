// Personal productivity (plan step 2): today's three, habits and streaks, reminders, focus time, weekly review.
// Days and weeks are the person's own (users.timezone); weeks start on Monday.
import { AppError } from './errors.js';
import { nextBest } from './leverage.js';

const DAY = 864e5;
const iso = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => iso(new Date(Date.parse(`${s}T00:00:00Z`) + n * DAY));
const weekday = (s) => new Date(`${s}T00:00:00Z`).getUTCDay(); // 0 = Sunday
export const mondayOf = (s) => addDays(s, -((weekday(s) + 6) % 7));
const asDate = (v) => (v instanceof Date ? iso(v) : String(v).slice(0, 10));

/** Today's date (YYYY-MM-DD) in the person's time zone. */
export async function localToday(client, userId) {
  const { rows } = await client.query(
    `SELECT to_char(now() AT TIME ZONE coalesce(timezone, 'Africa/Dar_es_Salaam'), 'YYYY-MM-DD') AS today, timezone
     FROM users WHERE id = $1`,
    [userId],
  );
  return { today: rows[0].today, tz: rows[0].timezone || 'Africa/Dar_es_Salaam' };
}

// ---------------------------------------------------------------- habits

/** Consecutive periods done, counting back from the current one (or the previous, if this one isn't done yet). */
export function streakFor(recurrence, periods, today) {
  const done = new Set(periods.map(asDate));
  if (recurrence === 'weekly') {
    let cur = mondayOf(today);
    if (!done.has(cur)) cur = addDays(cur, -7);
    let n = 0;
    while (done.has(cur)) {
      n += 1;
      cur = addDays(cur, -7);
    }
    return n;
  }
  const skip = (d) => recurrence === 'weekdays' && (weekday(d) === 0 || weekday(d) === 6);
  const prev = (d) => {
    let p = addDays(d, -1);
    while (skip(p)) p = addDays(p, -1);
    return p;
  };
  let cur = today;
  while (skip(cur) && !done.has(cur)) cur = addDays(cur, -1);
  if (!done.has(cur)) cur = prev(cur);
  let n = 0;
  while (done.has(cur)) {
    n += 1;
    cur = prev(cur);
  }
  return n;
}

/** Mine: assigned to me, or owned by me and not handed to someone else. */
const MINE = `(EXISTS (SELECT 1 FROM assignments a WHERE a.domino_id = d.id AND a.user_id = $2)
   OR (d.owner_id = $2 AND NOT EXISTS (SELECT 1 FROM assignments a WHERE a.domino_id = d.id)))`;

export async function habits(client, { orgId, userId }) {
  const { today } = await localToday(client, userId);
  const { rows } = await client.query(
    `SELECT d.id, d.title, d.recurrence, d.state, d.remind_at, d.impact,
            coalesce((SELECT array_agg(to_char(h.period, 'YYYY-MM-DD') ORDER BY h.period DESC)
                      FROM habit_log h WHERE h.domino_id = d.id AND h.period > current_date - 400), '{}') AS periods
     FROM dominoes d
     WHERE d.org_id = $1 AND d.recurrence IS NOT NULL AND d.archived_at IS NULL AND ${MINE}
     ORDER BY d.seq`,
    [orgId, userId],
  );
  return rows.map((h) => {
    const current = h.recurrence === 'weekly' ? mondayOf(today) : today;
    const doneNow = h.periods.includes(current);
    const streak = streakFor(h.recurrence, h.periods, today);
    const best = bestStreak(h.recurrence, h.periods);
    // Last 14 days as a strip (weekly habits: last 8 weeks).
    const strip =
      h.recurrence === 'weekly'
        ? Array.from({ length: 8 }, (_, i) => addDays(mondayOf(today), -7 * (7 - i)))
        : Array.from({ length: 14 }, (_, i) => addDays(today, i - 13));
    return {
      id: h.id,
      title: h.title,
      recurrence: h.recurrence,
      state: h.state,
      remindAt: h.remind_at,
      doneNow,
      streak,
      best: Math.max(best, streak),
      history: strip.map((d) => ({ period: d, done: h.periods.includes(d) })),
    };
  });
}

function bestStreak(recurrence, periods) {
  const isWeekend = (d) => weekday(d) === 0 || weekday(d) === 6;
  const sorted = [...new Set(periods.map(asDate))]
    .filter((d) => recurrence !== 'weekdays' || !isWeekend(d))
    .sort();
  const next = (d) => {
    if (recurrence === 'weekly') return addDays(d, 7);
    let n = addDays(d, 1);
    while (recurrence === 'weekdays' && isWeekend(n)) n = addDays(n, 1);
    return n;
  };
  let best = 0;
  let run = 0;
  let prev = null;
  for (const p of sorted) {
    run = prev && next(prev) === p ? run + 1 : 1;
    best = Math.max(best, run);
    prev = p;
  }
  return best;
}

// ---------------------------------------------------------------- today

export const MAX_PICKS = 3;

const DOMINO_COLS = `d.id, d.title, d.level, d.state, d.impact, d.priority, d.due_at, d.recurrence, d.parent_id,
  d.exec_required, d.exec_done, d.effort_est_min, d.owner_id, d.exec_steps,
  (SELECT p.title FROM dominoes p WHERE p.id = d.parent_id) AS parent_title,
  CASE WHEN d.exec_required > 1 AND d.exec_done > 0 THEN
    (SELECT json_agg(x ORDER BY x.at) FROM (
       SELECT ex.note, eu.name AS by, ex.created_at AS at
       FROM executions ex LEFT JOIN users eu ON eu.id = ex.user_id
       WHERE ex.domino_id = d.id ORDER BY ex.created_at DESC, ex.id LIMIT d.exec_done) x)
  END AS executions`;

export async function today(client, { orgId, userId }) {
  const { today: day } = await localToday(client, userId);
  const picks = (
    await client.query(
      `SELECT ${DOMINO_COLS}, p.position FROM daily_picks p JOIN dominoes d ON d.id = p.domino_id
       WHERE p.user_id = $1 AND p.org_id = $2 AND p.day = $3 AND d.org_id = $2 AND d.archived_at IS NULL
       ORDER BY p.position`,
      [userId, orgId, day],
    )
  ).rows;
  const picked = new Set(picks.map((d) => d.id));

  // Picked on an earlier day this week and still standing: offer to carry them over.
  const carry = (
    await client.query(
      `SELECT DISTINCT ON (d.id) ${DOMINO_COLS}, p.day FROM daily_picks p JOIN dominoes d ON d.id = p.domino_id
       WHERE p.user_id = $1 AND p.org_id = $2 AND p.day < $3 AND p.day >= $3::date - 6
         AND d.org_id = $2 AND d.archived_at IS NULL AND d.state <> 'fallen'
       ORDER BY d.id, p.day DESC`,
      [userId, orgId, day],
    )
  ).rows.filter((d) => !picked.has(d.id));

  const habitList = await habits(client, { orgId, userId });
  const habitIds = new Set(habitList.map((h) => h.id)); // habits have their own section
  const best = (await nextBest(client, { orgId, userId, limit: 10 })).filter((d) => !picked.has(d.id) && !habitIds.has(d.id));
  return {
    day,
    picks,
    done: picks.filter((d) => d.state === 'fallen').length,
    carryOver: carry,
    suggestions: best.slice(0, 5),
    habits: habitList,
  };
}

export async function setPicks(client, { orgId, userId }, dominoIds) {
  const ids = [...new Set(dominoIds)];
  if (ids.length > MAX_PICKS) throw new AppError(422, 'too_many', `pick at most ${MAX_PICKS} dominoes for today`);
  if (ids.length) {
    const { rows } = await client.query(
      'SELECT id FROM dominoes WHERE org_id = $1 AND id = ANY($2) AND archived_at IS NULL',
      [orgId, ids],
    );
    if (rows.length !== ids.length) throw new AppError(422, 'bad_domino', 'pick dominoes from this workspace');
  }
  const { today: day } = await localToday(client, userId);
  await client.query('DELETE FROM daily_picks WHERE user_id = $1 AND org_id = $2 AND day = $3', [userId, orgId, day]);
  for (const [i, id] of ids.entries()) {
    await client.query(
      'INSERT INTO daily_picks (user_id, org_id, day, domino_id, position) VALUES ($1, $2, $3, $4, $5)',
      [userId, orgId, day, id, i + 1],
    );
  }
  return today(client, { orgId, userId });
}

// ---------------------------------------------------------------- focus

export async function logFocus(client, { orgId, userId }, { dominoId, minutes, completed }) {
  if (dominoId) {
    const ok = await client.query('SELECT 1 FROM dominoes WHERE id = $1 AND org_id = $2', [dominoId, orgId]);
    if (!ok.rowCount) throw new AppError(422, 'bad_domino', 'domino not found in this workspace');
  }
  const { rows } = await client.query(
    `INSERT INTO focus_sessions (user_id, org_id, domino_id, minutes, completed) VALUES ($1, $2, $3, $4, $5)
     RETURNING id, minutes, completed, ended_at`,
    [userId, orgId, dominoId ?? null, minutes, Boolean(completed)],
  );
  const total = await client.query(
    `SELECT coalesce(sum(minutes), 0)::int AS minutes FROM focus_sessions
     WHERE user_id = $1 AND org_id = $2 AND ended_at > now() - interval '1 day'`,
    [userId, orgId],
  );
  return { session: rows[0], last24hMinutes: total.rows[0].minutes };
}

// ---------------------------------------------------------------- weekly review

const TARGET = { daily: 7, weekdays: 5, weekly: 1 };

export async function weeklyReview(client, { orgId, userId }, anyDay) {
  const { today: t, tz } = await localToday(client, userId);
  const weekStart = mondayOf(anyDay || t);
  const range = [weekStart, addDays(weekStart, 7), tz];
  // [week start, next week start) in the person's time zone.
  const within = (col) =>
    `${col} >= ($1::date::timestamp AT TIME ZONE $3::text) AND ${col} < ($2::date::timestamp AT TIME ZONE $3::text)`;
  const q = (sql, extra = []) => client.query(sql, [...range, userId, orgId, ...extra]);

  const fell = (
    await q(
      `SELECT DISTINCT ON (d.id) d.id, d.title, d.level, d.fell_at, d.due_at, d.recurrence
       FROM reward_ledger l JOIN dominoes d ON d.id = l.domino_id
       WHERE l.user_id = $4 AND l.org_id = $5 AND l.kind = 'fall' AND l.status <> 'reversed' AND ${within('l.created_at')}
       ORDER BY d.id, l.created_at`,
    )
  ).rows.sort((a, b) => new Date(a.fell_at || 0) - new Date(b.fell_at || 0));
  const points = (
    await q(
      `SELECT coalesce(sum(points) FILTER (WHERE status = 'settled'), 0)::int AS settled,
              coalesce(sum(points) FILTER (WHERE status = 'pending'), 0)::int AS pending
       FROM reward_ledger WHERE user_id = $4 AND org_id = $5 AND ${within('created_at')}`,
    )
  ).rows[0];
  const focus = (
    await q(
      `SELECT coalesce(sum(minutes), 0)::int AS minutes, count(*)::int AS sessions,
              count(*) FILTER (WHERE completed)::int AS completed
       FROM focus_sessions WHERE user_id = $4 AND org_id = $5 AND ${within('ended_at')}`,
    )
  ).rows[0];
  const slipped = (
    await q(
      `SELECT d.id, d.title, d.due_at, d.state FROM dominoes d
       WHERE d.org_id = $5 AND d.archived_at IS NULL AND ${within('d.due_at')}
         AND ((d.state <> 'fallen' AND d.due_at < now()) OR d.fell_at > d.due_at)
         AND (d.owner_id = $4 OR EXISTS (SELECT 1 FROM assignments a WHERE a.domino_id = d.id AND a.user_id = $4))
       ORDER BY d.due_at`,
    )
  ).rows;
  const habitRows = (
    await q(
      `SELECT d.id, d.title, d.recurrence,
              (SELECT count(*)::int FROM habit_log h WHERE h.domino_id = d.id AND h.period >= $1::date AND h.period < $2::date) AS done
       FROM dominoes d WHERE d.org_id = $5 AND d.recurrence IS NOT NULL AND d.archived_at IS NULL AND $3::text <> ''
         AND (d.owner_id = $4 OR EXISTS (SELECT 1 FROM assignments a WHERE a.domino_id = d.id AND a.user_id = $4))
       ORDER BY d.seq`,
    )
  ).rows;
  const picks = (
    await client.query(
      `SELECT count(*)::int AS picked, count(*) FILTER (WHERE d.state = 'fallen' AND d.fell_at < (p.day + 1)::timestamp AT TIME ZONE $5)::int AS kept,
              count(DISTINCT p.day)::int AS days
       FROM daily_picks p JOIN dominoes d ON d.id = p.domino_id
       WHERE p.user_id = $1 AND p.org_id = $2 AND p.day >= $3 AND p.day < $4`,
      [userId, orgId, weekStart, addDays(weekStart, 7), tz],
    )
  ).rows[0];
  const reflection = (
    await client.query(
      'SELECT wins, blockers, next_focus, updated_at FROM weekly_reviews WHERE user_id = $1 AND org_id = $2 AND week_start = $3',
      [userId, orgId, weekStart],
    )
  ).rows[0];

  const withDue = fell.filter((d) => d.due_at);
  return {
    weekStart,
    weekEnd: addDays(weekStart, 6),
    isCurrent: weekStart === mondayOf(t),
    fell: fell.map((d) => ({ ...d, onTime: d.due_at ? new Date(d.fell_at) <= new Date(d.due_at) : null })),
    fellCount: fell.length,
    onTime: { hits: withDue.filter((d) => new Date(d.fell_at) <= new Date(d.due_at)).length, total: withDue.length },
    points,
    focus,
    picks,
    habits: habitRows.map((h) => ({ ...h, target: TARGET[h.recurrence] })),
    slipped,
    reflection: reflection
      ? { wins: reflection.wins ?? '', blockers: reflection.blockers ?? '', nextFocus: reflection.next_focus ?? '', updatedAt: reflection.updated_at }
      : { wins: '', blockers: '', nextFocus: '', updatedAt: null },
  };
}

export async function saveReflection(client, { orgId, userId }, { weekStart, wins, blockers, nextFocus }) {
  const ws = mondayOf(weekStart);
  await client.query(
    `INSERT INTO weekly_reviews (user_id, org_id, week_start, wins, blockers, next_focus) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (user_id, org_id, week_start)
     DO UPDATE SET wins = EXCLUDED.wins, blockers = EXCLUDED.blockers, next_focus = EXCLUDED.next_focus, updated_at = now()`,
    [userId, orgId, ws, wins ?? '', blockers ?? '', nextFocus ?? ''],
  );
  return weeklyReview(client, { orgId, userId }, ws);
}

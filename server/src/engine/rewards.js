// Reward rules — spec section 4.
export const EXECUTION_POINTS_PER_IMPACT = 2;
export const TEAM_CASCADE_POINTS = 15;
export const VERIFY_IMPACT_THRESHOLD = 4;
export const LOW_IMPACT_DAILY_CAP = 10;

async function insertCredit(client, ctx, { userId, dominoId, kind, points, impact, status = 'settled' }) {
  const { rows } = await client.query(
    `INSERT INTO reward_ledger (org_id, user_id, domino_id, kind, points, impact, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [ctx.orgId, userId, dominoId, kind, points, impact, status],
  );
  const credit = { id: rows[0].id, userId, dominoId, kind, points, status };
  ctx.credits.push(credit);
  return credit;
}

/** Consecutive days (ending today or yesterday) on which the user made a domino fall. */
export async function momentumStreak(client, userId) {
  const { rows } = await client.query(
    `WITH tz AS (SELECT timezone FROM users WHERE id = $1),
     days AS (
       SELECT DISTINCT (l.created_at AT TIME ZONE (SELECT timezone FROM tz))::date AS d
       FROM reward_ledger l
       WHERE l.user_id = $1 AND l.kind = 'fall' AND l.status <> 'reversed'
         AND l.created_at > now() - interval '40 days')
     SELECT d, (now() AT TIME ZONE (SELECT timezone FROM tz))::date AS today FROM days ORDER BY d DESC`,
    [userId],
  );
  if (rows.length === 0) return 0;
  const dayMs = 864e5;
  const today = new Date(rows[0].today).getTime();
  let expected = new Date(rows[0].d).getTime();
  if (today - expected > dayMs) return 0; // idle for 2+ days resets the streak
  let streak = 0;
  for (const r of rows) {
    const t = new Date(r.d).getTime();
    if (t !== expected) break;
    streak += 1;
    expected -= dayMs;
  }
  return streak;
}

export const momentumMultiplier = (streak) => Math.min(2, 1 + 0.1 * streak);

export function fallPoints({ impact, execRequired, multiplier, unlockedCount, diminishing, onTime }) {
  const cascade = 1 + 0.1 * Math.min(unlockedCount, 10);
  return Math.round(impact * execRequired * 10 * multiplier * cascade * diminishing * (onTime ? 1.1 : 1));
}

export async function creditExecution(client, ctx, domino, userId) {
  return insertCredit(client, ctx, {
    userId,
    dominoId: domino.id,
    kind: 'execution',
    points: domino.impact * EXECUTION_POINTS_PER_IMPACT,
    impact: domino.impact,
  });
}

export async function creditFall(client, ctx, domino, unlocked, userId) {
  const streak = await momentumStreak(client, userId);
  let diminishing = 1;
  if (domino.impact === 1) {
    const { rows } = await client.query(
      `SELECT count(*)::int AS n FROM reward_ledger
       WHERE user_id = $1 AND kind = 'fall' AND impact = 1 AND status <> 'reversed'
         AND created_at > now() - interval '1 day'`,
      [userId],
    );
    if (rows[0].n >= LOW_IMPACT_DAILY_CAP) diminishing = 0.5;
  }
  const onTime = domino.due_at ? Date.now() <= new Date(domino.due_at).getTime() : false;
  const points = fallPoints({
    impact: domino.impact,
    execRequired: domino.exec_required,
    multiplier: momentumMultiplier(streak),
    unlockedCount: unlocked.length,
    diminishing,
    onTime,
  });
  const needsVerify = domino.impact >= VERIFY_IMPACT_THRESHOLD && domino.verification !== 'none';
  await insertCredit(client, ctx, {
    userId,
    dominoId: domino.id,
    kind: 'fall',
    points,
    impact: domino.impact,
    status: needsVerify ? 'pending' : 'settled',
  });

  // Team cascade: unlocking someone else's domino rewards both people.
  for (const u of unlocked) {
    if (u.owner_id && u.owner_id !== userId) {
      await insertCredit(client, ctx, { userId, dominoId: domino.id, kind: 'team_cascade', points: TEAM_CASCADE_POINTS });
      await insertCredit(client, ctx, { userId: u.owner_id, dominoId: u.id, kind: 'team_cascade', points: TEAM_CASCADE_POINTS });
    }
  }
}

/** Reverse every live ledger entry tied to a domino (used on reopen). */
export async function reverseCredits(client, ctx, dominoId) {
  const { rows } = await client.query(
    `UPDATE reward_ledger SET status = 'reversed'
     WHERE domino_id = $1 AND status <> 'reversed' AND reverses IS NULL
     RETURNING id, user_id, points, kind`,
    [dominoId],
  );
  for (const r of rows) {
    await client.query(
      `INSERT INTO reward_ledger (org_id, user_id, domino_id, kind, points, status, reverses)
       VALUES ($1, $2, $3, 'reversal', $4, 'reversed', $5)`,
      [ctx.orgId, r.user_id, dominoId, -r.points, r.id],
    );
    ctx.credits.push({ userId: r.user_id, dominoId, kind: 'reversal', points: -r.points, status: 'reversed' });
  }
  return rows.length;
}

export async function userRewards(client, userId) {
  const totals = await client.query(
    `SELECT
       coalesce(sum(points) FILTER (WHERE status = 'settled'), 0)::int AS settled,
       coalesce(sum(points) FILTER (WHERE status = 'pending'), 0)::int AS pending,
       count(*) FILTER (WHERE kind = 'fall' AND status <> 'reversed')::int AS falls
     FROM reward_ledger WHERE user_id = $1`,
    [userId],
  );
  const recent = await client.query(
    `SELECT l.id, l.kind, l.points, l.status, l.created_at, d.title
     FROM reward_ledger l LEFT JOIN dominoes d ON d.id = l.domino_id
     WHERE l.user_id = $1 AND l.reverses IS NULL ORDER BY l.id DESC LIMIT 15`,
    [userId],
  );
  const streak = await momentumStreak(client, userId);
  const t = totals.rows[0];
  return {
    points: t.settled,
    pending: t.pending,
    falls: t.falls,
    level: Math.floor(Math.sqrt(t.settled / 50)) + 1,
    streak,
    momentum: momentumMultiplier(streak),
    recent: recent.rows,
  };
}

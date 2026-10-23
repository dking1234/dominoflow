// Stall, drift and overdue detection (spec 5.4).
// Each alert lists what it holds up downstream so owners and leads see the knock-on effect.
import { notify } from './reminders.js';
import { pool, tx } from '../db/pool.js';
import { createContext, addEvent } from './context.js';
import { buildGraph, downstream } from './leverage.js';
import { forecastOrg, summarize } from './forecast.js';

const DAY = 864e5;
export const STALL_FACTOR = 2; // stalled after 2x the expected gap between executions
export const DRIFT_FACTOR = 1.5; // drifting when time spent > 1.5x the estimate
export const DEFAULT_GAP_DAYS = Number(process.env.STALL_DEFAULT_DAYS || 3);

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Pure evaluation: which risks apply to each domino right now. */
export function evaluate(dominoes, edges, execsByDomino, now = Date.now()) {
  const graph = buildGraph(dominoes, edges);
  const findings = [];
  for (const d of dominoes) {
    if (d.state === 'fallen' || d.archived_at) continue;
    const leaf = !graph.children.has(d.id);
    const execs = (execsByDomino.get(d.id) ?? []).map((e) => ({
      at: new Date(e.created_at).getTime(),
      min: e.minutes_spent,
    }));
    const affectedFor = () => downstream(graph, d.id);
    const describeAffected = (count) => (count ? ` Holds up ${count} domino${count === 1 ? '' : 'es'}.` : '');
    const severityFor = (count, extra = 0) => (count + extra >= 3 ? 'high' : count + extra >= 1 ? 'medium' : 'low');

    // Stalled: in progress but quiet for too long.
    if (leaf && (d.state === 'tipping' || d.state === 'stalled')) {
      const times = execs.map((e) => e.at).sort((a, b) => a - b);
      const last = times.length ? times[times.length - 1] : d.started_at ? new Date(d.started_at).getTime() : null;
      if (last) {
        const gaps = times.slice(1).map((t, i) => t - times[i]);
        const expected = Math.max(DAY, gaps.length >= 2 ? median(gaps) : DEFAULT_GAP_DAYS * DAY);
        const idle = now - last;
        if (idle > STALL_FACTOR * expected) {
          const ds = affectedFor();
          findings.push({
            domino: d,
            kind: 'stalled',
            severity: severityFor(ds.count, d.impact >= 5 ? 1 : 0),
            message: `No activity for ${Math.floor(idle / DAY)} days (usually every ${plural(Math.max(1, Math.round(expected / DAY)), 'day')}).${describeAffected(ds.count)}`,
            affectedIds: ds.ids,
          });
        }
      }
    }

    // Drifting: logged time well beyond the estimate for the executions done.
    if (leaf && d.effort_est_min && d.exec_done > 0) {
      const spent = execs.reduce((s, e) => s + (e.min || 0), 0);
      const expected = d.effort_est_min * d.exec_done;
      if (spent > DRIFT_FACTOR * expected) {
        const ds = affectedFor();
        findings.push({
          domino: d,
          kind: 'drifting',
          severity: spent > 3 * expected ? 'high' : severityFor(ds.count),
          message: `${Math.round(spent)} min logged vs ${expected} min estimated (${(spent / expected).toFixed(1)}x).${describeAffected(ds.count)}`,
          affectedIds: ds.ids,
        });
      }
    }

    // Overdue: past its due date and not fallen.
    if (d.due_at && new Date(d.due_at).getTime() < now) {
      const ds = affectedFor();
      const days = Math.max(1, Math.floor((now - new Date(d.due_at).getTime()) / DAY));
      findings.push({
        domino: d,
        kind: 'overdue',
        severity: d.impact >= 5 || ds.count >= 3 ? 'high' : 'medium',
        message: `Overdue by ${days} day${days === 1 ? '' : 's'}.${describeAffected(ds.count)}`,
        affectedIds: ds.ids,
      });
    }
  }
  return findings;
}

export const AT_RISK_BELOW = 0.7;
const fmtDay = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

/** Plans with a future deadline that the forecast says are unlikely to make it (Phase 4). */
async function atRisk(client, orgId, dominoes, now) {
  const roots = dominoes.filter((d) => !d.parent_id && d.state !== 'fallen' && d.due_at && new Date(d.due_at).getTime() > now);
  if (!roots.length) return [];
  const f = await forecastOrg(client, orgId);
  const out = [];
  for (const d of roots) {
    const s = summarize(f.model, f.sim, d.id);
    if (s.done || s.onTime === null || s.onTime >= AT_RISK_BELOW) continue;
    out.push({
      domino: d,
      kind: 'at_risk',
      severity: s.onTime < 0.4 ? 'high' : 'medium',
      message: `Only ${Math.round(s.onTime * 100)}% likely to finish by ${fmtDay(d.due_at)} (90% sure by ${fmtDay(s.p90)}). Open Replan for options.`,
      affectedIds: [],
    });
  }
  return out;
}

/** Scan one org: raise new alerts, refresh open ones, resolve cleared ones, mark stalls. */
export async function scanOrg(client, ctx, now = Date.now()) {
  const dominoes = (
    await client.query(
      `SELECT id, parent_id, title, state, impact, exec_required, exec_done, effort_est_min, due_at, owner_id,
              started_at, archived_at
       FROM dominoes WHERE org_id = $1 AND archived_at IS NULL`,
      [ctx.orgId],
    )
  ).rows;
  const edges = (await client.query('SELECT from_id, to_id, type FROM edges WHERE org_id = $1', [ctx.orgId])).rows;
  const execRows = (
    await client.query(
      `SELECT x.domino_id, x.created_at, x.minutes_spent FROM executions x
       JOIN dominoes d ON d.id = x.domino_id
       WHERE d.org_id = $1 AND d.archived_at IS NULL AND d.state <> 'fallen'
       ORDER BY x.created_at`,
      [ctx.orgId],
    )
  ).rows;
  const execsByDomino = new Map();
  for (const r of execRows) {
    if (!execsByDomino.has(r.domino_id)) execsByDomino.set(r.domino_id, []);
    execsByDomino.get(r.domino_id).push(r);
  }

  const byId = new Map(dominoes.map((d) => [d.id, d]));
  const findings = evaluate(dominoes, edges, execsByDomino, now);
  findings.push(...(await atRisk(client, ctx.orgId, dominoes, now)));
  const raised = [];

  for (const f of findings) {
    const affected = f.affectedIds.slice(0, 10).map((id) => ({
      id,
      title: byId.get(id)?.title,
      ownerId: byId.get(id)?.owner_id ?? null,
    }));
    const { rows } = await client.query(
      `INSERT INTO alerts (org_id, domino_id, kind, severity, message, affected)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (domino_id, kind) WHERE resolved_at IS NULL
       DO UPDATE SET severity = EXCLUDED.severity, message = EXCLUDED.message,
                     affected = EXCLUDED.affected, updated_at = now()
       RETURNING id, (xmax = 0) AS inserted`,
      [ctx.orgId, f.domino.id, f.kind, f.severity, f.message, JSON.stringify(affected)],
    );
    if (rows[0].inserted) {
      raised.push({ id: rows[0].id, dominoId: f.domino.id, kind: f.kind, severity: f.severity, message: f.message });
      await addEvent(client, ctx, `risk.${f.kind}`, f.domino.id, { severity: f.severity, message: f.message });
      // New overdue or high-severity alerts reach the people doing the work (assignees, else the owner).
      if (f.kind === 'overdue' || f.severity === 'high') {
        const doers = (
          await client.query(
            `SELECT coalesce(nullif(array_agg(a.user_id) FILTER (WHERE a.user_id IS NOT NULL), '{}'), ARRAY[d.owner_id]) AS ids
             FROM dominoes d LEFT JOIN assignments a ON a.domino_id = d.id WHERE d.id = $1 GROUP BY d.owner_id`,
            [f.domino.id],
          )
        ).rows[0]?.ids?.filter(Boolean) ?? [];
        for (const userId of doers) {
          const n = await notify(client, { userId, orgId: ctx.orgId, dominoId: f.domino.id, kind: 'risk', title: `${f.kind === 'overdue' ? 'Overdue' : 'At risk'}: ${f.domino.title}`, body: f.message });
          ctx.notifications?.push(n);
        }
      }
    }
    if (f.kind === 'stalled' && f.domino.state === 'tipping') {
      // Only if nobody logged work since we read it (avoids racing a concurrent execution).
      const upd = await client.query(
        "UPDATE dominoes SET state = 'stalled', version = version + 1 WHERE id = $1 AND state = 'tipping' AND exec_done = $2",
        [f.domino.id, f.domino.exec_done],
      );
      if (upd.rowCount) await addEvent(client, ctx, 'domino.stalled', f.domino.id, {});
    }
  }

  // Resolve open alerts whose condition no longer holds.
  const live = findings.map((f) => `${f.domino.id}:${f.kind}`);
  const resolved = await client.query(
    `UPDATE alerts SET resolved_at = now()
     WHERE org_id = $1 AND resolved_at IS NULL AND NOT ((domino_id::text || ':' || kind) = ANY($2::text[]))
     RETURNING id, domino_id, kind`,
    [ctx.orgId, live],
  );
  for (const r of resolved.rows) await addEvent(client, ctx, 'risk.resolved', r.domino_id, { kind: r.kind });
  return { raised, resolved: resolved.rows.length, open: findings.length };
}

/** Resolve alerts that a user action has cleared (called inside engine transactions). */
export async function resolveAlerts(client, dominoId, kinds = null) {
  await client.query(
    `UPDATE alerts SET resolved_at = now()
     WHERE domino_id = $1 AND resolved_at IS NULL AND ($2::text[] IS NULL OR kind = ANY($2::text[]))`,
    [dominoId, kinds],
  );
}

export async function openAlerts(orgId) {
  const { rows } = await pool.query(
    `SELECT a.id, a.domino_id, a.kind, a.severity, a.message, a.affected, a.created_at, a.updated_at,
            d.title, d.state, d.owner_id, u.name AS owner_name
     FROM alerts a JOIN dominoes d ON d.id = a.domino_id LEFT JOIN users u ON u.id = d.owner_id
     WHERE a.org_id = $1 AND a.resolved_at IS NULL AND d.archived_at IS NULL
     ORDER BY CASE a.severity WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, a.created_at`,
    [orgId],
  );
  return rows;
}

/** Background scanner. Phase 2 runs in-process; it moves to a BullMQ worker once Redis is in place. */
export function startRiskScheduler({ intervalMs = 10 * 60 * 1000, publish } = {}) {
  const run = async () => {
    try {
      const orgs = (await pool.query('SELECT id FROM orgs')).rows;
      for (const o of orgs) {
        const ctx = createContext({ orgId: o.id, actorId: null });
        const result = await tx((c) => scanOrg(c, ctx));
        if (publish && (result.raised.length || ctx.events.length)) publish(ctx, result);
      }
    } catch (err) {
      console.error('risk scan failed:', err.message);
    }
  };
  const first = setTimeout(run, 5000);
  const timer = setInterval(run, intervalMs);
  timer.unref?.();
  first.unref?.();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}

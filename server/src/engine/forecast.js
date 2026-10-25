// Phase 4 forecasting (spec 5.3 and 5.5).
//
// The whole workspace is simulated at once, because people work across plans:
//   - every open leaf domino needs (estimate × remaining executions) hours of work,
//     scaled by its doer's calibration (how long they usually take vs estimate) and random noise;
//   - a leaf may start once its push edges allow it (edges into the leaf or any ancestor);
//   - each person works through their leaves one at a time at capacity_hours_week / 7 hours a day;
//     shared leaves split the hours between assignees; nobody's leaves run in an unlimited pool.
// 1,000 runs give a finish-date distribution per plan (P50 / P80 / P90, on-time probability).
// A deterministic pass without resource limits gives the critical path (zero-slack chain).

const DAY_MS = 864e5;
const DEFAULT_EFFORT_MIN = 30;
const POOL_HOURS_WEEK = 30;
export const DEFAULT_SIGMA = 0.35; // spread of actual/estimate for people without history
const MIN_SAMPLES = 3;

// ---------------------------------------------------------------- randomness (seeded, reproducible)

export function rng(seed = 42) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const gaussian = (rand) => {
  let u = 0;
  while (u === 0) u = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
};

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
export const quantile = (sorted, q) => {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
};

// ---------------------------------------------------------------- calibration (spec 5.5)

/**
 * Per person: how long work really takes vs its estimate, from their last 30 finished dominoes
 * that had an estimate and logged minutes. bias = median(actual / estimate), sigma = spread of log ratios.
 */
export async function calibration(client, orgId) {
  const { rows } = await client.query(
    `WITH done AS (
       SELECT d.id, d.effort_est_min * d.exec_required AS est_min, d.fell_at,
              sum(x.minutes_spent) AS actual_min,
              mode() WITHIN GROUP (ORDER BY x.user_id) AS doer
       FROM dominoes d JOIN executions x ON x.domino_id = d.id
       WHERE d.org_id = $1 AND d.state = 'fallen' AND d.effort_est_min IS NOT NULL
         AND d.fell_at > now() - interval '180 days'
       GROUP BY d.id
       HAVING count(x.minutes_spent) = count(*)   -- every execution has minutes logged
     )
     SELECT doer AS user_id, est_min, actual_min FROM (
       SELECT *, row_number() OVER (PARTITION BY doer ORDER BY fell_at DESC) AS rn FROM done WHERE actual_min > 0
     ) r WHERE rn <= 30`,
    [orgId],
  );
  const byUser = new Map();
  for (const r of rows) {
    if (!byUser.has(r.user_id)) byUser.set(r.user_id, []);
    byUser.get(r.user_id).push(Number(r.actual_min) / Number(r.est_min));
  }
  const out = new Map();
  for (const [userId, ratios] of byUser) out.set(userId, { ...summarizeRatios(ratios), source: 'minutes' });
  // Most people never type minutes. Learn their pace from when tasks started and finished instead:
  // working hours in between (their weekly capacity, shared across the tasks they had going at once)
  // against the estimate. Used only where logged minutes are too few.
  for (const [userId, ratios] of await paceRatios(client, orgId)) {
    if (out.get(userId)?.calibrated) continue;
    const s = summarizeRatios(ratios);
    if (s.calibrated) out.set(userId, { ...s, source: 'pace' });
  }
  return out;
}

/** Actual/estimate ratios per person from start-to-finish times (no minutes needed). */
export async function paceRatios(client, orgId) {
  const { rows } = await client.query(
    `WITH done AS (
       SELECT d.id, d.effort_est_min * d.exec_required AS est_min, d.started_at, d.fell_at,
              coalesce((SELECT a.user_id FROM assignments a WHERE a.domino_id = d.id ORDER BY a.user_id LIMIT 1), d.owner_id) AS doer
       FROM dominoes d
       WHERE d.org_id = $1 AND d.state = 'fallen' AND d.effort_est_min IS NOT NULL AND d.started_at IS NOT NULL
         AND d.fell_at > d.started_at + interval '6 minutes' AND d.fell_at > now() - interval '180 days'
         AND NOT EXISTS (SELECT 1 FROM dominoes c WHERE c.parent_id = d.id AND c.archived_at IS NULL)
     )
     SELECT x.doer AS user_id, x.est_min, extract(epoch FROM x.fell_at - x.started_at) / 3600 AS elapsed_h,
            (SELECT count(*) FROM done y WHERE y.doer = x.doer AND y.started_at < x.fell_at AND y.fell_at > x.started_at) AS overlap,
            u.capacity_hours_week AS cap
     FROM done x JOIN users u ON u.id = x.doer
     WHERE x.doer IS NOT NULL
     ORDER BY x.fell_at DESC LIMIT 600`,
    [orgId],
  );
  const byUser = new Map();
  for (const r of rows) {
    const workHours = ((Number(r.elapsed_h) / 24) * (Number(r.cap) / 7)) / Math.max(1, Number(r.overlap));
    const ratio = Math.min(5, Math.max(0.2, workHours / (Number(r.est_min) / 60)));
    if (!byUser.has(r.user_id)) byUser.set(r.user_id, []);
    if (byUser.get(r.user_id).length < 30) byUser.get(r.user_id).push(ratio);
  }
  return byUser;
}

export function summarizeRatios(ratios) {
  const n = ratios.length;
  if (n < MIN_SAMPLES) return { bias: 1, sigma: DEFAULT_SIGMA, samples: n, calibrated: false };
  const bias = Math.min(3, Math.max(0.5, median(ratios)));
  const logs = ratios.map((r) => Math.log(r));
  const mean = logs.reduce((s, x) => s + x, 0) / n;
  const sd = Math.sqrt(logs.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1));
  return { bias: Math.round(bias * 100) / 100, sigma: Math.min(1, Math.max(0.15, sd)), samples: n, calibrated: true };
}

// ---------------------------------------------------------------- model

/** Turn workspace rows into a simulation model. Pure: easy to test. */
export function buildModel({ dominoes, edges, users, calib = new Map(), now = Date.now() }) {
  const byId = new Map(dominoes.map((d) => [d.id, d]));
  const children = new Map();
  for (const d of dominoes) {
    if (d.parent_id && byId.has(d.parent_id)) {
      if (!children.has(d.parent_id)) children.set(d.parent_id, []);
      children.get(d.parent_id).push(d.id);
    }
  }
  const isLeaf = (id) => !children.has(id);
  const rootOf = (id) => {
    let cur = byId.get(id);
    while (cur?.parent_id && byId.has(cur.parent_id)) cur = byId.get(cur.parent_id);
    return cur?.id;
  };
  const ancestors = (id) => {
    const out = [];
    let cur = byId.get(id);
    while (cur?.parent_id && byId.has(cur.parent_id)) {
      out.push(cur.parent_id);
      cur = byId.get(cur.parent_id);
    }
    return out;
  };
  const openLeavesMemo = new Map();
  const openLeavesUnder = (id) => {
    if (openLeavesMemo.has(id)) return openLeavesMemo.get(id);
    const d = byId.get(id);
    let out = [];
    if (!d || d.state === 'fallen') out = [];
    else if (isLeaf(id)) out = [id];
    else out = children.get(id).flatMap(openLeavesUnder);
    openLeavesMemo.set(id, out);
    return out;
  };

  const incoming = new Map();
  for (const e of edges) {
    if (e.type === 'soft' || !byId.has(e.from_id) || !byId.has(e.to_id)) continue;
    if (!incoming.has(e.to_id)) incoming.set(e.to_id, []);
    incoming.get(e.to_id).push(e);
  }

  const people = new Map(
    users.map((u) => [u.id, { id: u.id, name: u.name, rate: Math.max(1, u.capacity_hours_week ?? POOL_HOURS_WEEK) / 7 }]),
  );
  const calibOf = (userId) => calib.get(userId) ?? { bias: 1, sigma: DEFAULT_SIGMA, samples: 0, calibrated: false };

  const leaves = [];
  for (const d of dominoes) {
    if (d.state === 'fallen' || !isLeaf(d.id)) continue;
    // Requirements from push edges into the leaf or any ancestor (a locked parent holds its children).
    const reqs = [];
    for (const target of [d.id, ...ancestors(d.id)]) {
      const anyGroup = [];
      for (const e of incoming.get(target) ?? []) {
        const from = byId.get(e.from_id);
        if (!from || from.state === 'fallen') continue;
        if (e.type === 'partial' && Number(from.progress) >= Number(e.threshold ?? 1)) continue;
        const deps = openLeavesUnder(from.id);
        if (!deps.length) continue;
        const req = { type: e.type === 'partial' ? 'partial' : 'full', threshold: Number(e.threshold ?? 1), deps };
        if (e.type === 'join_any') anyGroup.push(req);
        else reqs.push(req);
      }
      if (anyGroup.length) reqs.push({ type: 'any', members: anyGroup, deps: anyGroup.flatMap((r) => r.deps) });
    }
    const doers = (d.assignees?.length ? d.assignees : d.owner_id ? [d.owner_id] : []).filter((p) => people.has(p));
    const remaining = Math.max(1, d.exec_required - d.exec_done);
    leaves.push({
      id: d.id,
      title: d.title,
      impact: d.impact,
      root: rootOf(d.id),
      hours: ((d.effort_est_min ?? DEFAULT_EFFORT_MIN) * remaining) / 60,
      doers,
      reqs,
      deps: [...new Set(reqs.flatMap((r) => r.deps))],
      calib: calibOf(doers[0]),
    });
  }
  return { now, byId, children, people, leaves, leafIndex: new Map(leaves.map((l, i) => [l.id, i])), openLeavesUnder, rootOf, calibOf };
}

// ---------------------------------------------------------------- scheduling

class MinHeap {
  constructor(less) {
    this.a = [];
    this.less = less;
  }
  push(x) {
    const a = this.a;
    a.push(x);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this.less(a[i], a[p])) break;
      [a[i], a[p]] = [a[p], a[i]];
      i = p;
    }
  }
  pop() {
    const a = this.a;
    const top = a[0];
    const last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && this.less(a[l], a[m])) m = l;
        if (r < a.length && this.less(a[r], a[m])) m = r;
        if (m === i) break;
        [a[i], a[m]] = [a[m], a[i]];
        i = m;
      }
    }
    return top;
  }
  get size() {
    return this.a.length;
  }
}

function readyTime(leaf, start, finish, idx) {
  let ready = 0;
  const fin = (deps) => Math.max(...deps.map((d) => finish[idx.get(d)]));
  for (const r of leaf.reqs) {
    let t;
    if (r.type === 'any') {
      t = Math.min(...r.members.map((m) => (m.type === 'partial' ? partialAt(m, start, finish, idx) : fin(m.deps))));
    } else if (r.type === 'partial') {
      t = partialAt(r, start, finish, idx);
    } else {
      t = fin(r.deps);
    }
    if (t > ready) ready = t;
  }
  return ready;
}
function partialAt(r, start, finish, idx) {
  const s = Math.min(...r.deps.map((d) => start[idx.get(d)]));
  const f = Math.max(...r.deps.map((d) => finish[idx.get(d)]));
  return s + r.threshold * (f - s);
}

/**
 * One schedule. durations[i] = hours of work for leaf i. Returns start/finish in days from now.
 * modifiers.doers: Map(leafId -> userIds) to try a different assignment; modifiers.drop: Set of leaf ids.
 */
export function schedule(model, hours, { modifiers = {}, resources = true } = {}) {
  const { leaves, leafIndex: idx, people } = model;
  const n = leaves.length;
  const start = new Float64Array(n);
  const finish = new Float64Array(n);
  const drop = modifiers.drop ?? new Set();
  const indeg = new Int32Array(n);
  const succ = Array.from({ length: n }, () => []);
  leaves.forEach((l, i) => {
    for (const d of l.deps) {
      const j = idx.get(d);
      if (j === undefined) continue;
      indeg[i] += 1;
      succ[j].push(i);
    }
  });
  const free = new Map();
  const heap = new MinHeap((a, b) => a.t < b.t || (a.t === b.t && a.prio > b.prio));
  // Among equally ready work, do what unblocks the most first, then higher impact.
  const prio = (i) => succ[i].length * 10 + leaves[i].impact;
  for (let i = 0; i < n; i++) if (indeg[i] === 0) heap.push({ i, t: 0, prio: prio(i) });
  let done = 0;
  while (heap.size) {
    const { i } = heap.pop();
    const leaf = leaves[i];
    const ready = readyTime(leaf, start, finish, idx);
    const doers = (modifiers.doers?.get(leaf.id) ?? leaf.doers).filter((p) => people.has(p));
    const h = drop.has(leaf.id) ? 0 : hours[i];
    if (!doers.length) {
      start[i] = ready;
      finish[i] = ready + h / (POOL_HOURS_WEEK / 7);
    } else {
      const share = h / doers.length;
      let s = Infinity;
      let f = 0;
      for (const p of doers) {
        const ps = resources ? Math.max(ready, free.get(p) ?? 0) : ready;
        const pf = ps + share / people.get(p).rate;
        if (resources) free.set(p, pf);
        s = Math.min(s, ps);
        f = Math.max(f, pf);
      }
      start[i] = s;
      finish[i] = f;
    }
    done += 1;
    for (const j of succ[i]) {
      indeg[j] -= 1;
      if (indeg[j] === 0) heap.push({ i: j, t: readyTime(leaves[j], start, finish, idx), prio: prio(j) });
    }
  }
  if (done !== n) throw new Error('dependency cycle in forecast model');
  return { start, finish };
}

/** Monte Carlo: finish[i][run] in days from now. */
export function simulate(model, { runs = 1000, seed = 42, modifiers = {} } = {}) {
  const rand = rng(seed);
  const n = model.leaves.length;
  const finishes = Array.from({ length: n }, () => new Float64Array(runs));
  const hours = new Float64Array(n);
  for (let r = 0; r < runs; r++) {
    for (let i = 0; i < n; i++) {
      const l = model.leaves[i];
      const doer = modifiers.doers?.get(l.id)?.[0];
      const c = doer ? model.calibOf(doer) : l.calib;
      hours[i] = l.hours * c.bias * Math.exp(c.sigma * gaussian(rand)); // median = bias
    }
    const { finish } = schedule(model, hours, { modifiers });
    for (let i = 0; i < n; i++) finishes[i][r] = finish[i];
  }
  return { runs, finishes };
}

/** Deterministic critical path: calibrated durations, dependencies only (no people limits). */
export function criticalPath(model) {
  const { leaves, leafIndex: idx } = model;
  const n = leaves.length;
  const hours = Float64Array.from(leaves, (l) => l.hours * l.calib.bias);
  const { start: es, finish: ef } = schedule(model, hours, { resources: false });
  const dur = Float64Array.from(leaves, (_, i) => ef[i] - es[i]);
  const rootEnd = new Map();
  leaves.forEach((l, i) => rootEnd.set(l.root, Math.max(rootEnd.get(l.root) ?? 0, ef[i])));
  // Backward pass in reverse topological (finish) order.
  const succ = Array.from({ length: n }, () => []);
  leaves.forEach((l, i) => l.deps.forEach((d) => idx.has(d) && succ[idx.get(d)].push(i)));
  const order = [...Array(n).keys()].sort((a, b) => ef[b] - ef[a]);
  const lf = new Float64Array(n);
  const ls = new Float64Array(n);
  for (const i of order) {
    let latest = rootEnd.get(leaves[i].root);
    for (const j of succ[i]) latest = Math.min(latest, ls[j]);
    lf[i] = latest;
    ls[i] = latest - dur[i];
  }
  const out = new Map();
  leaves.forEach((l, i) => {
    const slack = Math.max(0, ls[i] - es[i]);
    const end = rootEnd.get(l.root) ?? 0;
    out.set(l.id, { es: es[i], ef: ef[i], slack, critical: slack <= Math.max(0.25, 0.02 * end) });
  });
  return out;
}

/** Expected-case schedule with people limits (calibrated, no noise): who and what sets each finish date. */
export function baseline(model, modifiers = {}) {
  const hours = Float64Array.from(model.leaves, (l) => {
    const doer = modifiers.doers?.get(l.id)?.[0];
    return l.hours * (doer ? model.calibOf(doer) : l.calib).bias;
  });
  return schedule(model, hours, { modifiers });
}

/** The leaf that finishes last under a domino, and whose queue it sits in. */
export function driver(model, base, dominoId) {
  let best = null;
  for (const id of model.openLeavesUnder(dominoId)) {
    const i = model.leafIndex.get(id);
    if (!best || base.finish[i] > best.finish) best = { id, finish: base.finish[i], start: base.start[i] };
  }
  if (!best) return null;
  const leaf = model.leaves[model.leafIndex.get(best.id)];
  const person = leaf.doers[0] ? model.people.get(leaf.doers[0]) : null;
  // Waiting on a person rather than on dependencies?
  const ready = readyTime(leaf, base.start, base.finish, model.leafIndex);
  return {
    dominoId: best.id,
    title: leaf.title,
    personId: person?.id ?? null,
    personName: person?.name ?? null,
    waitsForPersonDays: Math.max(0, Math.round((best.start - ready) * 10) / 10),
  };
}

// ---------------------------------------------------------------- summaries

const toDate = (now, days) => new Date(now + days * DAY_MS).toISOString();

/** Finish distribution of any domino = the latest of its open leaves, per run. */
export function finishSamples(model, sim, dominoId) {
  const leafIds = model.openLeavesUnder(dominoId);
  const out = new Float64Array(sim.runs);
  for (const id of leafIds) {
    const f = sim.finishes[model.leafIndex.get(id)];
    for (let r = 0; r < sim.runs; r++) if (f[r] > out[r]) out[r] = f[r];
  }
  return { samples: Array.from(out).sort((a, b) => a - b), openLeaves: leafIds.length };
}

export function summarize(model, sim, dominoId) {
  const d = model.byId.get(dominoId);
  const { samples, openLeaves } = finishSamples(model, sim, dominoId);
  const now = model.now;
  if (!openLeaves) {
    return { id: dominoId, title: d?.title, state: d?.state, done: true, dueAt: d?.due_at ?? null, openLeaves: 0 };
  }
  const p = (q) => quantile(samples, q);
  const dueDays = d?.due_at ? (new Date(d.due_at).getTime() - now) / DAY_MS : null;
  const onTime = dueDays === null ? null : samples.filter((x) => x <= dueDays).length / samples.length;
  return {
    id: dominoId,
    title: d?.title,
    state: d?.state,
    done: false,
    openLeaves,
    dueAt: d?.due_at ?? null,
    p10: toDate(now, p(0.1)),
    p50: toDate(now, p(0.5)),
    p80: toDate(now, p(0.8)),
    p90: toDate(now, p(0.9)),
    p95: toDate(now, p(0.95)),
    p50Days: Math.round(p(0.5) * 10) / 10,
    p90Days: Math.round(p(0.9) * 10) / 10,
    onTime: onTime === null ? null : Math.round(onTime * 1000) / 1000,
    histogram: histogram(samples, now),
  };
}

function histogram(samples, now, bins = 14) {
  const lo = samples[0];
  const hi = samples[samples.length - 1];
  const width = Math.max((hi - lo) / bins, 1 / 24);
  const counts = Array.from({ length: bins }, (_, k) => ({ from: toDate(now, lo + k * width), to: toDate(now, lo + (k + 1) * width), count: 0 }));
  for (const x of samples) counts[Math.min(bins - 1, Math.floor((x - lo) / width))].count += 1;
  return counts.map((c) => ({ ...c, share: Math.round((c.count / samples.length) * 1000) / 1000 }));
}

// ---------------------------------------------------------------- loading + cache

export async function loadModel(client, orgId, now = Date.now()) {
  // One connection runs one query at a time, so these go in sequence.
  const dominoes = (
    await client.query(
      `SELECT d.id, d.parent_id, d.title, d.state, d.impact, d.exec_required, d.exec_done, d.effort_est_min,
              d.owner_id, d.due_at, d.progress,
              coalesce(array_agg(a.user_id) FILTER (WHERE a.user_id IS NOT NULL), '{}') AS assignees
       FROM dominoes d LEFT JOIN assignments a ON a.domino_id = d.id
       WHERE d.org_id = $1 AND d.archived_at IS NULL GROUP BY d.id`,
      [orgId],
    )
  ).rows;
  const edges = (await client.query('SELECT from_id, to_id, type, threshold FROM edges WHERE org_id = $1', [orgId])).rows;
  const users = (
    await client.query(
      `SELECT u.id, u.name, u.capacity_hours_week FROM memberships m JOIN users u ON u.id = m.user_id
       WHERE m.org_id = $1 AND m.role <> 'viewer'`,
      [orgId],
    )
  ).rows;
  const calib = await calibration(client, orgId);
  return buildModel({ dominoes, edges, users, calib, now });
}

const cache = new Map(); // orgId -> { key, at, value }
const CACHE_MS = 60_000;

/** Simulate the whole workspace; cached until something changes (or for a minute). */
export async function forecastOrg(client, orgId, { runs = 1000, seed = 42, fresh = false } = {}) {
  const { rows } = await client.query('SELECT coalesce(max(id), 0) AS v FROM events WHERE org_id = $1', [orgId]);
  const key = `${rows[0].v}:${runs}:${seed}`;
  const hit = cache.get(orgId);
  if (!fresh && hit && hit.key === key && Date.now() - hit.at < CACHE_MS) return hit.value;
  const model = await loadModel(client, orgId);
  const sim = simulate(model, { runs, seed });
  const cpm = criticalPath(model);
  const base = baseline(model);
  const value = { model, sim, cpm, base, generatedAt: new Date(model.now).toISOString(), runs };
  cache.set(orgId, { key, at: Date.now(), value });
  return value;
}

/** Keep one snapshot per plan per day so forecast accuracy can be measured when plans finish. */
export async function snapshot(client, orgId, summary) {
  if (summary.done) return;
  await client.query(
    `INSERT INTO forecast_snapshots (org_id, root_id, p50_at, p90_at, due_at, on_time)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (root_id, made_on) DO UPDATE SET p50_at = EXCLUDED.p50_at, p90_at = EXCLUDED.p90_at,
       due_at = EXCLUDED.due_at, on_time = EXCLUDED.on_time, made_at = now()`,
    [orgId, summary.id, summary.p50, summary.p90, summary.dueAt, summary.onTime],
  );
}

/**
 * Phase 4 exit gate: share of finished plans whose P90 (made 1+ days before finishing)
 * landed within 15% of the forecast horizon.
 */
export async function accuracy(client, orgId) {
  const { rows } = await client.query(
    `SELECT s.root_id, s.made_at, s.p90_at, d.fell_at
     FROM forecast_snapshots s JOIN dominoes d ON d.id = s.root_id
     WHERE s.org_id = $1 AND d.state = 'fallen' AND d.fell_at IS NOT NULL AND s.made_at < d.fell_at - interval '1 day'`,
    [orgId],
  );
  if (!rows.length) return { plans: 0, checks: 0, hitRate: null, target: 0.15 };
  let hits = 0;
  for (const r of rows) {
    const horizon = Math.max(DAY_MS, new Date(r.p90_at) - new Date(r.made_at));
    const err = Math.abs(new Date(r.fell_at) - new Date(r.p90_at)) / horizon;
    if (err <= 0.15) hits += 1;
  }
  return { plans: new Set(rows.map((r) => r.root_id)).size, checks: rows.length, hitRate: hits / rows.length, target: 0.15 };
}

/** Chance that a domino is finished by a given date (0..1), from the simulation. */
export function chanceBy(model, sim, dominoId, date) {
  const { samples, openLeaves } = finishSamples(model, sim, dominoId);
  if (!openLeaves) return 1;
  const days = (new Date(date).getTime() - model.now) / DAY_MS;
  return samples.filter((x) => x <= days).length / samples.length;
}

const day = (iso) => new Date(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

/** "50% by Thu 30 Oct, 80% by Mon 3 Nov, 95% by Wed 5 Nov" plus the deadline odds, in plain words. */
export function oddsSentence(summary) {
  if (summary.done) return `**${summary.title}** is done.`;
  const parts = [`50% by **${day(summary.p50)}**`, `80% by **${day(summary.p80)}**`, `95% by **${day(summary.p95 ?? summary.p90)}**`];
  let text = `**${summary.title}**: ${parts.join(', ')}.`;
  if (summary.dueAt && summary.onTime !== null) {
    const pct = Math.round(summary.onTime * 100);
    text += ` Deadline **${day(summary.dueAt)}**: ${pct}% chance${pct >= 80 ? ' (on track)' : pct >= 50 ? ' (at risk)' : ' (unlikely as things stand)'}.`;
  }
  return text;
}

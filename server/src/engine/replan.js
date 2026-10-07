// Auto-replan (spec 5.7): concrete options for a plan that is late or at risk, each one
// re-simulated so its effect on P90 and on-time probability is measured, not guessed.
// Nothing changes until a lead or the plan's owner applies an option.
import { AppError } from './errors.js';
import { addEvent } from './context.js';
import { forecastOrg, simulate, summarize, baseline, driver, quantile, finishSamples } from './forecast.js';
import { setAssignees } from './assign.js';
import { archiveDomino, updateDomino } from './cascade.js';

const EVAL_RUNS = 400;
const EVAL_SEED = 7;
const DAY_MS = 864e5;
const fmt = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

function evaluate(model, rootId, modifiers = {}) {
  const sim = simulate(model, { runs: EVAL_RUNS, seed: EVAL_SEED, modifiers });
  const s = summarize(model, sim, rootId);
  return { p50: s.p50, p90: s.p90, p90Days: s.p90Days, onTime: s.onTime };
}

/** When does each person run out of queued work (expected case)? */
function freeAt(model, base) {
  const out = new Map([...model.people.keys()].map((p) => [p, 0]));
  model.leaves.forEach((l, i) => l.doers.forEach((p) => out.set(p, Math.max(out.get(p) ?? 0, base.finish[i]))));
  return out;
}

export async function proposeReplan(client, orgId, rootId) {
  const f = await forecastOrg(client, orgId);
  const { model } = f;
  const root = model.byId.get(rootId);
  if (!root) throw new AppError(404, 'not_found', 'plan not found');
  const open = model.openLeavesUnder(rootId);
  if (!open.length) return { rootId, before: null, options: [], note: 'This plan is finished.' };

  const before = evaluate(model, rootId);
  const base = f.base ?? baseline(model);
  const drv = driver(model, base, rootId);
  const free = freeAt(model, base);
  const leaves = open.map((id) => model.leaves[model.leafIndex.get(id)]);
  const leastBusy = (exclude) =>
    [...free.entries()].filter(([p]) => !exclude.includes(p)).sort((a, b) => a[1] - b[1])[0]?.[0] ?? null;
  const name = (p) => model.people.get(p)?.name ?? 'someone';
  const options = [];

  // 1. Rebalance: move not-yet-started work out of the queue that sets the finish date.
  if (drv?.personId && model.people.size > 1) {
    const p = drv.personId;
    const movable = leaves
      .filter((l) => l.doers.length === 1 && l.doers[0] === p)
      .filter((l) => ['standing', 'locked'].includes(model.byId.get(l.id).state) && model.byId.get(l.id).exec_done === 0)
      .sort((a, b) => base.start[model.leafIndex.get(b.id)] - base.start[model.leafIndex.get(a.id)])
      .slice(0, 3);
    const q = leastBusy([p]);
    if (movable.length && q) {
      const doers = new Map(movable.map((l) => [l.id, [q]]));
      options.push({
        kind: 'rebalance',
        title: `Move ${movable.length} item${movable.length === 1 ? '' : 's'} from ${name(p)} to ${name(q)}`,
        detail: `${name(p)}'s queue sets the finish date. ${name(q)} is free soonest. Moves: ${movable.map((l) => l.title).join(', ')}.`,
        changes: movable.map((l) => ({ type: 'assign', dominoId: l.id, userIds: [q] })),
        after: evaluate(model, rootId, { doers }),
      });
    }
  }

  // 2. Pair up on the item that finishes last.
  if (drv && model.people.size > 1) {
    const leaf = model.leaves[model.leafIndex.get(drv.dominoId)];
    const current = leaf.doers.length ? leaf.doers : [];
    const q = leastBusy(current);
    if (q && leaf.hours >= 4 && current.length < 3) {
      const doers = new Map([[leaf.id, [...current, q]]]);
      options.push({
        kind: 'pair',
        title: `Add ${name(q)} to “${leaf.title}”`,
        detail: `“${leaf.title}” finishes last (${Math.round(leaf.hours)}h of work). Sharing it splits the hours.`,
        changes: [{ type: 'assign', dominoId: leaf.id, userIds: [...current, q] }],
        after: evaluate(model, rootId, { doers }),
      });
    }
  }

  // 3. Defer low-impact work that has not started.
  const low = leaves
    .filter((l) => l.impact <= 2 && model.byId.get(l.id).exec_done === 0)
    .sort((a, b) => b.hours - a.hours)
    .slice(0, 3);
  if (low.length) {
    options.push({
      kind: 'defer',
      title: `Defer ${low.length} low-impact item${low.length === 1 ? '' : 's'}`,
      detail: `Archive (can be restored by a lead): ${low.map((l) => `${l.title} (impact ${l.impact})`).join(', ')}.`,
      changes: low.map((l) => ({ type: 'archive', dominoId: l.id })),
      after: evaluate(model, rootId, { drop: new Set(low.map((l) => l.id)) }),
    });
  }

  // 4. Move the deadline to a date the plan can meet with 85% confidence.
  if (root.due_at && (before.onTime ?? 1) < 0.85) {
    const { samples } = finishSamples(model, simulate(model, { runs: EVAL_RUNS, seed: EVAL_SEED }), rootId);
    const days = Math.ceil(quantile(samples, 0.85));
    const due = new Date(model.now + days * DAY_MS);
    due.setUTCHours(14, 0, 0, 0); // 17:00 in East Africa
    const dueIso = due.toISOString();
    options.push({
      kind: 'deadline',
      title: `Move the deadline to ${fmt(dueIso)}`,
      detail: `From ${fmt(root.due_at)}. The plan finishes by then in about 85% of simulations.`,
      changes: [{ type: 'due', dominoId: rootId, dueAt: dueIso }],
      after: { ...before, onTime: 0.85 },
    });
  }

  // Keep options that help; best first.
  const scored = options
    .map((o) => ({
      ...o,
      gain: {
        p90Days: Math.round((before.p90Days - o.after.p90Days) * 10) / 10,
        onTime: before.onTime === null || o.after.onTime === null ? null : Math.round((o.after.onTime - before.onTime) * 1000) / 1000,
      },
    }))
    .filter((o) => o.kind === 'deadline' || o.gain.p90Days >= 0.5 || (o.gain.onTime ?? 0) >= 0.03)
    // Real fixes first (biggest on-time gain, then days saved); moving the deadline is the last resort.
    .sort(
      (a, b) =>
        (a.kind === 'deadline') - (b.kind === 'deadline') ||
        (b.gain.onTime ?? 0) - (a.gain.onTime ?? 0) ||
        b.gain.p90Days - a.gain.p90Days,
    )
    .map((o, i) => ({ id: `${o.kind}-${i}`, ...o }));

  return { rootId, before, driver: drv, options: scored };
}

const changeSchema = (c) =>
  c &&
  typeof c.dominoId === 'string' &&
  ((c.type === 'assign' && Array.isArray(c.userIds)) || c.type === 'archive' || (c.type === 'due' && typeof c.dueAt === 'string'));

/** Apply an option's changes in one transaction (caller checks the user may edit the plan). */
export async function applyReplan(client, ctx, rootId, changes) {
  if (!Array.isArray(changes) || !changes.length || changes.length > 10 || !changes.every(changeSchema)) {
    throw new AppError(422, 'bad_changes', 'invalid replan changes');
  }
  const inPlan = await client.query(
    'SELECT descendant FROM domino_closure WHERE ancestor = $1 AND descendant = ANY($2)',
    [rootId, changes.map((c) => c.dominoId)],
  );
  const ok = new Set(inPlan.rows.map((r) => r.descendant));
  if (!changes.every((c) => ok.has(c.dominoId))) throw new AppError(422, 'outside_plan', 'changes must stay inside this plan');
  for (const c of changes) {
    if (c.type === 'assign') await setAssignees(client, ctx, c.dominoId, c.userIds);
    else if (c.type === 'archive') await archiveDomino(client, ctx, c.dominoId);
    else if (c.type === 'due') {
      if (c.dominoId !== rootId) throw new AppError(422, 'bad_changes', 'only the plan deadline can move');
      await updateDomino(client, ctx, rootId, { dueAt: new Date(c.dueAt).toISOString() });
    }
  }
  await addEvent(client, ctx, 'plan.replanned', rootId, { changes: changes.length });
}

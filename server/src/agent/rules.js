// Chief of staff: the rules that turn the state of a workspace into proposals.
// Pure functions over a loaded model, so they are easy to test and to explain.
const DAY = 864e5;
const HOURS_PER_DAY = Number(process.env.AGENT_FOCUS_HOURS_PER_DAY || 4);

export const days = (ms) => Math.floor(ms / DAY);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const quietFor = (n) => (n <= 0 ? 'activity today' : n === 1 ? 'no activity since yesterday' : `no activity for ${n} days`);

/** Add working days (skips Saturday and Sunday), keeping the time of day. */
export function addWorkingDays(from, n) {
  const d = new Date(from);
  let left = n;
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) left -= 1;
  }
  return d;
}

/** Hours of work left on a task (estimate × executions still to do; 30 min when unknown). */
export const remainingHours = (d) => ((d.effort_est_min ?? 30) * Math.max(1, d.exec_required - d.exec_done)) / 60;

/** People currently responsible: assignees, else the owner. */
export const doersOf = (d) => (d.assignees?.length ? d.assignees : d.owner_id ? [d.owner_id] : []);

/**
 * model = { now, kind ('team'|'personal'), people: Map(id → {id, name, role, capacity, openHours, openCount}),
 *           leaves: [{ id, title, state, due_at, impact, owner_id, assignees, approval_requested_at, last_activity,
 *                      created_at, started_at, effort_est_min, exec_required, exec_done, stalled_alert }],
 *           candidates: Map(dominoId → [{ userId, name, score }]) }
 * Returns proposals: [{ kind, dominoId, targetUserId, payload, title, reason, message, priority, dedupeKey }]
 */
export function propose(model) {
  const { now, people, leaves } = model;
  const team = model.kind !== 'personal';
  const name = (id) => people.get(id)?.name ?? 'someone';
  const first = (n) => String(n).split(' ')[0];
  const loadPct = (id) => {
    const p = people.get(id);
    return p ? p.openHours / Math.max(1, p.capacity) : 0;
  };
  const leads = [...people.values()].filter((p) => p.role === 'admin' || p.role === 'lead');
  const out = [];
  const taken = new Set(); // one proposal per task per run (the most useful one)
  const add = (p) => {
    if (p.dominoId && taken.has(p.dominoId)) return;
    if (p.dominoId) taken.add(p.dominoId);
    out.push(p);
  };
  // Someone lighter who could take a task (from the assignment scores), never the current doers.
  const lighter = (d, except) =>
    (model.candidates.get(d.id) ?? []).find((c) => !except.includes(c.userId) && people.has(c.userId) && loadPct(c.userId) < 0.8);

  const open = leaves.filter((d) => d.state !== 'fallen');

  // 1. Sign-offs left waiting.
  for (const d of open.filter((x) => x.approval_requested_at)) {
    const waited = days(now - Date.parse(d.approval_requested_at));
    if (waited < 2) continue;
    const lead = leads.find((l) => !doersOf(d).includes(l.id)) ?? leads[0];
    if (!lead) continue;
    add({
      kind: 'chase_signoff',
      dominoId: d.id,
      targetUserId: lead.id,
      payload: { waitingDays: waited },
      title: `Sign off “${d.title}”`,
      reason: `Finished and waiting for sign-off for ${plural(waited, 'day')}; the work after it can't start until then.`,
      message: `“${d.title}” has been waiting for your sign-off for ${plural(waited, 'day')}. Could you review it today?`,
      priority: waited >= 4 ? 1 : 2,
      dedupeKey: `chase_signoff:${d.id}`,
    });
  }

  // 2. Overdue work.
  for (const d of open.filter((x) => x.due_at && Date.parse(x.due_at) < now && !x.approval_requested_at)) {
    const late = Math.max(1, days(now - Date.parse(d.due_at)));
    const doers = doersOf(d);
    const quiet = d.last_activity ? days(now - Date.parse(d.last_activity)) : days(now - Date.parse(d.created_at));
    const who = doers[0];
    if (!who) continue; // handled by "nobody owns it" below
    const heavy = loadPct(who) > 1.1;
    const alt = team && heavy && d.state === 'standing' ? lighter(d, doers) : null;
    if (alt) {
      add({
        kind: 'reassign',
        dominoId: d.id,
        targetUserId: alt.userId,
        payload: { from: who, to: alt.userId },
        title: `Move “${d.title}” from ${first(name(who))} to ${first(alt.name)}`,
        reason: `${plural(late, 'day')} overdue and not started. ${name(who)} is at ${Math.round(loadPct(who) * 100)}% of capacity; ${alt.name} has room (${Math.round(loadPct(alt.userId) * 100)}%).`,
        message: `You've been given “${d.title}” (it's overdue, so it goes to the top of your list). ${name(who)} was overloaded.`,
        priority: 1,
        dedupeKey: `reassign:${d.id}`,
      });
    } else if (quiet >= 2) {
      add({
        kind: 'nudge',
        dominoId: d.id,
        targetUserId: who,
        payload: { lateDays: late, quietDays: quiet },
        title: `Nudge ${first(name(who))} about “${d.title}”`,
        reason: `${plural(late, 'day')} overdue, ${quietFor(quiet)}.`,
        message: `Hi ${first(name(who))}, “${d.title}” is ${plural(late, 'day')} past its deadline. What's the next step, and is anything in the way?`,
        priority: d.impact >= 5 || late >= 3 ? 1 : 2,
        dedupeKey: `nudge:${d.id}`,
      });
    } else {
      // Being worked on: give it a realistic date instead of leaving it red.
      const need = Math.max(2, Math.ceil(remainingHours(d) / HOURS_PER_DAY));
      const newDue = addWorkingDays(now, need);
      newDue.setUTCHours(new Date(d.due_at).getUTCHours(), new Date(d.due_at).getUTCMinutes(), 0, 0);
      add({
        kind: 'reschedule',
        dominoId: d.id,
        targetUserId: who,
        payload: { from: d.due_at, dueAt: newDue.toISOString() },
        title: `Move the deadline of “${d.title}” to ${newDue.toISOString().slice(0, 10)}`,
        reason: `${plural(late, 'day')} overdue but still being worked on (${quietFor(quiet)}); about ${Math.round(remainingHours(d))}h of work left.`,
        message: `The deadline for “${d.title}” moved to ${newDue.toISOString().slice(0, 10)} to match the work left.`,
        priority: 2,
        dedupeKey: `reschedule:${d.id}`,
      });
    }
  }

  // 3. Blocked for a while.
  for (const d of open.filter((x) => x.state === 'blocked')) {
    const since = d.last_activity ? days(now - Date.parse(d.last_activity)) : 0;
    if (since < 3) continue;
    const target = team ? (d.owner_id && !doersOf(d).includes(d.owner_id) ? d.owner_id : leads[0]?.id) : doersOf(d)[0];
    if (!target) continue;
    add({
      kind: 'unblock',
      dominoId: d.id,
      targetUserId: target,
      payload: { blockedDays: since, doers: doersOf(d) },
      title: `Help unblock “${d.title}”`,
      reason: `Blocked with no change for ${plural(since, 'day')}${doersOf(d).length ? ` (${doersOf(d).map(name).join(', ')})` : ''}.`,
      message: `“${d.title}” has been blocked for ${plural(since, 'day')}. Can you find out what's needed to unblock it?`,
      priority: since >= 7 ? 1 : 2,
      dedupeKey: `unblock:${d.id}`,
    });
  }

  // 4. Stalled: started, then nothing for longer than usual.
  for (const d of open.filter((x) => x.stalled_alert || x.state === 'stalled')) {
    const who = doersOf(d)[0];
    if (!who) continue;
    const quiet = d.last_activity ? days(now - Date.parse(d.last_activity)) : days(now - Date.parse(d.created_at));
    if (quiet < 2) continue;
    add({
      kind: 'nudge',
      dominoId: d.id,
      targetUserId: who,
      payload: { quietDays: quiet, stalled: true },
      title: `Check in with ${first(name(who))} on “${d.title}”`,
      reason: `Started, then ${quietFor(quiet)}: longer than its usual rhythm.`,
      message: `Hi ${first(name(who))}, “${d.title}” has been quiet for ${plural(quiet, 'day')}. Is it still on, or should we re-plan it?`,
      priority: 2,
      dedupeKey: `nudge:${d.id}`,
    });
  }

  // 5. Due soon and nobody owns it.
  if (team) {
    for (const d of open.filter((x) => !doersOf(x).length && x.due_at && Date.parse(x.due_at) - now < 3 * DAY && x.state !== 'locked')) {
      const best = (model.candidates.get(d.id) ?? []).find((c) => people.has(c.userId) && loadPct(c.userId) < 1);
      if (!best) continue;
      const left = Math.max(0, Math.round((Date.parse(d.due_at) - now) / DAY));
      add({
        kind: 'assign_owner',
        dominoId: d.id,
        targetUserId: best.userId,
        payload: { to: best.userId },
        title: `Give “${d.title}” to ${first(best.name)}`,
        reason: `${Date.parse(d.due_at) < now ? 'Overdue' : `Due in ${plural(left, 'day')}`} and nobody is on it. ${best.name} is the best fit with room (${Math.round(loadPct(best.userId) * 100)}% loaded).`,
        message: `You've been given “${d.title}”, due ${String(d.due_at instanceof Date ? d.due_at.toISOString() : d.due_at).slice(0, 10)}.`,
        priority: 1,
        dedupeKey: `assign_owner:${d.id}`,
      });
    }
  }

  // 6. Overloaded people: offer to move work they haven't started to someone with room.
  if (team) {
    for (const p of [...people.values()].filter((x) => x.openHours > x.capacity * 1.2)) {
      const movable = open
        .filter((d) => d.state === 'standing' && !d.approval_requested_at && doersOf(d).length === 1 && doersOf(d)[0] === p.id && !taken.has(d.id))
        .sort((a, b) => (Date.parse(a.due_at ?? '9999-12-31') || 0) - (Date.parse(b.due_at ?? '9999-12-31') || 0));
      let moved = 0;
      for (const d of movable) {
        if (moved >= 2) break;
        const alt = lighter(d, [p.id]);
        if (!alt) continue;
        moved += 1;
        add({
          kind: 'reassign',
          dominoId: d.id,
          targetUserId: alt.userId,
          payload: { from: p.id, to: alt.userId },
          title: `Move “${d.title}” from ${first(p.name)} to ${first(alt.name)}`,
          reason: `${p.name} has ${Math.round(p.openHours)}h open against ${p.capacity}h/week (${Math.round(loadPct(p.id) * 100)}%). ${alt.name} is at ${Math.round(loadPct(alt.userId) * 100)}% and fits this task.`,
          message: `You've been given “${d.title}” to balance the team's load.`,
          priority: 2,
          dedupeKey: `reassign:${d.id}`,
        });
      }
    }
  }

  return out.sort((a, b) => a.priority - b.priority);
}

/** A short plain briefing for leads, without a model. */
export function briefing(model, proposals) {
  const { now, leaves, people } = model;
  const open = leaves.filter((d) => d.state !== 'fallen');
  const overdue = open.filter((d) => d.due_at && Date.parse(d.due_at) < now).length;
  const blocked = open.filter((d) => d.state === 'blocked').length;
  const signoff = open.filter((d) => d.approval_requested_at).length;
  const heavy = [...people.values()].filter((p) => p.openHours > p.capacity * 1.2).map((p) => `${p.name} (${Math.round((p.openHours / p.capacity) * 100)}%)`);
  const lines = [
    `${open.length} open tasks: ${overdue} overdue, ${blocked} blocked, ${signoff} waiting for sign-off.`,
    heavy.length ? `Over capacity: ${heavy.join(', ')}.` : 'Nobody is over capacity.',
    proposals.length
      ? `${plural(proposals.length, 'suggestion')} ready, ${proposals.filter((p) => p.priority === 1).length} urgent.`
      : 'Nothing needs your attention right now.',
  ];
  return lines.join('\n');
}

// Report sections about how work actually flows and about the data itself:
//   - timing: for finished tasks, how long from created to started (waiting) and started to finished (doing),
//     against the estimate, by person and by step;
//   - dataHealth: how complete the data is for measuring performance, with what to change to get more;
//   - training: how many examples exist for each model we may train, and exports in JSONL.
import { buildPrompt } from '../ai/decomposer.js';

const HOUR = 36e5;
const median = (xs) => {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const r1 = (x) => (x == null ? null : Math.round(x * 10) / 10);
const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);
// A task marked done within a few minutes of starting was clicked through: it says nothing about time.
const MIN_REAL_MINUTES = 6;

/** Finished tasks in the period: waiting time, doing time, estimate vs actual, per person and per step. */
export async function timing(client, { orgId, teamId = null, start, end }) {
  const rows = (
    await client.query(
      `SELECT d.id, d.title, d.level, d.created_at, d.started_at, d.fell_at, d.due_at, d.effort_est_min, d.exec_required, d.exec_steps,
              coalesce((SELECT a.user_id FROM assignments a WHERE a.domino_id = d.id ORDER BY a.user_id LIMIT 1), d.owner_id) AS doer,
              (SELECT sum(x.minutes_spent) FROM executions x WHERE x.domino_id = d.id) AS logged_min,
              (SELECT count(*) FROM executions x WHERE x.domino_id = d.id) AS execs,
              (SELECT array_agg(x.created_at ORDER BY x.created_at) FROM executions x WHERE x.domino_id = d.id) AS exec_times
       FROM dominoes d
       WHERE d.org_id = $1 AND d.archived_at IS NULL AND ($2::uuid IS NULL OR d.team_id = $2)
         AND d.state = 'fallen' AND d.fell_at >= $3 AND d.fell_at < $4
         AND NOT EXISTS (SELECT 1 FROM dominoes c WHERE c.parent_id = d.id AND c.archived_at IS NULL)
       ORDER BY d.fell_at DESC`,
      [orgId, teamId, start, end],
    )
  ).rows;
  const names = new Map(
    (await client.query('SELECT u.id, u.name, u.capacity_hours_week FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = $1', [orgId])).rows.map((u) => [u.id, u]),
  );
  const tasks = rows.map((d) => {
    const created = Date.parse(d.created_at);
    const started = d.started_at ? Date.parse(d.started_at) : null;
    const fell = Date.parse(d.fell_at);
    const doingH = started ? (fell - started) / HOUR : null;
    const real = started != null && doingH * 60 >= MIN_REAL_MINUTES;
    const estH = d.effort_est_min ? (d.effort_est_min * d.exec_required) / 60 : null;
    const loggedH = d.logged_min ? Number(d.logged_min) / 60 : null;
    const times = (d.exec_times ?? []).map((t) => Date.parse(t));
    const gaps = [];
    for (let i = 0; i < times.length; i++) gaps.push(((times[i] - (i === 0 ? started ?? times[0] : times[i - 1])) / HOUR));
    return {
      id: d.id,
      title: d.title,
      level: d.level,
      who: names.get(d.doer)?.name ?? null,
      doer: d.doer,
      createdAt: d.created_at,
      startedAt: d.started_at,
      finishedAt: d.fell_at,
      waitHours: started ? r1((started - created) / HOUR) : null,
      doingHours: real ? r1(doingH) : null,
      totalHours: r1((fell - created) / HOUR),
      estimateHours: r1(estH),
      loggedHours: r1(loggedH),
      // Actual vs estimate: logged minutes when there are any, else elapsed doing time.
      vsEstimate: estH ? r1((loggedH ?? (real ? doingH : null)) / estH) : null,
      onTime: d.due_at ? fell <= Date.parse(d.due_at) : null,
      steps: d.exec_required,
      stepHours: real && gaps.length > 1 ? r1(median(gaps.slice(1))) : null,
      clickedThrough: !real,
    };
  });
  const real = tasks.filter((t) => !t.clickedThrough);
  const byPerson = new Map();
  for (const t of real) {
    if (!t.doer) continue;
    if (!byPerson.has(t.doer)) byPerson.set(t.doer, []);
    byPerson.get(t.doer).push(t);
  }
  return {
    finished: tasks.length,
    measured: real.length,
    clickedThrough: tasks.length - real.length,
    medianWaitHours: r1(median(real.map((t) => t.waitHours))),
    medianDoingHours: r1(median(real.map((t) => t.doingHours))),
    medianTotalHours: r1(median(tasks.map((t) => t.totalHours))),
    medianVsEstimate: r1(median(real.map((t) => t.vsEstimate))),
    medianStepHours: r1(median(real.map((t) => t.stepHours))),
    people: [...byPerson.entries()]
      .map(([id, ts]) => ({
        id,
        name: names.get(id)?.name ?? '—',
        tasks: ts.length,
        medianDoingHours: r1(median(ts.map((t) => t.doingHours))),
        medianWaitHours: r1(median(ts.map((t) => t.waitHours))),
        medianVsEstimate: r1(median(ts.map((t) => t.vsEstimate))),
      }))
      .sort((a, b) => b.tasks - a.tasks),
    byLevel: ['objective', 'project', 'task', 'action']
      .map((level) => {
        const ts = real.filter((t) => t.level === level);
        return { level, tasks: ts.length, medianDoingHours: r1(median(ts.map((t) => t.doingHours))) };
      })
      .filter((x) => x.tasks),
    tasks: tasks.slice(0, 60),
  };
}

const status = (value, good, ok) => (value == null ? 'none' : value >= good ? 'good' : value >= ok ? 'ok' : 'poor');

/** How complete the data is for measuring performance (whole workspace or team, all time). */
export async function dataHealth(client, { orgId, teamId = null }) {
  const scope = `d.org_id = $1 AND d.archived_at IS NULL AND ($2::uuid IS NULL OR d.team_id = $2)
    AND NOT EXISTS (SELECT 1 FROM dominoes c WHERE c.parent_id = d.id AND c.archived_at IS NULL)`;
  const a = (
    await client.query(
      `SELECT count(*)::int AS leaves,
              count(*) FILTER (WHERE d.effort_est_min IS NOT NULL)::int AS with_estimate,
              count(*) FILTER (WHERE d.description IS NOT NULL AND btrim(d.description) <> '')::int AS with_description,
              count(*) FILTER (WHERE d.state <> 'fallen')::int AS open,
              count(*) FILTER (WHERE d.state <> 'fallen' AND d.due_at IS NOT NULL)::int AS open_with_due,
              count(*) FILTER (WHERE d.state <> 'fallen' AND (d.owner_id IS NOT NULL OR EXISTS (SELECT 1 FROM assignments x WHERE x.domino_id = d.id)))::int AS open_with_doer,
              count(*) FILTER (WHERE d.state = 'fallen')::int AS finished,
              count(*) FILTER (WHERE d.state = 'fallen' AND d.started_at IS NOT NULL AND d.fell_at >= d.started_at + interval '${MIN_REAL_MINUTES} minutes')::int AS finished_timed,
              count(*) FILTER (WHERE d.exec_required > 1)::int AS multi,
              count(*) FILTER (WHERE d.exec_required > 1 AND d.exec_steps IS NOT NULL AND array_length(d.exec_steps, 1) > 0)::int AS multi_named
       FROM dominoes d WHERE ${scope}`,
      [orgId, teamId],
    )
  ).rows[0];
  const x = (
    await client.query(
      `SELECT count(*)::int AS execs, count(*) FILTER (WHERE x.minutes_spent IS NOT NULL)::int AS with_minutes,
              count(*) FILTER (WHERE x.note IS NOT NULL AND btrim(x.note) <> '')::int AS with_note
       FROM executions x JOIN dominoes d ON d.id = x.domino_id WHERE ${scope}`,
      [orgId, teamId],
    )
  ).rows[0];
  const p = (
    await client.query(
      `SELECT count(*)::int AS people, count(*) FILTER (WHERE coalesce(array_length(u.skills, 1), 0) > 0)::int AS with_skills
       FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = $1 AND m.role <> 'viewer'`,
      [orgId],
    )
  ).rows[0];
  const c = (await client.query(`SELECT count(*)::int AS n FROM comments k JOIN dominoes d ON d.id = k.domino_id WHERE ${scope.replace('AND NOT EXISTS', 'AND k.deleted_at IS NULL AND NOT EXISTS')}`, [orgId, teamId])).rows[0];
  const item = (key, label, have, of, good, ok, why, how) => {
    const v = pct(have, of);
    return { key, label, have, of, pct: v, status: of ? status(v, good, ok) : 'none', why, how };
  };
  const items = [
    item('estimates', 'Tasks with a time estimate', a.with_estimate, a.leaves, 70, 40, 'Forecasts, workload and pace all compare real time with the estimate.', 'Fill “Effort” when creating tasks; the AI planner sets it for you.'),
    item('timed', 'Finished tasks with real start → finish times', a.finished_timed, a.finished, 60, 30, 'Time-to-complete, cycle time and each person’s pace come from these.', 'Press Start when work begins, and finish when it really ends (not both at once).'),
    item('minutes', 'Executions with minutes logged', x.with_minutes, x.execs, 50, 20, 'The most accurate measure of effort; it calibrates forecasts per person.', 'Type the minutes when logging a step.'),
    item('deadlines', 'Open tasks with a deadline', a.open_with_due, a.open, 60, 30, 'On-time rates, risk alerts and odds need a date to aim for.', 'Add due dates, or ask the chat “give it a deadline”.'),
    item('owners', 'Open tasks with an owner or assignee', a.open_with_doer, a.open, 90, 70, 'Workload, queues and per-person performance need a doer.', 'Assign tasks; the chief of staff suggests who has room.'),
    item('steps', 'Multi-step tasks with named steps', a.multi_named, a.multi, 70, 40, 'Named steps show where time goes inside a task and teach the step-breakdown model.', '“Break it down” in the chat, or the Steps button in the planner.'),
    item('descriptions', 'Tasks with a description', a.with_description, a.leaves, 50, 20, 'Context makes AI drafts, search and model training better.', 'Write a line of context when creating a task.'),
    item('notes', 'Executions with a work note', x.with_note, x.execs, 30, 10, 'Notes explain delays and feed the workspace memory.', 'Add a short note when logging a step.'),
    item('skills', 'People with skills listed', p.with_skills, p.people, 80, 50, 'Assignment suggestions match skills to tasks.', 'Add skills on the Team page.'),
  ];
  const score = Math.round(items.filter((i) => i.of).reduce((t, i) => t + Math.min(100, i.pct ?? 0), 0) / Math.max(1, items.filter((i) => i.of).length));
  return { score, items, comments: c.n, leaves: a.leaves, finished: a.finished };
}

/** Examples available for each model we may train, with a target and how to grow it. */
export async function trainingReadiness(client, { orgId }) {
  const one = async (sql, args = [orgId]) => (await client.query(sql, args)).rows[0];
  const planner = await one(
    `SELECT count(*) FILTER (WHERE status = 'accepted')::int AS accepted, count(*) FILTER (WHERE status = 'discarded')::int AS discarded,
            count(*) FILTER (WHERE status = 'accepted' AND kept_ratio < 1)::int AS edited
     FROM ai_drafts WHERE org_id = $1 AND provider NOT IN ('none')`,
  );
  const chat = await one(
    `SELECT count(*) FILTER (WHERE role = 'user')::int AS questions,
            count(*) FILTER (WHERE role = 'assistant' AND meta->'actions' @> '[{"status":"done"}]')::int AS confirmed,
            count(*) FILTER (WHERE role = 'assistant' AND meta->'actions' @> '[{"status":"dismissed"}]')::int AS dismissed
     FROM assistant_messages WHERE org_id = $1`,
  );
  const steps = await one(
    `SELECT count(*)::int AS n FROM dominoes WHERE org_id = $1 AND archived_at IS NULL AND exec_steps IS NOT NULL AND array_length(exec_steps, 1) >= 2`,
  );
  const estimates = await one(
    `SELECT count(*)::int AS n FROM dominoes d WHERE d.org_id = $1 AND d.state = 'fallen' AND d.effort_est_min IS NOT NULL
       AND (EXISTS (SELECT 1 FROM executions x WHERE x.domino_id = d.id AND x.minutes_spent IS NOT NULL)
            OR (d.started_at IS NOT NULL AND d.fell_at >= d.started_at + interval '${MIN_REAL_MINUTES} minutes'))`,
  );
  const agent = await one(
    `SELECT count(*) FILTER (WHERE status = 'applied')::int AS applied, count(*) FILTER (WHERE status = 'dismissed')::int AS dismissed FROM agent_proposals WHERE org_id = $1`,
  );
  const memory = await one('SELECT count(*)::int AS n FROM brain_chunks WHERE org_id = $1');
  const row = (key, label, have, target, uses, how, exportable = true) => ({
    key,
    label,
    have,
    target,
    pct: Math.min(100, Math.round((have / target) * 100)),
    status: have >= target ? 'ready' : have >= target / 4 ? 'growing' : 'early',
    uses,
    how,
    exportable,
  });
  return [
    row('planner', 'Plans drafted and accepted', planner.accepted, 50, `Fine-tune the planner on your own plans (${planner.edited} were edited before accepting, the most useful kind).`, 'Plan with AI (or “plan X” in the chat), edit, then Create.'),
    row('steps', 'Tasks broken into named steps', steps.n, 200, 'Teach the model how your team breaks work down.', '“Break it down” in the chat; name steps in the planner.'),
    row('estimates', 'Finished tasks with estimate and real time', estimates.n, 100, 'Train a time-estimate model and calibrate forecasts.', 'Estimate tasks, press Start when work begins, log minutes.'),
    row('chat', 'Chat suggestions confirmed', chat.confirmed, 150, `Fine-tune the assistant on what people actually accept (${chat.dismissed} dismissed: negative examples).`, 'Use the chat to add, start, log and break down work.'),
    row('agent', 'Chief-of-staff decisions', agent.applied + agent.dismissed, 60, `Learn which suggestions leads act on (${agent.applied} applied, ${agent.dismissed} dismissed).`, 'Approve or dismiss suggestions on the Chief of staff page.'),
    row('memory', 'Workspace memory pieces', memory.n, 500, 'Search and cited answers get better with more written context.', 'Comments, notes, descriptions and attached files.', false),
  ];
}

const KINDS = ['planner', 'steps', 'estimates', 'chat', 'agent'];
export const trainingKinds = KINDS;

/**
 * Training examples as JSON lines. Chat-style kinds use the {"messages":[…]} format that most
 * fine-tuning tools (Ollama/Unsloth/OpenAI-style) accept; tabular kinds are one record per line.
 */
export async function exportTraining(client, { orgId, kind }) {
  const lines = [];
  if (kind === 'planner') {
    const rows = (await client.query("SELECT objective, draft, kept_ratio, due_at FROM ai_drafts WHERE org_id = $1 AND status = 'accepted' ORDER BY created_at", [orgId])).rows;
    const outline = (n, depth = 0) => {
      const head = depth === 0 ? `# ${n.title}` : depth === 1 ? `## ${n.title} | ${n.impact}` : `${'  '.repeat(depth - 2)}- ${n.title} | ${n.impact} | ${n.effortEstMin ?? ''}${n.execSteps?.length ? ` | ${n.execSteps.join('; ')}` : ''}`;
      return [head, ...(n.children ?? []).map((c) => outline(c, depth + 1))].join('\n');
    };
    for (const r of rows) {
      const d = r.draft;
      if (!d?.objective) continue;
      lines.push({ messages: [{ role: 'user', content: buildPrompt({ objective: r.objective, dueAt: r.due_at }) }, { role: 'assistant', content: outline(d.objective) }], meta: { keptRatio: r.kept_ratio == null ? null : Number(r.kept_ratio) } });
    }
  } else if (kind === 'steps') {
    const rows = (await client.query('SELECT title, description, exec_steps FROM dominoes WHERE org_id = $1 AND archived_at IS NULL AND exec_steps IS NOT NULL AND array_length(exec_steps, 1) >= 2 ORDER BY created_at', [orgId])).rows;
    for (const r of rows) lines.push({ messages: [{ role: 'user', content: `Task: ${r.title}${r.description ? `\nDetails: ${r.description}` : ''}` }, { role: 'assistant', content: JSON.stringify({ steps: r.exec_steps }) }] });
  } else if (kind === 'estimates') {
    const rows = (
      await client.query(
        `SELECT d.title, d.level, d.effort_est_min, d.exec_required, d.exec_steps, d.impact, d.started_at, d.fell_at,
                (SELECT sum(x.minutes_spent) FROM executions x WHERE x.domino_id = d.id) AS logged_min,
                coalesce((SELECT a.user_id FROM assignments a WHERE a.domino_id = d.id LIMIT 1), d.owner_id) AS doer
         FROM dominoes d WHERE d.org_id = $1 AND d.state = 'fallen' AND d.effort_est_min IS NOT NULL ORDER BY d.fell_at`,
        [orgId],
      )
    ).rows;
    for (const r of rows) {
      const doingMin = r.started_at ? (Date.parse(r.fell_at) - Date.parse(r.started_at)) / 60000 : null;
      if (r.logged_min == null && !(doingMin >= MIN_REAL_MINUTES)) continue;
      lines.push({ title: r.title, level: r.level, impact: r.impact, estimateMinutes: r.effort_est_min * r.exec_required, steps: r.exec_steps ?? null, executions: r.exec_required, loggedMinutes: r.logged_min == null ? null : Number(r.logged_min), elapsedMinutes: doingMin == null ? null : Math.round(doingMin), person: r.doer });
    }
  } else if (kind === 'chat') {
    const rows = (await client.query('SELECT id, role, content, meta FROM assistant_messages WHERE org_id = $1 ORDER BY user_id, id', [orgId])).rows;
    for (let i = 1; i < rows.length; i++) {
      const a = rows[i];
      const q = rows[i - 1];
      if (a.role !== 'assistant' || q.role !== 'user') continue;
      const acts = a.meta?.actions ?? [];
      const decided = acts.filter((x) => x.status === 'done' || x.status === 'dismissed');
      if (!decided.length) continue;
      const kept = acts.filter((x) => x.status === 'done').map(({ status, label, resultId, ...x }) => x);
      lines.push({
        messages: [{ role: 'user', content: q.content }, { role: 'assistant', content: JSON.stringify({ reply: a.content, actions: kept }) }],
        meta: { accepted: kept.length, dismissed: decided.length - kept.length },
      });
    }
  } else if (kind === 'agent') {
    const rows = (await client.query("SELECT kind, title, reason, message, priority, status FROM agent_proposals WHERE org_id = $1 AND status IN ('applied', 'dismissed') ORDER BY created_at", [orgId])).rows;
    for (const r of rows) lines.push({ kind: r.kind, title: r.title, reason: r.reason, message: r.message, priority: r.priority, decision: r.status });
  }
  return lines.map((l) => JSON.stringify(l)).join('\n') + (lines.length ? '\n' : '');
}

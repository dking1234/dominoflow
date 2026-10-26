// Plan templates: save any plan's structure (tasks, steps, effort, priorities, links, relative due dates) and
// start new plans from it. A few ready-made templates are built in.
import { addEdge, createDomino } from './cascade.js';
import { AppError } from './errors.js';

const n = (key, parentKey, title, extra = {}) => ({ key, parentKey, title, ...extra });
export const BUILTIN = [
  {
    id: 'builtin-launch',
    name: 'Product launch',
    description: 'Plan, build, test, announce and review a launch.',
    tree: {
      nodes: [
        n('root', null, 'Product launch', { level: 'objective' }),
        n('plan', 'root', 'Plan', { level: 'project' }),
        n('p1', 'plan', 'Agree goals and launch date', { effortEstMin: 60, dueOffsetDays: 3 }),
        n('p2', 'plan', 'List features and owners', { effortEstMin: 90, dueOffsetDays: 5 }),
        n('build', 'root', 'Build', { level: 'project' }),
        n('b1', 'build', 'Build the features', { effortEstMin: 1200, dueOffsetDays: 21, priority: 'high' }),
        n('b2', 'build', 'Test with 5 users', { effortEstMin: 240, dueOffsetDays: 25, execRequired: 5 }),
        n('go', 'root', 'Launch', { level: 'project' }),
        n('g1', 'go', 'Prepare the announcement', { effortEstMin: 120, dueOffsetDays: 26 }),
        n('g2', 'go', 'Go live', { effortEstMin: 60, dueOffsetDays: 28, priority: 'urgent' }),
        n('g3', 'go', 'Review after 2 weeks', { effortEstMin: 60, dueOffsetDays: 42 }),
      ],
      edges: [
        { from: 'p2', to: 'b1' },
        { from: 'b1', to: 'b2' },
        { from: 'b2', to: 'g2' },
        { from: 'g1', to: 'g2' },
        { from: 'g2', to: 'g3' },
      ],
    },
  },
  {
    id: 'builtin-event',
    name: 'Event or workshop',
    description: 'Venue, invitations, logistics, the day and follow-up.',
    tree: {
      nodes: [
        n('root', null, 'Event', { level: 'objective' }),
        n('v', 'root', 'Book the venue', { effortEstMin: 120, dueOffsetDays: 5, priority: 'high' }),
        n('i', 'root', 'Send invitations', { effortEstMin: 90, dueOffsetDays: 7 }),
        n('a', 'root', 'Agenda and speakers', { effortEstMin: 180, dueOffsetDays: 10 }),
        n('l', 'root', 'Transport, food and materials', { effortEstMin: 240, dueOffsetDays: 14, execSteps: ['Transport', 'Food', 'Printing'] }),
        n('d', 'root', 'Run the event', { effortEstMin: 480, dueOffsetDays: 21, priority: 'urgent' }),
        n('f', 'root', 'Thank-you notes and report', { effortEstMin: 120, dueOffsetDays: 24 }),
      ],
      edges: [
        { from: 'v', to: 'i' },
        { from: 'i', to: 'd' },
        { from: 'a', to: 'd' },
        { from: 'l', to: 'd' },
        { from: 'd', to: 'f' },
      ],
    },
  },
  {
    id: 'builtin-onboarding',
    name: 'New team member',
    description: 'Accounts, introductions and the first 30 days.',
    tree: {
      nodes: [
        n('root', null, 'Onboard a new team member', { level: 'objective' }),
        n('acc', 'root', 'Set up email and DominoFlow accounts', { effortEstMin: 30, dueOffsetDays: 0, priority: 'high' }),
        n('eq', 'root', 'Laptop and tools ready', { effortEstMin: 60, dueOffsetDays: 0 }),
        n('intro', 'root', 'Meet the team', { effortEstMin: 120, dueOffsetDays: 2, execRequired: 3 }),
        n('w1', 'root', 'First small task done', { effortEstMin: 240, dueOffsetDays: 7 }),
        n('d30', 'root', '30-day check-in', { effortEstMin: 45, dueOffsetDays: 30 }),
      ],
      edges: [
        { from: 'acc', to: 'intro' },
        { from: 'intro', to: 'w1' },
        { from: 'w1', to: 'd30' },
      ],
    },
  },
  {
    id: 'builtin-field',
    name: 'Field survey',
    description: 'Prepare, visit sites, collect data, clean it and report.',
    tree: {
      nodes: [
        n('root', null, 'Field survey', { level: 'objective' }),
        n('prep', 'root', 'Prepare forms and route', { effortEstMin: 180, dueOffsetDays: 3 }),
        n('team', 'root', 'Brief the field team', { effortEstMin: 60, dueOffsetDays: 4 }),
        n('visit', 'root', 'Visit sites', { effortEstMin: 2400, dueOffsetDays: 14, execRequired: 10, priority: 'high' }),
        n('clean', 'root', 'Clean and check the data', { effortEstMin: 480, dueOffsetDays: 17 }),
        n('rep', 'root', 'Write the report', { effortEstMin: 480, dueOffsetDays: 21 }),
      ],
      edges: [
        { from: 'prep', to: 'visit' },
        { from: 'team', to: 'visit' },
        { from: 'visit', to: 'clean' },
        { from: 'clean', to: 'rep' },
      ],
    },
  },
];

const countTasks = (tree) => tree.nodes.filter((x) => !tree.nodes.some((y) => y.parentKey === x.key)).length;
export const builtinList = () => BUILTIN.map((t) => ({ id: t.id, name: t.name, description: t.description, taskCount: countTasks(t.tree), builtin: true }));

/** Capture a plan (and everything inside it) as a template tree. */
export async function captureTree(c, orgId, rootId) {
  const rows = (
    await c.query(
      `SELECT d.*, cl.depth FROM domino_closure cl JOIN dominoes d ON d.id = cl.descendant
       WHERE cl.ancestor = $1 AND d.org_id = $2 AND d.archived_at IS NULL ORDER BY cl.depth, d.seq`,
      [rootId, orgId],
    )
  ).rows;
  if (!rows.length) throw new AppError(404, 'not_found', 'plan not found');
  const root = rows[0];
  const base = new Date(root.created_at).getTime();
  const key = new Map(rows.map((r, i) => [r.id, `n${i}`]));
  const nodes = rows.map((r) => ({
    key: key.get(r.id),
    parentKey: r.id === root.id ? null : key.get(r.parent_id) ?? null,
    title: r.title,
    description: r.description ?? undefined,
    level: r.level,
    execRequired: r.exec_required > 1 ? r.exec_required : undefined,
    execSteps: r.exec_steps?.length ? r.exec_steps : undefined,
    effortEstMin: r.effort_est_min ?? undefined,
    impact: r.impact,
    priority: r.priority !== 'normal' ? r.priority : undefined,
    requiresApproval: r.requires_approval || undefined,
    dueOffsetDays: r.due_at ? Math.max(0, Math.round((new Date(r.due_at).getTime() - base) / 864e5)) : undefined,
  }));
  const ids = [...key.keys()];
  const edges = (await c.query('SELECT from_id, to_id, type, threshold FROM edges WHERE from_id = ANY($1) AND to_id = ANY($1)', [ids])).rows.map((e) => ({
    from: key.get(e.from_id),
    to: key.get(e.to_id),
    type: e.type,
    threshold: e.threshold ?? undefined,
  }));
  return { tree: { nodes, edges }, title: root.title, taskCount: countTasks({ nodes }) };
}

/** Create a new plan from a template tree. Due dates count from `start`. Returns the new root id. */
export async function instantiate(c, ctx, tree, { title, start = new Date(), teamId = null } = {}) {
  const startMs = new Date(start).setHours(17, 0, 0, 0);
  const idOf = new Map();
  const pending = [...tree.nodes];
  let guard = 0;
  while (pending.length && guard++ < 10_000) {
    const i = pending.findIndex((x) => !x.parentKey || idOf.has(x.parentKey));
    if (i < 0) throw new AppError(422, 'bad_template', 'this template is broken (a task has no parent)');
    const x = pending.splice(i, 1)[0];
    const d = await createDomino(c, ctx, {
      title: !x.parentKey && title ? title : x.title,
      description: x.description ?? null,
      ...(x.level ? { level: x.level } : {}),
      parentId: x.parentKey ? idOf.get(x.parentKey) : null,
      execRequired: x.execRequired ?? 1,
      execSteps: x.execSteps ?? null,
      effortEstMin: x.effortEstMin ?? null,
      impact: x.impact ?? 3,
      priority: x.priority ?? 'normal',
      requiresApproval: Boolean(x.requiresApproval),
      dueAt: x.dueOffsetDays != null ? new Date(startMs + x.dueOffsetDays * 864e5).toISOString() : null,
      ...(teamId && !x.parentKey ? { teamId } : {}),
    });
    idOf.set(x.key, d.id);
  }
  for (const e of tree.edges ?? []) {
    if (idOf.has(e.from) && idOf.has(e.to)) await addEdge(c, ctx, { fromId: idOf.get(e.from), toId: idOf.get(e.to), type: e.type ?? 'full', ...(e.threshold ? { threshold: Number(e.threshold) } : {}) });
  }
  return idOf.get(tree.nodes.find((x) => !x.parentKey).key);
}

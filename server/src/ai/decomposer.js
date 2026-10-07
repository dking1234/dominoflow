// AI decomposer (spec 5.1): objective text -> editable draft domino tree.
// Nothing is saved as dominoes until the user accepts the (possibly edited) draft.
import { AppError } from '../engine/errors.js';
import { completeJson, aiConfig } from './provider.js';
import { createDomino, addEdge } from '../engine/cascade.js';

export const MAX_NODES = 60;
const LEVELS = ['objective', 'project', 'task', 'action'];
const EDGE_TYPES = ['full', 'partial', 'join_all', 'join_any', 'soft'];

const clampInt = (v, lo, hi, dflt) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};

// Models are messy: accept the shapes they commonly produce and repair them rather than reject.
const CHILD_KEYS = ['children', 'projects', 'tasks', 'subtasks', 'actions', 'steps', 'items', 'milestones'];
const EDGE_KEYS = ['edges', 'dependencies', 'chains', 'links', 'sequence'];
const WRAPPER_KEYS = ['objective', 'plan', 'root', 'goal', 'tree', 'draft'];
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const titleOf = (n) => {
  if (typeof n === 'string') return n;
  const t = n?.title ?? n?.name ?? n?.label ?? n?.text ?? n?.task;
  return typeof t === 'string' || typeof t === 'number' ? String(t) : '';
};
const childrenOf = (n) => {
  if (!isObj(n)) return [];
  for (const k of CHILD_KEYS) if (Array.isArray(n[k])) return n[k];
  return [];
};
const firstDefined = (...vals) => vals.find((v) => v !== undefined && v !== null && v !== '');

/** Find the objective node and the edge list in whatever shape the model returned. */
function unwrap(raw) {
  let root = raw;
  let edges;
  let notes;
  for (let i = 0; i < 3 && isObj(root); i++) {
    edges ??= EDGE_KEYS.map((k) => root[k]).find(Array.isArray);
    notes ??=
      typeof root.notes === 'string' ? root.notes : typeof root.assumptions === 'string' ? root.assumptions : undefined;
    const inner = WRAPPER_KEYS.map((k) => root[k]).find(isObj);
    if (!inner || titleOf(root)) break; // root itself is the objective
    root = inner;
  }
  return { root, edges: edges ?? [], notes };
}

/**
 * Validate and repair a draft: levels follow depth, numbers are clamped, keys are unique,
 * blank items are dropped, edges that point nowhere, link parent/child, or would form a
 * cycle are dropped. Edges may reference keys or titles.
 */
export function normalizeDraft(raw) {
  const { root, edges: rawEdges, notes } = unwrap(raw);
  if (!isObj(root) || !titleOf(root).trim()) {
    throw new AppError(422, 'bad_draft', 'the plan needs an objective with a title');
  }
  const used = new Set();
  const keyOf = new Map(); // original key -> final key
  let count = 0;
  const dropped = [];

  const titleKey = new Map(); // lower-case title -> final key (for edges written by title)
  const walk = (n, depth, parentKey) => {
    const rawTitle = titleOf(n).trim();
    if (!rawTitle) return null; // blank item (e.g. cleared in the editor)
    if (count >= MAX_NODES) {
      dropped.push(rawTitle);
      return null;
    }
    if (!isObj(n)) n = { title: rawTitle };
    count += 1;
    let key =
      String(n.key ?? '')
        .trim()
        .replace(/\s+/g, '-')
        .slice(0, 40) || `n${count}`;
    while (used.has(key)) key = `${key}-${count}`;
    used.add(key);
    if (n.key !== undefined && !keyOf.has(String(n.key))) keyOf.set(String(n.key), key);
    const level = LEVELS[Math.min(depth, LEVELS.length - 1)];
    const node = {
      key,
      title: rawTitle.slice(0, 200),
      description: n.description ? String(n.description).slice(0, 2000) : undefined,
      level,
      impact: clampInt(firstDefined(n.impact, n.priority), 1, 6, depth === 0 ? 6 : 3),
      execRequired: clampInt(firstDefined(n.execRequired, n.exec_required, n.executions, n.repetitions), 1, 1000, 1),
      effortEstMin: (() => {
        const v = firstDefined(n.effortEstMin, n.effort_est_min, n.effortMinutes, n.minutes);
        return v === undefined ? undefined : clampInt(v, 5, 60 * 40, 60);
      })(),
      children: [],
      parentKey,
    };
    if (!titleKey.has(rawTitle.toLowerCase())) titleKey.set(rawTitle.toLowerCase(), key);
    for (const c of childrenOf(n)) {
      const child = walk(c, depth + 1, key);
      if (child) node.children.push(child);
    }
    if (node.children.length) {
      node.execRequired = 1; // parents fall through their children
      delete node.effortEstMin;
    }
    return node;
  };
  const objective = walk(root, 0, null);

  // Index for edge checks.
  const nodes = new Map();
  const index = (n) => {
    nodes.set(n.key, n);
    n.children.forEach(index);
  };
  index(objective);
  const isAncestor = (a, b) => {
    let cur = nodes.get(b)?.parentKey;
    while (cur) {
      if (cur === a) return true;
      cur = nodes.get(cur)?.parentKey;
    }
    return false;
  };
  const resolve = (k) => {
    if (k === undefined || k === null) return null;
    const s = String(k);
    return keyOf.get(s) ?? (nodes.has(s) ? s : null) ?? titleKey.get(s.trim().toLowerCase()) ?? null;
  };

  const edges = [];
  const succ = new Map();
  const reaches = (from, target) => {
    const stack = [from];
    const seen = new Set();
    while (stack.length) {
      const x = stack.pop();
      if (x === target) return true;
      if (seen.has(x)) continue;
      seen.add(x);
      stack.push(...(succ.get(x) ?? []));
    }
    return false;
  };
  for (const e of rawEdges) {
    if (!isObj(e)) continue;
    const from = resolve(firstDefined(e.from, e.source, e.before));
    const to = resolve(firstDefined(e.to, e.target, e.after, e.then));
    if (!from || !to || from === to || isAncestor(from, to) || isAncestor(to, from)) continue;
    if (edges.some((x) => x.from === from && x.to === to)) continue;
    if (reaches(to, from)) continue; // would close a cycle
    const type = EDGE_TYPES.includes(e.type) ? e.type : 'full';
    const edge = { from, to, type };
    if (type === 'partial') {
      let t = Number(e.threshold);
      if (t > 1) t /= 100;
      edge.threshold = t > 0 && t <= 1 ? Math.round(t * 100) / 100 : 0.5;
    }
    edges.push(edge);
    if (!succ.has(from)) succ.set(from, []);
    succ.get(from).push(to);
  }

  const strip = (n) => {
    const { parentKey, ...rest } = n;
    void parentKey;
    return { ...rest, children: n.children.map(strip) };
  };
  return { objective: strip(objective), edges, notes, dropped };
}

export function flatten(draft) {
  const out = [];
  const walk = (n) => {
    out.push(n);
    n.children.forEach(walk);
  };
  walk(draft.objective);
  return out;
}

// ---------------------------------------------------------------- prompts

export const SYSTEM_PROMPT = `You plan work as "dominoes": a tree of objective > project > task > action,
plus push edges that set order (when one domino falls, the next unlocks).
Return ONLY a JSON object, no prose:
{
  "objective": { "key": "obj", "title": "...", "impact": 6, "children": [
    { "key": "p1", "title": "...", "impact": 1-6, "children": [
      { "key": "t1", "title": "...", "impact": 1-6, "execRequired": 1, "effortEstMin": 60 }
    ]}
  ]},
  "edges": [ { "from": "t1", "to": "t2", "type": "full" } ],
  "notes": "one or two sentences of assumptions"
}
Rules:
- 2 to 6 projects; 2 to 6 tasks per project; add actions only when a task is genuinely multi-step.
- Titles start with a verb, under 60 characters, concrete and checkable.
- impact: 1 (nice to have) to 6 (objective fails without it). Use the full range.
- execRequired: how many times it must be done (e.g. 5 interviews = 5, a habit for 3 weeks of weekdays = 15). Default 1.
- effortEstMin: minutes per execution for leaf items only.
- edges only between items that truly depend on each other; never between a parent and its own child.
  types: full (after it falls), partial (after a share, give "threshold" 0-1), join_all, join_any, soft (suggested order).
- Prefer parallel work where possible; do not chain everything in one line.
- Keys are short unique strings. Maximum ${MAX_NODES} items in total.`;

export function buildPrompt({ objective, dueAt, context, today = new Date() }) {
  return [
    `Objective: ${objective}`,
    `Today: ${today.toISOString().slice(0, 10)}`,
    dueAt ? `Deadline: ${String(dueAt).slice(0, 10)}` : 'Deadline: none given',
    context ? `Context and constraints:\n${context}` : null,
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Template decomposer used when no AI provider is configured. Lines in the context
 * (bullets or one per line) become tasks; otherwise a plan / do / review skeleton.
 */
export function templateDraft({ objective, context }) {
  const lines = String(context || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*([-*•]|\d+[.)])\s*/, '').trim())
    .filter((l) => l.length > 2)
    .slice(0, 12);
  const doTasks = lines.length
    ? lines.map((title, i) => ({ key: `do${i + 1}`, title, impact: 4, effortEstMin: 60 }))
    : [{ key: 'do1', title: 'Do the core work', impact: 5, effortEstMin: 120 }];
  return {
    objective: {
      key: 'obj',
      title: objective,
      impact: 6,
      children: [
        {
          key: 'plan',
          title: 'Plan',
          impact: 4,
          children: [
            { key: 'plan1', title: 'Define what done looks like', impact: 5, effortEstMin: 30 },
            { key: 'plan2', title: 'List risks and resources', impact: 3, effortEstMin: 30 },
          ],
        },
        { key: 'exec', title: 'Execute', impact: 6, children: doTasks },
        {
          key: 'review',
          title: 'Review',
          impact: 3,
          children: [{ key: 'rev1', title: 'Review results and lessons', impact: 3, effortEstMin: 45 }],
        },
      ],
    },
    edges: [
      { from: 'plan', to: 'exec', type: 'full' },
      { from: 'exec', to: 'review', type: 'full' },
    ],
    notes: 'Template plan (no AI provider configured). Set AI_PROVIDER in server/.env for AI drafts.',
  };
}

/** Produce a normalized draft from the configured provider. */
export async function decompose({ objective, dueAt, context }) {
  const c = aiConfig();
  let raw;
  if (c.provider === 'none') {
    raw = templateDraft({ objective, context });
  } else {
    raw = await completeJson({ system: SYSTEM_PROMPT, prompt: buildPrompt({ objective, dueAt, context }) });
  }
  const draft = normalizeDraft(raw);
  return { provider: c.provider, model: c.provider === 'none' ? 'template' : c.model, draft };
}

/** Share of the original draft's dominoes that survive unchanged in the accepted one. */
export function keptRatio(original, edited) {
  const sig = (n) => `${n.title.toLowerCase()}|${n.impact}|${n.execRequired}`;
  const before = flatten(original).map(sig);
  const after = new Set(flatten(edited).map(sig));
  if (before.length === 0) return 0;
  return Math.round((before.filter((s) => after.has(s)).length / before.length) * 10000) / 10000;
}

/** Create the accepted draft as real dominoes + edges inside the caller's transaction. */
export async function materialize(client, ctx, draft, { dueAt, ownerId, teamId } = {}) {
  const ids = new Map();
  const create = async (node, parentId) => {
    const d = await createDomino(client, ctx, {
      title: node.title,
      description: node.description,
      level: node.level,
      parentId,
      impact: node.impact,
      execRequired: node.execRequired,
      effortEstMin: node.effortEstMin,
      dueAt: parentId ? undefined : dueAt,
      teamId: parentId ? undefined : teamId, // children inherit the root's team
      ownerId: ownerId === undefined ? ctx.actorId : ownerId,
    });
    await client.query("UPDATE dominoes SET source = 'ai' WHERE id = $1", [d.id]);
    ids.set(node.key, d.id);
    for (const c of node.children) await create(c, d.id);
    return d;
  };
  const root = await create(draft.objective, null);
  for (const e of draft.edges) {
    await addEdge(client, ctx, { fromId: ids.get(e.from), toId: ids.get(e.to), type: e.type, threshold: e.threshold });
  }
  return { rootId: root.id, created: ids.size, edges: draft.edges.length };
}

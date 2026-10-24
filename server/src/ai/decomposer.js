// AI decomposer (spec 5.1): objective text -> editable draft domino tree.
// Nothing is saved as dominoes until the user accepts the (possibly edited) draft.
import { AppError } from '../engine/errors.js';
import { completeJson, completeText, aiConfig } from './provider.js';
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
      execSteps: (() => {
        const raw = firstDefined(n.execSteps, n.exec_steps, n.stepNames);
        if (!Array.isArray(raw)) return undefined;
        const steps = raw.map((x) => String(typeof x === 'string' ? x : titleOf(x)).trim().slice(0, 120)).filter(Boolean).slice(0, 50);
        return steps.length ? steps : undefined;
      })(),
      children: [],
      parentKey,
    };
    if (node.execSteps && node.execSteps.length > node.execRequired) node.execRequired = node.execSteps.length;
    if (!node.execSteps) delete node.execSteps;
    if (!node.description) delete node.description;
    if (node.effortEstMin === undefined) delete node.effortEstMin;
    if (!titleKey.has(rawTitle.toLowerCase())) titleKey.set(rawTitle.toLowerCase(), key);
    for (const c of childrenOf(n)) {
      const child = walk(c, depth + 1, key);
      if (child) node.children.push(child);
    }
    if (node.children.length) {
      node.execRequired = 1; // parents fall through their children
      delete node.effortEstMin;
      delete node.execSteps;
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
      { "key": "t1", "title": "...", "impact": 1-6, "execRequired": 1, "effortEstMin": 60, "execSteps": ["optional named steps"] }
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
- execSteps: for a leaf done in distinct stages, name each stage in order (2-8 words each); execRequired then equals the number of steps.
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

// ---------------------------------------------------------------- fast drafting: an outline instead of JSON
// A plain outline is about a third of the tokens of the same plan in JSON, so a local model writes it ~3x faster.

export const OUTLINE_PROMPT = `You plan work as "dominoes": objective > projects > tasks (> actions).
Write the plan as an indented outline and NOTHING else, in this exact format:

# <objective title>
## <project title> | <impact 1-6>
- <task title> | <impact 1-6> | <minutes per execution> | <step 1; step 2; step 3>
ORDER:
<title> -> <title>
NOTES: <one sentence of assumptions>

Rules:
- 2 to 6 projects, 2 to 6 tasks each, in the order the work happens (planning first, testing before release/launch, review last).
- Titles start with a verb, under 60 characters, concrete.
- impact: 6 = the objective fails without it, 1 = nice to have.
- The stages of a task go in its steps field (e.g. "Draft; Review; Send"), NEVER as extra lines under the task.
- Keep it short: about 3-5 projects and 2-4 tasks each.
- ORDER lines: only real dependencies between items (projects or tasks), never a parent and its own child. Allow parallel work.`;

const num = (v) => {
  const m = /(\d+(?:\.\d+)?)/.exec(String(v ?? ''));
  return m ? Number(m[1]) : undefined;
};
const minutesOf = (v) => {
  const s = String(v ?? '').toLowerCase();
  const n = num(s);
  if (n === undefined) return undefined;
  return /h/.test(s) && !/min/.test(s) ? Math.round(n * 60) : Math.round(n);
};

/** Parse the outline format into a raw draft (normalizeDraft repairs the rest). Returns null when it isn't an outline. */
export function parseOutline(text) {
  const lines = String(text).replace(/\r/g, '').split('\n');
  let objective = null;
  const edges = [];
  let notes;
  let mode = 'tree';
  const stack = []; // [{ indent, node }]
  let project = null;
  for (const raw of lines) {
    if (!raw.trim()) continue;
    const line = raw.replace(/\*\*/g, '').replace(/\t/g, '  ');
    const trimmed = line.trim();
    if (/^ORDER\s*:?/i.test(trimmed)) {
      mode = 'order';
      const rest = trimmed.replace(/^ORDER\s*:?/i, '').trim();
      if (rest) edges.push(...rest.split(/[,;]/).map((x) => x.trim()).filter(Boolean).map((x) => x.split(/\s*(?:->|→|=>)\s*/)).filter((x) => x.length === 2).map(([from, to]) => ({ from, to, type: 'full' })));
      continue;
    }
    if (/^NOTES?\s*:/i.test(trimmed)) {
      notes = trimmed.replace(/^NOTES?\s*:/i, '').trim();
      mode = 'notes';
      continue;
    }
    if (mode === 'order') {
      const parts = trimmed.replace(/^[-*•\d.)\s]+/, '').split(/\s*(?:->|→|=>)\s*/);
      if (parts.length >= 2) for (let i = 0; i < parts.length - 1; i++) edges.push({ from: parts[i], to: parts[i + 1], type: 'full' });
      continue;
    }
    if (mode === 'notes') {
      notes = `${notes ?? ''} ${trimmed}`.trim();
      continue;
    }
    const fields = (body) => body.split('|').map((x) => x.trim());
    let m;
    if ((m = /^#\s+(.+)$/.exec(trimmed)) && !trimmed.startsWith('##')) {
      objective = { title: fields(m[1])[0], impact: 6, children: [] };
      continue;
    }
    if ((m = /^##+\s+(.+)$/.exec(trimmed))) {
      if (!objective) objective = { title: 'Objective', impact: 6, children: [] };
      const [title, impact] = fields(m[1]);
      project = { title, impact: num(impact), children: [] };
      objective.children.push(project);
      stack.length = 0;
      continue;
    }
    if ((m = /^(\s*)(?:[-*•]|\d+[.)])\s+(.+)$/.exec(line))) {
      if (!project) {
        if (!objective) objective = { title: 'Objective', impact: 6, children: [] };
        project = { title: 'Work', impact: 4, children: [] };
        objective.children.push(project);
      }
      const indent = m[1].length;
      const [title, impact, minutes, steps] = fields(m[2]);
      const node = {
        title,
        impact: num(impact),
        effortEstMin: minutesOf(minutes),
        ...(steps ? { execSteps: steps.split(/\s*[;,]\s*/).filter(Boolean) } : {}),
        children: [],
      };
      while (stack.length && stack.at(-1).indent >= indent) stack.pop();
      (stack.length ? stack.at(-1).node : project).children.push(node);
      stack.push({ indent, node });
    }
  }
  if (!objective || objective.children.length === 0) return null;
  return { objective, edges, notes };
}

// ---------------------------------------------------------------- phase order guard
// Small models sometimes put testing after the release. Testing-like phases go right before the first release-like one.
const TESTING = /\b(test|testing|qa|quality|uat|verify|verification|pilot|review build|majaribio)\b/i;
const RELEASE = /\b(deploy|deployment|launch|release|go[\s-]?live|publish|rollout|roll out|ship|handover|uzinduzi)\b/i;

export function fixPhaseOrder(draft) {
  const d = structuredClone(draft);
  const kids = d.objective.children;
  const firstRelease = kids.findIndex((k) => RELEASE.test(k.title) && !TESTING.test(k.title));
  if (firstRelease < 0) return { draft: d, moved: [] };
  const late = kids.map((k, i) => ({ k, i })).filter(({ k, i }) => i > firstRelease && TESTING.test(k.title) && !RELEASE.test(k.title));
  if (!late.length) return { draft: d, moved: [] };
  const release = kids[firstRelease];
  const moving = late.map((x) => x.k);
  const rest = kids.filter((k) => !moving.includes(k));
  const at = rest.indexOf(release);
  d.objective.children = [...rest.slice(0, at), ...moving, ...rest.slice(at)];
  // Chains: whatever led into the release now leads into testing, and testing leads into the release.
  const keys = new Set(moving.map((k) => k.key));
  let edges = [...d.edges];
  edges = edges.filter((e) => !(e.from === release.key && keys.has(e.to)));
  const into = edges.filter((e) => e.to === release.key && !keys.has(e.from));
  edges = edges.filter((e) => !(e.to === release.key && !keys.has(e.from)));
  for (const t of moving) {
    for (const e of into) edges.push({ ...e, to: t.key });
    edges.push({ from: t.key, to: release.key, type: 'full' });
  }
  d.edges = edges.filter((e, i) => edges.findIndex((x) => x.from === e.from && x.to === e.to) === i);
  return { draft: normalizeDraft(d), moved: moving.map((k) => k.title) };
}

/**
 * Small models list a task's stages as child actions. Those are steps of the task: fold them in.
 * With no chains at all, suggest the project order (soft chains) so the plan still reads as a sequence.
 */
export function tidyDraft(draft) {
  const d = structuredClone(draft);
  const walk = (n) => {
    if (n.level === 'task' && n.children.length >= 2 && n.children.every((c) => c.children.length === 0)) {
      const keys = new Set(n.children.map((c) => c.key));
      if (!d.edges.some((e) => keys.has(e.from) || keys.has(e.to))) {
        n.execSteps = [...(n.execSteps ?? []), ...n.children.map((c) => c.title)].slice(0, 50);
        n.effortEstMin = n.effortEstMin ?? (Math.round(n.children.reduce((sum, c) => sum + (c.effortEstMin ?? 0), 0) / n.children.length) || undefined);
        n.children = [];
        return;
      }
    }
    n.children.forEach(walk);
  };
  walk(d.objective);
  if (d.edges.length === 0) {
    const ps = d.objective.children;
    for (let i = 0; i + 1 < ps.length; i++) d.edges.push({ from: ps[i].key, to: ps[i + 1].key, type: 'soft' });
  }
  return normalizeDraft(d);
}

/** Produce a normalized draft from the configured provider. */
export async function decompose({ objective, dueAt, context }) {
  const c = aiConfig();
  let raw;
  if (c.provider === 'none') {
    raw = templateDraft({ objective, context });
  } else {
    // Fast path: an outline. If the model doesn't follow it, ask for JSON as before.
    const text = await completeText({ system: OUTLINE_PROMPT, prompt: buildPrompt({ objective, dueAt, context }), maxTokens: 1200 });
    raw = parseOutline(text);
    if (!raw || raw.objective.children.length < 2) {
      raw = await completeJson({ system: SYSTEM_PROMPT, prompt: buildPrompt({ objective, dueAt, context }) });
    }
  }
  const { draft } = fixPhaseOrder(c.provider === 'none' ? normalizeDraft(raw) : tidyDraft(normalizeDraft(raw)));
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
      execSteps: node.execSteps,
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

/** A plan to fill in by hand: the objective, plus one project per line of context. */
export function blankDraft({ objective, context }) {
  const lines = String(context || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*([-*•]|\d+[.)])\s*/, '').trim())
    .filter((l) => l.length > 1)
    .slice(0, 20);
  return normalizeDraft({ objective: { key: 'obj', title: objective, impact: 6, children: lines.map((title, i) => ({ key: `p${i + 1}`, title, impact: 4 })) }, edges: [] });
}

export const REVISE_PROMPT = `${SYSTEM_PROMPT}

You are REVISING an existing plan. Apply the requested change and keep everything else exactly as it is
(same keys, titles, impacts and edges) unless the change needs it. Return the complete revised plan JSON.`;

// Fast revisions: the model returns a few edit operations instead of rewriting the whole plan.
export const OPS_PROMPT = `You edit a work plan (objective > projects > tasks > actions) by returning edit operations.
Reply with ONE JSON object: {"ops":[...],"note":"<one short sentence saying what changed>"}
Operations (refer to items by their exact title):
  {"op":"add","title":"...","under":"<parent title, or OBJECTIVE for a new project>","before":"<sibling title or null>","after":"<sibling title or null>","steps":["optional named steps"],"children":[{"title":"...","steps":[...]}]}
  {"op":"remove","target":"..."}
  {"op":"rename","target":"...","title":"..."}
  {"op":"move","target":"...","under":"<new parent or null>","before":"...","after":"..."}
  {"op":"steps","target":"<a task>","steps":["Step 1","Step 2"]}
  {"op":"set","target":"...","impact":1-6,"minutes":60,"executions":3}
  {"op":"chain","from":"...","to":"..."}   {"op":"unchain","from":"...","to":"..."}
Rules:
- Use "before"/"after" so new items land in the right order (testing goes BEFORE launch or release).
- When the user asks for steps of a task, use "steps" (named stages of that one task), NOT new child tasks.
- Change only what was asked. Titles start with a verb.`;

const outlineOf = (node, depth = 0) =>
  [`${'  '.repeat(depth)}${depth === 0 ? 'OBJECTIVE' : node.level}: ${node.title}${node.execSteps ? ` [steps: ${node.execSteps.join('; ')}]` : ''}`, ...node.children.map((c) => outlineOf(c, depth + 1))].join('\n');

const splitSteps = (v) =>
  (Array.isArray(v) ? v : typeof v === 'string' ? [v] : [])
    .flatMap((x) => String(x).split(/\s*;\s*/))
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(0, 50);

/** Apply edit operations to a draft. Unknown targets are skipped; returns { draft, applied }. */
export function applyOps(draft, ops, { instruction = '' } = {}) {
  const d = structuredClone(draft);
  let applied = 0;
  let n = 0;
  const key = () => `x${Date.now().toString(36)}${(n += 1)}`;
  const all = () => {
    const out = [];
    const walk = (node, parent) => {
      out.push({ node, parent });
      node.children.forEach((c) => walk(c, node));
    };
    walk(d.objective, null);
    return out;
  };
  const find = (ref) => {
    if (!ref) return null;
    const q = String(ref).trim().toLowerCase();
    if (q === 'objective' || q === d.objective.title.toLowerCase()) return { node: d.objective, parent: null };
    const items = all();
    return items.find((x) => x.node.key === ref) ?? items.find((x) => x.node.title.toLowerCase() === q) ?? items.find((x) => q.length >= 3 && (x.node.title.toLowerCase().includes(q) || q.includes(x.node.title.toLowerCase()))) ?? null;
  };
  const build = (spec) => ({
    key: key(),
    title: String(spec.title ?? '').trim().slice(0, 200),
    impact: Number(spec.impact) || 3,
    execRequired: 1,
    ...(Number(spec.minutes) ? { effortEstMin: Number(spec.minutes) } : {}),
    ...(splitSteps(spec.steps).length ? { execSteps: splitSteps(spec.steps) } : {}),
    children: Array.isArray(spec.children) ? spec.children.filter((c) => c?.title).map(build) : [],
  });
  const place = (parent, node, before, after) => {
    const kids = parent.children;
    let at = kids.length;
    const b = before && kids.findIndex((k) => k.title.toLowerCase() === String(before).toLowerCase() || k.title.toLowerCase().includes(String(before).toLowerCase()));
    const a = after && kids.findIndex((k) => k.title.toLowerCase() === String(after).toLowerCase() || k.title.toLowerCase().includes(String(after).toLowerCase()));
    if (b !== null && b !== undefined && b >= 0) at = b;
    else if (a !== null && a !== undefined && a >= 0) at = a + 1;
    kids.splice(at, 0, node);
    // Keep chains flowing through the new item: prev -> new -> next when prev -> next was chained.
    const prev = kids[at - 1];
    const next = kids[at + 1];
    if (prev && next && d.edges.some((e) => e.from === prev.key && e.to === next.key)) {
      d.edges = d.edges.filter((e) => !(e.from === prev.key && e.to === next.key));
      d.edges.push({ from: prev.key, to: node.key, type: 'full' }, { from: node.key, to: next.key, type: 'full' });
    } else if (next && d.edges.some((e) => e.to === next.key)) {
      d.edges.push({ from: node.key, to: next.key, type: 'full' });
    }
  };
  const wantsSteps = /\b(steps?|stages?|hatua)\b/i.test(instruction);
  const wantsPhase = /\b(phase|project|awamu|mradi)\b/i.test(instruction);
  let phaseAdded = false; // only the first new item is the phase; later ones go inside it
  for (const op of Array.isArray(ops) ? ops : []) {
    if (!op || typeof op !== 'object') continue;
    const kind = String(op.op ?? op.type ?? '').toLowerCase();
    if (kind === 'add') {
      let parent = find(op.under ?? op.parent ?? 'objective')?.node ?? d.objective;
      if (!op.title) continue;
      // "add a … phase before launch": a phase sits next to the launch project, not inside it.
      if (wantsPhase && parent.level === 'project' && !phaseAdded) {
        phaseAdded = true;
        const before = /\bbefore\b|\bkabla\b/i.test(instruction);
        op.before = before ? parent.title : null;
        op.after = before ? null : parent.title;
        parent = d.objective;
      }
      // Asked for steps but the model added a child task under a leaf task: make it a step instead.
      if (parent === d.objective && wantsPhase) phaseAdded = true;
      if (wantsSteps && parent !== d.objective && parent.level === 'task' && parent.children.length === 0 && !splitSteps(op.steps).length) {
        parent.execSteps = [...(parent.execSteps ?? []), String(op.title).trim()];
        applied += 1;
        continue;
      }
      place(parent, build(op), op.before, op.after);
      applied += 1;
    } else if (kind === 'remove' || kind === 'delete') {
      const t = find(op.target ?? op.title);
      if (!t?.parent) continue;
      t.parent.children = t.parent.children.filter((c) => c !== t.node);
      applied += 1;
    } else if (kind === 'rename') {
      const t = find(op.target);
      if (!t || !op.title) continue;
      t.node.title = String(op.title).slice(0, 200);
      applied += 1;
    } else if (kind === 'move') {
      const t = find(op.target);
      if (!t?.parent) continue;
      t.parent.children = t.parent.children.filter((c) => c !== t.node);
      const parent = (op.under && find(op.under)?.node) || t.parent;
      place(parent, t.node, op.before, op.after);
      applied += 1;
    } else if (kind === 'steps') {
      const t = find(op.target);
      if (!t || !Array.isArray(op.steps) || !op.steps.length) continue;
      if (t.node.children.length && t.node.children.every((c) => c.children.length === 0) && wantsSteps) {
        // The model listed child tasks as the "steps": fold them into named steps of this task.
        t.node.children = [];
      }
      if (t.node.children.length) continue;
      t.node.execSteps = splitSteps(op.steps);
      applied += 1;
    } else if (kind === 'set') {
      const t = find(op.target);
      if (!t) continue;
      if (Number(op.impact)) t.node.impact = Number(op.impact);
      if (Number(op.minutes)) t.node.effortEstMin = Number(op.minutes);
      if (Number(op.executions)) t.node.execRequired = Number(op.executions);
      applied += 1;
    } else if (kind === 'chain' || kind === 'unchain') {
      const a = find(op.from);
      const b = find(op.to);
      if (!a || !b) continue;
      d.edges = d.edges.filter((e) => !(e.from === a.node.key && e.to === b.node.key));
      if (kind === 'chain') d.edges.push({ from: a.node.key, to: b.node.key, type: 'full' });
      applied += 1;
    }
  }
  return { draft: normalizeDraft(d), applied };
}

const findNode = (node, phrase) => {
  const q = phrase.trim().toLowerCase();
  let best = null;
  const walk = (n, parent) => {
    const t = n.title.toLowerCase();
    if (!best && (t === q || (q.length >= 3 && t.includes(q)))) best = { n, parent };
    n.children.forEach((c) => walk(c, n));
  };
  walk(node, null);
  return best;
};

/**
 * Small edits without a model: "add X under Y", "remove X", "rename X to Y", "steps for X: a, b".
 * Returns the edited draft, or null when the instruction is not one of these.
 */
export function ruleRevise(draft, instruction) {
  const d = structuredClone(draft);
  const t = instruction.trim().replace(/[.!]+$/, '');
  let m;
  if ((m = /^(?:add|ongeza)\s+(?:a\s+|an\s+)?(?:task|project|step|item)?\s*[:"“]?(.+?)["”]?\s+(?:to|under|in|into|kwenye|chini ya)\s+["“]?(.+?)["”]?$/i.exec(t))) {
    const target = findNode(d.objective, m[2]);
    if (!target) return null;
    target.n.children.push({ key: `r${Date.now().toString(36)}`, title: m[1].trim().slice(0, 200), impact: 3, execRequired: 1, children: [] });
    return normalizeDraft(d);
  }
  if ((m = /^(?:add|ongeza)\s+(?:a\s+|an\s+)?(?:project|phase)\s+[:"“]?(.+?)["”]?$/i.exec(t))) {
    d.objective.children.push({ key: `r${Date.now().toString(36)}`, title: m[1].trim().slice(0, 200), impact: 4, children: [] });
    return normalizeDraft(d);
  }
  if ((m = /^(?:remove|delete|drop|ondoa|futa)\s+["“]?(.+?)["”]?$/i.exec(t))) {
    const target = findNode(d.objective, m[1]);
    if (!target?.parent) return null;
    target.parent.children = target.parent.children.filter((c) => c !== target.n);
    return normalizeDraft(d);
  }
  if ((m = /^(?:rename|badilisha jina la)\s+["“]?(.+?)["”]?\s+(?:to|kuwa)\s+["“]?(.+?)["”]?$/i.exec(t))) {
    const target = findNode(d.objective, m[1]);
    if (!target) return null;
    target.n.title = m[2].trim().slice(0, 200);
    return normalizeDraft(d);
  }
  if ((m = /^(?:steps|hatua)\s+(?:for|of|za|ya)\s+["“]?(.+?)["”]?\s*[:\-]\s*(.+)$/i.exec(t))) {
    const target = findNode(d.objective, m[1]);
    if (!target || target.n.children.length) return null;
    target.n.execSteps = m[2].split(/\s*(?:[,;]|\bthen\b|\bkisha\b|→|->)\s*/i).map((x) => x.trim()).filter(Boolean);
    return normalizeDraft(d);
  }
  return null;
}

/** Revise a draft by instruction: simple edits by rule; otherwise the model sends a few edit operations (fast). */
export async function revise({ draft, instruction, dueAt }) {
  const current = normalizeDraft(draft);
  const quick = ruleRevise(current, instruction);
  if (quick) return { draft: fixPhaseOrder(quick).draft, by: 'rules' };
  const c = aiConfig();
  if (c.provider === 'none') {
    throw new AppError(422, 'needs_ai', 'without an AI model I can only: add X under Y, remove X, rename X to Y, steps for X: a, b');
  }
  const raw = await completeJson({
    system: OPS_PROMPT,
    prompt: [`Current plan:\n${outlineOf(current.objective)}`, dueAt ? `Deadline: ${String(dueAt).slice(0, 10)}` : null, `Change requested: ${instruction}`].filter(Boolean).join('\n\n'),
  });
  const ops = raw.ops ?? raw.operations ?? raw.changes;
  if (Array.isArray(ops) && ops.length) {
    const { draft: next, applied } = applyOps(current, ops, { instruction });
    if (applied) {
      const fixed = fixPhaseOrder(next);
      return { draft: fixed.draft, by: 'model', note: typeof raw.note === 'string' ? raw.note.slice(0, 300) : null, moved: fixed.moved };
    }
  }
  // The model didn't give usable operations: fall back to a full rewrite.
  const strip = (n) => ({ key: n.key, title: n.title, impact: n.impact, execRequired: n.execRequired, ...(n.effortEstMin ? { effortEstMin: n.effortEstMin } : {}), ...(n.execSteps ? { execSteps: n.execSteps } : {}), ...(n.children.length ? { children: n.children.map(strip) } : {}) });
  const full = await completeJson({
    system: REVISE_PROMPT,
    prompt: [`Current plan:\n${JSON.stringify({ objective: strip(current.objective), edges: current.edges })}`, `Change requested: ${instruction}`].join('\n\n'),
  });
  return { draft: fixPhaseOrder(normalizeDraft(full)).draft, by: 'model' };
}

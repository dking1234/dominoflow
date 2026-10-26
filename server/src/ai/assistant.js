// The in-app assistant. It answers from a snapshot of the workspace and can *propose* changes
// (add a task, log an execution, start one) that the person confirms in the app — it never writes on its own.
// With an AI provider configured it uses the model; without one (or if the model fails) it uses built-in rules.
import { z } from 'zod';
import { aiStatus, completeJsonChat, completeText } from './provider.js';
import { search as brainSearch } from '../brain/index.js';
import { nextBest } from '../engine/leverage.js';
import { localToday } from '../engine/personal.js';

const OPEN = (d) => d.state !== 'fallen';
const WORKABLE = ['standing', 'tipping', 'stalled'];
const STATE = { locked: 'waiting', standing: 'to do', tipping: 'in progress', stalled: 'stalled', blocked: 'blocked', fallen: 'done' };
const DAY = 864e5;

/** Everything the assistant may talk about, scoped to the person's workspace. */
export async function snapshot(client, { orgId, userId }) {
  const { tz, today } = await localToday(client, userId);
  const me = (await client.query('SELECT u.id, u.name, m.role FROM users u JOIN memberships m ON m.user_id = u.id AND m.org_id = $1 WHERE u.id = $2', [orgId, userId])).rows[0];
  const people = (
    await client.query('SELECT u.id, u.name, m.role FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = $1 ORDER BY u.name', [orgId])
  ).rows;
  const dominoes = (
    await client.query(
      `SELECT d.id, d.title, d.level, d.state, d.due_at, d.progress, d.exec_done, d.exec_required, d.exec_steps, d.parent_id,
              d.seq, d.approval_requested_at, d.owner_id, u.name AS owner_name, d.created_at, d.fell_at,
              (SELECT count(*)::int FROM dominoes c WHERE c.parent_id = d.id AND c.archived_at IS NULL) AS child_count,
              coalesce((SELECT json_agg(json_build_object('id', au.id, 'name', au.name) ORDER BY au.name)
                        FROM assignments a JOIN users au ON au.id = a.user_id WHERE a.domino_id = d.id), '[]') AS assignees
       FROM dominoes d LEFT JOIN users u ON u.id = d.owner_id
       WHERE d.org_id = $1 AND d.archived_at IS NULL
       ORDER BY (d.state = 'fallen'), d.seq LIMIT 400`,
      [orgId],
    )
  ).rows;
  const next = await nextBest(client, { orgId, userId, limit: 5 });
  return { orgId, me, people, dominoes, next, tz, today, byId: new Map(dominoes.map((d) => [d.id, d])) };
}

// ---------------------------------------------------------------- helpers

const norm = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
const STOP = new Set(['the', 'a', 'an', 'to', 'for', 'of', 'on', 'in', 'and', 'my', 'task', 'domino', 'it', 'is', 'with']);
const words = (s) => norm(s).split(' ').filter((w) => w && !STOP.has(w));

/** Dominoes whose titles best match a phrase (best first). */
export function findDominoes(snap, phrase, { limit = 5, filter = () => true } = {}) {
  const q = norm(phrase);
  const qw = words(phrase);
  if (!q) return [];
  return snap.dominoes
    .filter(filter)
    .map((d) => {
      const t = norm(d.title);
      let score = 0;
      if (t === q) score = 3;
      else if (t.includes(q)) score = 2 + q.length / Math.max(t.length, 1);
      else if (qw.length) {
        const tw = new Set(words(d.title));
        const hit = qw.filter((w) => tw.has(w) || [...tw].some((x) => x.startsWith(w) && w.length >= 3)).length;
        score = hit / qw.length;
      }
      return { d, score };
    })
    .filter((x) => x.score >= 0.6)
    .sort((a, b) => b.score - a.score || (OPEN(b.d) ? 1 : 0) - (OPEN(a.d) ? 1 : 0))
    .slice(0, limit)
    .map((x) => x.d);
}

export function findPerson(snap, text) {
  const t = ` ${norm(text)} `;
  return snap.people.find((p) => norm(p.name).split(' ').some((part) => part.length >= 3 && t.includes(` ${part} `))) ?? null;
}

const fmtDate = (t) => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const whoOf = (d) => (d.assignees?.length ? d.assignees.map((a) => a.name).join(', ') : d.owner_name ?? 'nobody');
const line = (d, extra = '') => `- **${d.title}** · ${STATE[d.state] ?? d.state}${d.due_at ? ` · due ${fmtDate(d.due_at)}` : ''}${extra}`;
const isMine = (snap, d) => d.assignees?.some((a) => a.id === snap.me.id) || (!d.assignees?.length && d.owner_id === snap.me.id);
const leaf = (d) => d.child_count === 0;

/** "tomorrow", "friday", "in 3 days", "next week", "2026-11-03", "nov 12" → ISO date at 17:00 local-ish. */
export function parseDue(text, now = new Date()) {
  const s = norm(text);
  const at = (d) => {
    d.setHours(17, 0, 0, 0);
    return d.toISOString();
  };
  const base = new Date(now);
  if (/\btoday\b|\bleo\b/.test(s)) return at(base);
  if (/\btomorrow\b|\bkesho\b/.test(s)) return at(new Date(base.getTime() + DAY));
  const inN = /\bin (\d{1,3}) days?\b/.exec(s);
  if (inN) return at(new Date(base.getTime() + Number(inN[1]) * DAY));
  if (/\bnext week\b/.test(s)) return at(new Date(base.getTime() + 7 * DAY));
  const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const wd = days.findIndex((d) => new RegExp(`\\b${d}\\b`).test(s));
  if (wd >= 0) {
    const diff = (wd - base.getDay() + 7) % 7 || 7;
    return at(new Date(base.getTime() + diff * DAY));
  }
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(text);
  if (iso) return at(new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])));
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const md = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* (\d{1,2})\b/.exec(s) || /\b(\d{1,2}) (jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/.exec(s);
  if (md) {
    const [m, d] = months.includes(md[1]) ? [months.indexOf(md[1]), Number(md[2])] : [months.indexOf(md[2]), Number(md[1])];
    let y = base.getFullYear();
    if (new Date(y, m, d) < new Date(base.getFullYear(), base.getMonth(), base.getDate())) y += 1;
    return at(new Date(y, m, d));
  }
  return null;
}

const stepsLabel = (steps) =>
  steps?.length ? ` with ${steps.length} step${steps.length === 1 ? '' : 's'}: ${steps.slice(0, 4).join(' → ')}${steps.length > 4 ? ' → …' : ''}` : '';

/** "steps: a, b, c" / "with steps a; then b" / "hatua: …" → ['a', 'b', 'c'] (and the text without it). */
export function parseSteps(text) {
  // Only "with steps …", "na hatua …" or "steps: …", so a title like "Stage design" stays a title.
  const m = /\s*[,;]?\s*(?:\b(?:with|na)\s+(?:the\s+)?(?:steps?|executions?|hatua|stages?)\b\s*[:\-]?|\b(?:steps?|executions?|hatua|stages?)\s*:)\s*(.+)$/i.exec(text);
  if (!m) return { steps: null, rest: text };
  const steps = m[1]
    .split(/\s*(?:[,;\n]|\bthen\b|\bkisha\b|→|->|\d+[.)]\s)\s*/i)
    .map((x) => x.replace(/^(?:and|na)\s+/i, '').replace(/[.\s]+$/, '').trim())
    .filter((x) => x.length >= 2)
    .slice(0, 50);
  return { steps: steps.length ? steps : null, rest: text.slice(0, m.index) };
}

/** "a bout finishing the ui … plan for me" → "Finishing the ui …": drop filler around a task title. */
export function cleanTitle(text) {
  return String(text)
    .replace(/^(?:(?:a\s+|the\s+)?(?:new\s+)?(?:task|todo|to-do|domino|item)\s+)?(?:(?:a\s*)?bout|about|regarding|on|for|to|of|kuhusu)\s+/i, '')
    .replace(/\s*(?:,?\s*(?:and\s+)?(?:make\s+a\s+|a\s+)?plan\s+(?:it\s+)?(?:for\s+me|it)|for\s+me|please|pls|tafadhali)[\s.!?]*$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

/** A human label for a proposed action (shown on its Confirm card). */
export function describe(snap, a) {
  if (a.type === 'create') {
    const parent = a.parentId ? snap.byId.get(a.parentId)?.title : null;
    const who = a.assigneeId ? snap.people.find((p) => p.id === a.assigneeId)?.name : null;
    return `Add “${a.title}”${a.priority && a.priority !== 'normal' ? ` (${a.priority} priority)` : ''}${parent ? ` inside ${parent}` : ''}${a.dueAt ? `, due ${fmtDate(a.dueAt)}` : ''}${who ? `, assigned to ${who}` : ''}${stepsLabel(a.execSteps)}`;
  }
  if (a.type === 'note') return `Save this draft to “${snap.byId.get(a.dominoId)?.title}” as a comment`;
  if (a.type === 'steps') return `Set the steps of “${snap.byId.get(a.dominoId)?.title}”${stepsLabel(a.execSteps)}`;
  const d = snap.byId.get(a.dominoId);
  if (a.type === 'log') {
    const step = d.exec_required > 1 ? d.exec_steps?.[d.exec_done] || `execution ${d.exec_done + 1} of ${d.exec_required}` : null;
    return `Log ${step ? `“${step}”` : 'it as done'} on “${d.title}”`;
  }
  if (a.type === 'start') return `Start “${d.title}”`;
  return a.type;
}

// ---------------------------------------------------------------- built-in rules

// A date phrase (with an optional "due/by/on") — removed from a new task's title once parsed.
const DATE_TAIL = /\s*\b(?:due|by|on)?\s*(?:today|tomorrow|kesho|leo|next week|in \d{1,3} days?|(?:next\s+)?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|\d{4}-\d{2}-\d{2}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \d{1,2}|\d{1,2} (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)\b/i;

const HELP = [
  'Here is what I can do:',
  '- **What’s next?** — the best thing to push now',
  '- **What’s overdue?** / **What’s due this week?**',
  '- **My tasks**, **Who is working on what?**, **What is Juma doing?**',
  '- **What’s blocked?** · **Give me a summary**',
  '- **Add task Call the bank tomorrow for Neema** — I’ll prepare it for you to confirm',
  '- **Done Interview 5 farmers** — log the next execution · **Start Design**',
  '- Or type part of a task’s name to find it',
].join('\n');

export function ruleReply(snap, text) {
  const t = text.trim();
  const s = norm(t);
  const out = (reply, refs = [], actions = []) => ({ reply, refs: refs.slice(0, 8), actions });
  const now = Date.now();

  // Proposals first: add / log / start.
  const stepsFor = /^(?:please\s+)?(?:add|set|give|ongeza)\s+(?:the\s+)?(?:steps?|executions?|hatua)\s+(?:to|for|on|kwa)\s+(.+?)\s*[:\-]\s*(.+)$/i.exec(t);
  if (stepsFor) {
    const d = findDominoes(snap, stepsFor[1], { limit: 1, filter: (x) => leaf(x) && OPEN(x) })[0];
    const { steps } = parseSteps(`steps: ${stepsFor[2]}`);
    if (!d) return out(`I couldn’t find an open task like “${stepsFor[1]}”.`);
    if (!steps) return out('Which steps? For example: **add steps to Design: sketch, review, final**.');
    return out(`Here are the steps for **${d.title}**. Confirm to save them.`, [d.id], [{ type: 'steps', dominoId: d.id, execSteps: steps }]);
  }
  const create = /^(?:(?:please|pls|let'?s|lets|can you|could you|i want to|i need to|nataka|naomba)\s+)*(?:add|create|new|make|ongeza|unda)\s+(?:a\s+|an\s+)?(?:new\s+)?(?:task|domino|todo|to-do|item)?\s*[:\-]?\s*(.+)$/i.exec(t);
  if (create) {
    const parsed = parseSteps(create[1]);
    let rest = parsed.rest;
    // "urgent", "high priority", "low priority", "asap", "haraka" → priority, and taken out of the title.
    const PRIO = [
      ['urgent', /\b(?:urgent(?:ly)?|asap|haraka|(?:top|highest|critical)\s+priority|priority\s*(?::\s*)?(?:urgent|critical))\b/i],
      ['high', /\b(?:high[\s-]+priority|priority\s*(?::\s*)?high|important)\b/i],
      ['low', /\b(?:low[\s-]+priority|priority\s*(?::\s*)?low|whenever|no rush)\b/i],
    ];
    let priority = null;
    for (const [p, re] of PRIO) {
      if (re.test(rest)) {
        priority = p;
        rest = rest.replace(re, ' ').replace(/^\s*(?:task|domino)\b/i, ' ');
        break;
      }
    }
    const dueAt = parseDue(rest);
    const person = /\b(?:for|to|assign(?:ed)? to)\s+([A-Za-z][\w'-]+)/i.exec(rest);
    const assignee = person ? findPerson(snap, person[1]) : null;
    const parentM = /\b(?:in|under|inside)\s+(.+?)(?=\s+(?:for|due|by|tomorrow|today|next|on|in \d)\b|$)/i.exec(rest);
    const parent = parentM ? findDominoes(snap, parentM[1], { limit: 1, filter: (d) => OPEN(d) && d.level !== 'action' })[0] : null;
    if (dueAt) rest = rest.replace(DATE_TAIL, ' ');
    if (assignee) rest = rest.replace(person[0], ' ');
    if (parent) rest = rest.replace(parentM[0], ' ');
    rest = rest
      .replace(/\s+/g, ' ')
      .replace(/^(?:for\s+)?(?:i\s+(?:have|need|must|want)\s+to|i\s+should|to)\s+/i, '')
      .replace(/^for\s+/i, '')
      .replace(/[\s,.:;-]+$/, '')
      .trim();
    rest = cleanTitle(rest);
    if (/^(?:a\s+|the\s+)?(?:new\s+)?(?:task|todo|to-do|domino|item)s?$/i.test(rest)) rest = '';
    if (rest) rest = rest[0].toUpperCase() + rest.slice(1);
    if (!rest) return out('What should the task be called? For example: **Add task Call the bank tomorrow**.');
    const action = { type: 'create', title: rest.slice(0, 200), ...(parent ? { parentId: parent.id } : {}), ...(dueAt ? { dueAt } : {}), ...(assignee ? { assigneeId: assignee.id } : {}), ...(parsed.steps ? { execSteps: parsed.steps } : {}), ...(priority ? { priority } : {}) };
    return out(`Here’s the task. Confirm to add it${parent ? '' : ', or tell me where it belongs (“…in Design”)'}.`, parent ? [parent.id] : [], [action]);
  }
  const log = /^(?:i\s+)?(?:did|done|finished|completed|complete|log(?:ged)?|mark)\s+(.+?)(?:\s+(?:as\s+)?done)?$/i.exec(t);
  const start = /^(?:start|begin|anza)\s+(.+)$/i.exec(t);
  if (log || start) {
    const phrase = (log ?? start)[1];
    const found = findDominoes(snap, phrase, { limit: 3, filter: (d) => leaf(d) && OPEN(d) });
    if (!found.length) return out(`I couldn’t find an open task like “${phrase}”. Try a few words from its name.`);
    const d = found[0];
    if (start) {
      if (d.state !== 'standing') return out(`**${d.title}** is already ${STATE[d.state]}.`, [d.id]);
      return out(`Ready to start **${d.title}**?`, [d.id], [{ type: 'start', dominoId: d.id }]);
    }
    if (!WORKABLE.includes(d.state) || d.approval_requested_at) {
      return out(`**${d.title}** is ${d.approval_requested_at ? 'waiting for sign-off' : STATE[d.state]}, so there’s nothing to log right now.`, [d.id]);
    }
    return out(`Log it? ${d.exec_required > 1 ? `That makes ${d.exec_done + 1} of ${d.exec_required}.` : 'That finishes it.'}`, found.map((x) => x.id), [{ type: 'log', dominoId: d.id }]);
  }

  if ((/^(hi|hello|hey|habari|mambo|niaje)\b/.test(s) && s.split(' ').length <= 3) || /\b(help|what can you do|msaada)\b/.test(s) || s === '') {
    return out(`Hi ${snap.me.name.split(' ')[0]}! ${HELP}`);
  }

  if (/\b(next|should i|focus|start with|priorit|important)\b/.test(s)) {
    if (!snap.next.length) return out('Nothing is waiting on you right now. Pick something from the board or ask me to add a task.');
    const lines = snap.next.slice(0, 3).map((n, i) => `${i + 1}. **${n.title}** — ${n.reason}`);
    return out(`Push these next (deadlines first, then oldest first):\n${lines.join('\n')}`, snap.next.map((n) => n.id), [{ type: 'log', dominoId: snap.next[0].id }].filter((a) => WORKABLE.includes(snap.byId.get(a.dominoId)?.state)));
  }

  if (/\b(overdue|late|behind|missed|chelewa)\b/.test(s)) {
    const list = snap.dominoes.filter((d) => leaf(d) && OPEN(d) && d.due_at && Date.parse(d.due_at) < now).sort((a, b) => Date.parse(a.due_at) - Date.parse(b.due_at));
    if (!list.length) return out('Nothing is overdue.');
    return out(`${list.length} overdue:\n${list.slice(0, 8).map((d) => line(d, ` · ${whoOf(d)}`)).join('\n')}`, list.map((d) => d.id));
  }

  if (/\b(my tasks|mine|assigned to me|on my plate|my work|for me|pending|my open|check my|kazi zangu|kazi yangu)\b/.test(s)) {
    const list = snap.dominoes.filter((d) => leaf(d) && OPEN(d) && isMine(snap, d));
    if (!list.length) return out('You have nothing open right now.');
    return out(`You have ${list.length} open:\n${list.slice(0, 10).map((d) => line(d)).join('\n')}`, list.map((d) => d.id));
  }

  const person = /\b(who|team|workload|assigned|busy|doing|working|people|everyone)\b/.test(s) ? findPerson(snap, t) : null;
  if (person) {
    const list = snap.dominoes.filter((d) => leaf(d) && OPEN(d) && (d.assignees?.length ? d.assignees.some((a) => a.id === person.id) : d.owner_id === person.id));
    if (!list.length) return out(`${person.name} has nothing open.`);
    return out(`${person.name} has ${list.length} open:\n${list.slice(0, 10).map((d) => line(d)).join('\n')}`, list.map((d) => d.id));
  }
  if (/\b(who|team|workload|assigned|busy|people|everyone)\b/.test(s)) {
    const rows = snap.people
      .map((p) => ({ p, n: snap.dominoes.filter((d) => leaf(d) && OPEN(d) && (d.assignees?.length ? d.assignees.some((a) => a.id === p.id) : d.owner_id === p.id)).length }))
      .sort((a, b) => b.n - a.n);
    return out(`Open tasks per person:\n${rows.map(({ p, n }) => `- **${p.name}** · ${n} open`).join('\n')}\nAsk “What is ${rows[0]?.p.name.split(' ')[0] ?? 'Juma'} doing?” for the list.`);
  }

  if (/\b(due|deadline|this week|tomorrow|today)\b/.test(s)) {
    const until = now + 7 * DAY;
    const list = snap.dominoes.filter((d) => leaf(d) && OPEN(d) && d.due_at && Date.parse(d.due_at) <= until).sort((a, b) => Date.parse(a.due_at) - Date.parse(b.due_at));
    if (!list.length) return out('Nothing is due in the next 7 days.');
    return out(`Due in the next 7 days:\n${list.slice(0, 10).map((d) => line(d, ` · ${whoOf(d)}`)).join('\n')}`, list.map((d) => d.id));
  }

  if (/\b(block|blocked|stuck|waiting|wait)\b/.test(s)) {
    const list = snap.dominoes.filter((d) => leaf(d) && ['blocked', 'locked', 'stalled'].includes(d.state));
    if (!list.length) return out('Nothing is blocked or waiting.');
    return out(`${list.length} blocked or waiting:\n${list.slice(0, 10).map((d) => line(d)).join('\n')}`, list.map((d) => d.id));
  }

  if (/\b(summary|status|overview|progress|how are we|report|update)\b/.test(s)) {
    const leaves = snap.dominoes.filter(leaf);
    const open = leaves.filter(OPEN);
    const done = leaves.length - open.length;
    const week = leaves.filter((d) => d.fell_at && Date.parse(d.fell_at) > now - 7 * DAY).length;
    const overdue = open.filter((d) => d.due_at && Date.parse(d.due_at) < now).length;
    const blocked = open.filter((d) => d.state === 'blocked').length;
    const review = open.filter((d) => d.approval_requested_at).length;
    const pct = leaves.length ? Math.round((done / leaves.length) * 100) : 0;
    return out(
      [
        `**${pct}% done** · ${done} of ${leaves.length} tasks`,
        `- ${open.length} open, ${week} finished in the last 7 days`,
        `- ${overdue} overdue, ${blocked} blocked, ${review} waiting for sign-off`,
        snap.next[0] ? `- Next for you: **${snap.next[0].title}**` : '',
      ]
        .filter(Boolean)
        .join('\n'),
      snap.next[0] ? [snap.next[0].id] : [],
    );
  }

  const found = findDominoes(snap, t, { limit: 5 });
  if (found.length) {
    return out(`Found ${found.length === 1 ? 'this' : 'these'}:\n${found.map((d) => line(d, ` · ${whoOf(d)} · ${Math.round(d.progress * 100)}%`)).join('\n')}`, found.map((d) => d.id));
  }
  return { ...out(`I’m not sure what you mean. ${HELP}`), fallback: true };
}

// ---------------------------------------------------------------- model

const actionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('create'),
    title: z.string().trim().min(1).max(200),
    parentId: z.string().uuid().nullish(),
    dueAt: z.string().datetime({ offset: true }).nullish(),
    assigneeId: z.string().uuid().nullish(),
    execSteps: z.array(z.string().trim().min(1).max(120)).max(50).nullish(),
    priority: z.enum(['urgent', 'high', 'normal', 'low']).nullish(),
  }),
  z.object({ type: z.literal('steps'), dominoId: z.string().uuid(), execSteps: z.array(z.string().trim().min(1).max(120)).min(1).max(50) }),
  z.object({ type: z.literal('log'), dominoId: z.string().uuid() }),
  z.object({ type: z.literal('start'), dominoId: z.string().uuid() }),
  z.object({ type: z.literal('note'), dominoId: z.string().uuid(), body: z.string().trim().min(1).max(5000), step: z.string().max(200).nullish() }),
]);

/** Keep only actions that refer to things that exist and make sense right now. */
export function cleanActions(snap, actions) {
  const out = [];
  for (const raw of Array.isArray(actions) ? actions.slice(0, 3) : []) {
    const p = actionSchema.safeParse(raw);
    if (!p.success) continue;
    const a = Object.fromEntries(Object.entries(p.data).filter(([, v]) => v != null));
    if (a.type === 'create') {
      if (a.parentId && !snap.byId.has(a.parentId)) delete a.parentId;
      if (a.assigneeId && !snap.people.some((x) => x.id === a.assigneeId)) delete a.assigneeId;
      if (a.execSteps && !a.execSteps.length) delete a.execSteps;
    } else if (a.type === 'note') {
      if (!snap.byId.has(a.dominoId)) continue;
    } else if (a.type === 'steps') {
      const d = snap.byId.get(a.dominoId);
      if (!d || !leaf(d) || !OPEN(d) || d.approval_requested_at) continue;
    } else {
      const d = snap.byId.get(a.dominoId);
      if (!d || !leaf(d)) continue;
      if (a.type === 'log' && (!WORKABLE.includes(d.state) || d.approval_requested_at)) continue;
      if (a.type === 'start' && d.state !== 'standing') continue;
    }
    out.push(a);
  }
  return out;
}

// ---------------------------------------------------------------- routing and guards

const BREAKDOWN = /\b(?:break\s*(?:it|this|that|them)?\s*(?:down|don|dwn|up)\b|breakdown|split\s+(?:it|this|that)?\s*(?:into|in)\s+steps|(?:give|add|make|list)\s+(?:me\s+)?(?:the\s+)?steps\s+(?:for|of|to)\s+(?:it|this|that)\b|steps\s+for\s+(?:it|this|that)\b|gawanya|vunja\s+(?:kwa\s+)?hatua)/i;
const CONFIRM = /^(?:yes|yeah|yep|y|ok|okay|sure|go|go ahead|do it|start|start it|begin|done|doen|doone|dne|did it|finished|complete|completed|ndiyo|ndio|sawa|anza|tayari|nimemaliza|imeisha)[.!\s]*$/i;
const DONE_WORD = /^(?:done|doen|doone|dne|did it|finished|complete|completed|tayari|nimemaliza|imeisha)/i;
const SW = new Set('na ni kwa ya wa za la nini gani lini nani wapi kazi kesho leo jana tafadhali nataka naomba ongeza unda anza sawa ndiyo habari mambo yangu zangu wangu mimi wewe yeye sisi je hii hiyo hizi kuna hakuna bado sana kufanya kumaliza kazi muda siku wiki mradi lengo'.split(' '));

/** "sw" when the message reads as Swahili, else "en". */
export function detectLang(text) {
  const w = norm(text).split(' ').filter(Boolean);
  if (!w.length) return 'en';
  const hits = w.filter((x) => SW.has(x)).length;
  return hits >= 2 || (w.length <= 3 && hits >= 1) ? 'sw' : 'en';
}

/**
 * What kind of message this is. Structured questions get exact answers from the data (fast, never invented);
 * open questions go to the model.
 */
export function intentOf(text) {
  const t = text.trim();
  const s = norm(t);
  if (CAN_DO.test(t)) return 'cando';
  if (DO_IT.test(t)) return 'do';
  if (CONFIRM.test(t)) return 'confirm';
  if (/^(?:please\s+)?(?:add|set|give|ongeza)\s+(?:the\s+)?(?:steps?|executions?|hatua)\s+(?:to|for|on|kwa)\b/i.test(t)) return 'work';
  if (/^(?:(?:please|pls|let'?s|lets|now|ok|okay|can you|could you|i want to|i need to|nataka|naomba)\s+)*(?:add|create|new|make|ongeza|unda)\b/i.test(t)) return 'create';
  if (BREAKDOWN.test(t)) return 'breakdown';
  if (/^(?:i\s+)?(?:did|done|finished|completed|complete|log(?:ged)?|mark)\s+\S/i.test(t) || /^(?:start|begin|anza)\s+\S/i.test(t)) return 'work';
  if (MEMORY_Q.test(s)) return 'memory';
  if (/\b(what (?:is|are|does|did|was) (?:on|in|inside|about|written)|tell me about|details of|describe|contents? of|what does .+ say)\b/.test(s)) return 'memory';
  if (/\b(plan|break|breakdown|steps|how (?:do|should|to|can)|help me|explain|draft|write|ideas?|suggest\w*|advice|ushauri|mpango)\b/.test(s)) return 'other';
  if (/\b(next|should i|focus|start with|priorit|important|overdue|late|behind|missed|chelewa|my tasks|mine|assigned to me|on my plate|my work|pending|my open|check my|kazi zangu|kazi yangu|who|team|workload|busy|doing|working|people|everyone|due|deadline|this week|tomorrow|today|block|blocked|stuck|waiting|summary|status|overview|progress|how are we|report)\b/.test(s)) return 'data';
  if ((/^(hi|hello|hey|habari|mambo|niaje)\b/.test(s) && s.split(' ').length <= 3) || /\b(help|what can you do|msaada)\b/.test(s)) return 'data';
  return 'other';
}

/** "plan a product launch", "make a plan for X", "panga mpango wa X" → "X" (else null). */
export function planObjective(text) {
  const m = /^(?:please\s+|can you\s+|could you\s+|let'?s\s+|lets\s+|naomba\s+)*(?:(?:make|create|draft|build|write|prepare|give me|tengeneza|andaa)\s+(?:me\s+)?(?:a\s+|an\s+)?(?:new\s+)?(?:plan|mpango)\s+(?:for|to|of|on|about|wa|ya|kwa)\s+|plan\s+(?:out\s+)?(?:for\s+)?|help me plan\s+|panga\s+(?:mpango\s+wa\s+)?|mpango\s+wa\s+)(.+)$/i.exec(text.trim());
  if (!m) return null;
  let objective = m[1].replace(/[.?!\s]+$/, '').replace(/^(?:a|an|the)\s+/i, '').trim();
  objective = objective.charAt(0).toUpperCase() + objective.slice(1);
  if (objective.length < 3 || /^(?:me|my|us|our|for me|it|this|that|the week|my week|today|tomorrow|wiki|leo|kesho)\b/i.test(objective)) return null;
  return objective.slice(0, 500);
}

/** While a plan draft is open in the chat, is this message a change to it? */
export function revisesPlan(text) {
  const t = text.trim();
  if (CONFIRM.test(t) || planObjective(t)) return false;
  return /^(?:please\s+)?(?:add|remove|delete|drop|rename|change|make|move|split|merge|replace|include|exclude|shorten|extend|reduce|increase|swap|put|also|instead|without|ongeza|ondoa|futa|badilisha|weka|gawanya)\b/i.test(t) || /\b(?:plan|mpango|draft)\b/i.test(t);
}

/** Short summary of a draft plan for the chat. */
export function planSummary(draft) {
  const projects = draft.objective.children.length;
  let count = 0;
  const walk = (n) => {
    count += 1;
    n.children.forEach(walk);
  };
  walk(draft.objective);
  return { count, projects, chains: draft.edges.length };
}

/** "yes" / "done" / "start" after a reply: act on what that reply was about. */
export function followUp(snap, history, text) {
  const last = [...history].reverse().find((m) => m.role === 'assistant');
  const out = (reply, refs = [], actions = []) => ({ reply, refs, actions });
  const plan = (last?.meta?.actions ?? []).find((a) => a.type === 'plan' && a.status === 'proposed');
  if (plan) return out(`Tap **Create ${plan.count} dominoes** on the plan above, open it in the planner to edit by hand, or tell me what to change (for example *add a testing phase*).`);
  const pending = (last?.meta?.actions ?? []).filter((a) => a.status === 'proposed');
  const again = cleanActions(snap, pending.map(({ label, status, ...a }) => a));
  if (again.length) return out(`Tap **Confirm** to ${describe(snap, again[0]).replace(/^./, (c) => c.toLowerCase())}.`, again.map((a) => a.dominoId).filter(Boolean), again.slice(0, 1));
  const done = DONE_WORD.test(text.trim());
  const ref = (last?.meta?.refs ?? []).map((id) => snap.byId.get(id)).find((d) => d && leaf(d) && OPEN(d));
  if (ref) {
    if (ref.approval_requested_at) return out(`**${ref.title}** is waiting for sign-off, so there’s nothing to log.`, [ref.id]);
    if (!done && ref.state === 'standing') return out(`Start **${ref.title}**? Tap **Confirm**.`, [ref.id], [{ type: 'start', dominoId: ref.id }]);
    if (!done && ref.state !== 'standing') {
      return out(`What should I do with **${ref.title}**? Say **done** to log it, or **break it down** to give it steps.`, [ref.id]);
    }
    if (WORKABLE.includes(ref.state)) {
      const more = ref.exec_required > 1 ? ` That makes ${ref.exec_done + 1} of ${ref.exec_required}.` : ' That finishes it.';
      return out(`Log **${ref.title}**?${more} Tap **Confirm**.`, [ref.id], [{ type: 'log', dominoId: ref.id }]);
    }
    return out(`**${ref.title}** is ${STATE[ref.state]}, so there’s nothing to do on it right now.`, [ref.id]);
  }
  return out('Which task? For example **done Call the bank** or **start Design**.');
}

/** The task a message is about: named in it, else the one the last reply was about (or just created). */
export function taskInFocus(snap, history, text) {
  const words = text.replace(BREAKDOWN, ' ').replace(/\b(?:into|steps?|please|yes|ndio|sawa|ok|it|this|that|the|task|for|of|kwa|hatua)\b/gi, ' ').trim();
  if (words.length >= 3) {
    const named = findDominoes(snap, words, { limit: 1, filter: (d) => leaf(d) && OPEN(d) })[0];
    if (named) return named;
  }
  for (const m of [...history].reverse().filter((x) => x.role === 'assistant').slice(0, 3)) {
    const ids = [...(m.meta?.actions ?? []).flatMap((a) => [a.resultId, a.dominoId]), ...(m.meta?.refs ?? [])].filter(Boolean);
    const d = ids.map((id) => snap.byId.get(id)).find((x) => x && leaf(x) && OPEN(x));
    if (d) return d;
  }
  return null;
}

/** "break it down": propose named steps for the task in focus (listed by the person, or suggested by the model). */
export async function breakdown(snap, history, text, { useModel = true } = {}) {
  const out = (reply, refs = [], actions = []) => ({ reply, refs, actions });
  const d = taskInFocus(snap, history, text);
  if (!d) return out('Which task should I break down? For example **break down Call the bank**.');
  if (d.approval_requested_at) return out(`**${d.title}** is waiting for sign-off, so its steps can’t change now.`, [d.id]);
  const listed = parseSteps(/[:]/.test(text) ? `steps: ${text.split(':').slice(1).join(':')}` : '').steps;
  let steps = listed;
  let by = 'you';
  if (!steps && useModel) {
    steps = await suggestSteps(d.title, { details: d.description ?? '', request: text.length > 20 ? text : '' });
    if (steps) by = 'model';
  }
  if (!steps?.length) return out(`Which steps should **${d.title}** have? For example: **steps for it: draft, review, send**.`, [d.id]);
  const started = d.exec_done > 0 ? ` ${d.exec_done} already logged ${d.exec_done === 1 ? 'counts' : 'count'} toward them.` : '';
  return out(`${by === 'model' ? 'Here are suggested steps' : 'Here are the steps'} for **${d.title}**.${started} Confirm to save them, or tell me different ones.`, [d.id], [{ type: 'steps', dominoId: d.id, execSteps: steps }]);
}

/** Steps for a task, suggested by the model (null without one). `request` adds context like "we have hosting and server side". */
export async function suggestSteps(title, { details = '', request = '' } = {}) {
  const st = aiStatus();
  if (!(st.mode === 'llm' && st.ready)) return null;
  try {
    const raw = await completeJsonChat({
      system: 'You break one work task into its stages. Reply with ONE JSON object: {"steps":["<2-6 words, starts with a verb>", …]} with 3 to 6 steps in the order they are done. Use any context the user gives. Same language as the task title.',
      messages: [{ role: 'user', content: `Task: ${title}${details ? `\nDetails: ${String(details).slice(0, 500)}` : ''}${request ? `\nContext from the user: ${request}` : ''}` }],
      maxTokens: 300,
    });
    const steps = (Array.isArray(raw.steps) ? raw.steps : []).map((x) => String(x).trim().slice(0, 120)).filter(Boolean).slice(0, 8);
    return steps.length ? steps : null;
  } catch {
    return null;
  }
}

/** A title the person put in quotes: "Notify management on unpaid bills by tomorrow" → { title, dueAt }. */
export function quotedTitle(message) {
  const m = /["“”'‘’]([^"“”]{3,200})["“”'‘’]/.exec(message);
  if (!m) return null;
  return splitDate(m[1]);
}

/** Take a date phrase off the end of a title: "Call the bank by tomorrow" → { title: "Call the bank", dueAt }. */
export function splitDate(text) {
  const raw = String(text).trim();
  const dueAt = parseDue(raw);
  const cap = (t) => (t ? t.charAt(0).toUpperCase() + t.slice(1) : t);
  if (!dueAt) return { title: cap(cleanTitle(raw)), dueAt: null };
  const title = cleanTitle(raw.replace(DATE_TAIL, ' ').replace(/\s+/g, ' ').replace(/\s+(?:by|on|due)$/i, '').trim());
  return { title: cap(title || raw), dueAt };
}

const FILLER = new Set('from by at as into about via per up out off this that these those our your their its be are was'.split(' '));
const DONE_ANY = /\b(?:done|doen|complete[d]?|finished|finish(?:ed)?|mark(?:ed)?\s+(?:it\s+)?(?:as\s+)?done|tick(?:ed)?(?:\s+off)?|clear(?:ed)?|check(?:ed)?\s+off|nimemaliza|nimekamilisha|imeisha|tayari)\b/i;
const ORDINAL = { one: 0, first: 0, '1': 0, '1st': 0, two: 1, second: 1, '2': 1, '2nd': 1, three: 2, third: 2, '3': 2, '3rd': 2, four: 3, fourth: 3, '4': 3, five: 4, fifth: 4, '5': 4, six: 5, sixth: 5, '6': 5 };

/**
 * "collect unpaid bill details done", "clear step one", "on <task> I have completed <step>, mark done":
 * find the task and step the person means and propose logging it. Null when the message isn't that.
 */
export function stepDone(snap, history, text) {
  if (!DONE_ANY.test(text) || /^(?:(?:please|let'?s|lets|now)\s+)*(?:add|create|new|make|ongeza|unda)\b/i.test(text.trim())) return null;
  const out = (reply, refs = [], actions = []) => ({ reply, refs, actions });
  const s = ` ${norm(text)} `;
  // Share of a phrase's words that appear in the message.
  const frac = (phrase, hay = s) => {
    const toks = norm(phrase).split(' ').filter(Boolean);
    // Fillers don't count, except a trailing label like "Farmer A" or "Phase 2".
    const all = toks.filter((x, i) => x && ((!STOP.has(x) && !FILLER.has(x)) || (i === toks.length - 1 && x.length <= 2)));
    const w = all.length ? all : toks;
    // Whole words; longer words may match without their last letter ("complet" ~ "completed").
    const hit = (x) => hay.includes(` ${x} `) || (x.length >= 4 && new RegExp(` ${x.slice(0, -1)}`).test(hay));
    return w.length ? w.filter(hit).length / w.length : 0;
  };
  const open = snap.dominoes.filter((d) => leaf(d) && OPEN(d) && WORKABLE.includes(d.state) && !d.approval_requested_at);
  const focus = taskInFocus(snap, history, '');
  const pickStep = (d, min, hay = s) => {
    let top = null;
    (d.exec_steps ?? []).forEach((step, i) => {
      const f = frac(step, hay);
      if (f < min) return;
      const score = f * 10 + (i >= d.exec_done ? 2 : 0) + (i === d.exec_done ? 1 : 0);
      if (!top || score > top.score) top = { d, i, step, score };
    });
    return top;
  };
  let best = null;
  // 1. The person named the task: look only at its steps (a looser match is enough there).
  const named = open
    .map((d) => ({ d, f: frac(d.title) }))
    .filter((x) => x.f >= 0.75)
    .sort((x, y) => y.f - x.f || Number(y.d === focus) - Number(x.d === focus) || y.d.title.length - x.d.title.length)[0]?.d;
  // The task's own words in the message ("on Notifying … unpaid bills") must not count toward a step.
  const withoutTitle = named ? ` ${norm(text).split(' ').filter((w) => !norm(named.title).split(' ').includes(w)).join(' ')} ` : s;
  if (named) best = pickStep(named, 0.3, withoutTitle) ?? { d: named, i: named.exec_done, step: named.exec_steps?.[named.exec_done] ?? null };
  // 2. A step named on its own: the closest match, preferring the task in focus and steps not yet logged.
  if (!best) {
    for (const d of [focus, ...open.filter((x) => x !== focus)].filter(Boolean)) {
      const top = pickStep(d, d === focus ? 0.5 : 0.6);
      if (top && d === focus) top.score += 1;
      if (top && (!best || top.score > best.score)) best = top;
    }
  }
  // 3. "step one / next step" on the task in focus.
  if (!best) {
    if (!focus || !/\bstep\b|\bhatua\b/i.test(text) || !WORKABLE.includes(focus.state)) return null;
    const ord = /\b(?:step|hatua)\s+(?:ya\s+)?(\w+)\b|\b(\w+)\s+step\b/i.exec(text);
    const key = (ord?.[1] ?? ord?.[2] ?? '').toLowerCase();
    const i = key === 'next' || !key ? focus.exec_done : ORDINAL[key] ?? focus.exec_done;
    best = { d: focus, i, step: focus.exec_steps?.[i] ?? null };
  }
  const { d, i, step } = best;
  if (i < d.exec_done) return out(`**${step ?? `Step ${i + 1}`}** on **${d.title}** is already logged (${d.exec_done} of ${d.exec_required} done).`, [d.id]);
  const next = d.exec_steps?.[d.exec_done] ?? `step ${d.exec_done + 1}`;
  const finishes = d.exec_done + 1 >= d.exec_required;
  const order = i > d.exec_done ? ` (Steps are logged in order: **${step ?? `step ${i + 1}`}** comes after this one.)` : '';
  const after = d.exec_steps?.[d.exec_done + 1];
  const hint = !finishes && after && aiCanDo(after) ? ` Next is **${after}**: I can do that one for you, just say **do it**.` : '';
  return out(
    `Log **${i > d.exec_done ? next : step ?? next}** on **${d.title}**?${order} ${finishes ? 'That finishes the task.' : `That makes ${d.exec_done + 1} of ${d.exec_required}.`} Tap **Confirm**.${hint}`,
    [d.id],
    [{ type: 'log', dominoId: d.id }],
  );
}

// ---------------------------------------------------------------- steps the assistant can do itself
// Writing and thinking work (drafts, summaries, lists, outlines, plans) can be done here; calls, meetings,
// payments, installs and sending things can't. The person reviews the result and logs the step.
const AI_DOABLE = /\b(draft|write|prepare|compose|summari[sz]e|summary|compile|outline|brainstorm|list|research|plan|agenda|template|checklist|notice|letter|email|message|memo|report|proposal|description|copy|caption|post|faq|script|questions|minutes|translate|tafsiri|andika|andaa|rasimu|muhtasari|orodha)\b/i;
const NOT_AI = /\b(call|phone|meet|meeting with|visit|travel|pay|buy|purchase|install|deploy|ship|deliver|sign|print|attend|interview|drive|build|test on|upload|submit|send|piga simu|lipa|nunua|safiri|tembelea)\b/i;
export const aiCanDo = (text) => AI_DOABLE.test(text) && !(NOT_AI.test(text) && !/\b(draft|write|prepare|compose|rasimu|andika)\b/i.test(text));

const CAN_DO = /\b(?:what can you do for me|which (?:steps?|tasks?|executions?) can you (?:do|execute|handle)|can you (?:do|execute|handle) (?:any|some|anything)|(?:check|look) for (?:an?\s+)?executions?|executions? (?:that )?(?:you|chat|the chat) can|steps? (?:that )?you can do|unaweza kufanya nini)\b/i;
const DO_IT = /^(?:(?:please|ok|okay|yes|sawa|ndio)[,\s]+)?(?:do it|do (?:it|this|that|the next step|step \w+|the (?:\w+ )?step) (?:for me)?|(?:can you |please )?(?:do|execute|draft|write) (?:the |this |that )?(?:next )?step\b.*|do .{3,80} for me|(?:draft|write|prepare|compose|summari[sz]e|compile|outline) .{3,120} (?:for me|now)|execute (?:it|this|step \w+)|fanya (?:hiyo|hii|hatua)\b.*)$/i;

/** My open tasks whose next step (or the task itself) the assistant can do. */
export function doableWork(snap) {
  return snap.dominoes
    .filter((d) => leaf(d) && OPEN(d) && WORKABLE.includes(d.state) && !d.approval_requested_at && isMine(snap, d))
    .map((d) => {
      const step = d.exec_steps?.[d.exec_done] ?? null;
      const what = step ?? d.title;
      return aiCanDo(what) || (!step && aiCanDo(d.title)) ? { d, step, what } : null;
    })
    .filter(Boolean)
    .slice(0, 8);
}

export function canDoReply(snap) {
  const list = doableWork(snap);
  if (!list.length) return { reply: 'None of your open steps is something I can do here. I can do writing and thinking work: drafts, summaries, lists, outlines, agendas, reports. Calls, meetings, payments and sending things are yours.', refs: [], actions: [] };
  const lines = list.map(({ d, step }) => `- **${step ?? d.title}**${step ? ` (step ${d.exec_done + 1} of **${d.title}**)` : ''}`);
  return {
    reply: `I can do these for you (you review the result, then log the step):\n${lines.join('\n')}\n\nSay **do it** for the first one, or **do <step> for me**.`,
    refs: list.map((x) => x.d.id),
    actions: [],
  };
}

/** Do a step: write the draft / summary / list with the model, using the task and what's known about it. */
export async function doStep(snap, history, text) {
  const out = (reply, refs = [], actions = []) => ({ reply, refs, actions });
  const st = aiStatus();
  // Which task: named in the message, the one in focus, else my first doable one.
  const asked = text.replace(/^(?:please|ok|okay|yes|sawa|ndio)[,\s]+/i, '').replace(/\b(?:do|execute|fanya|for me|now|it|this|that|the|next|step)\b/gi, ' ').replace(/\s+/g, ' ').trim();
  let d = asked.length >= 3 ? findDominoes(snap, asked, { limit: 1, filter: (x) => leaf(x) && OPEN(x) })[0] : null;
  let stepIdx = null;
  if (!d && asked.length >= 3) {
    // A step named on its own.
    for (const x of snap.dominoes.filter((y) => leaf(y) && OPEN(y))) {
      const i = (x.exec_steps ?? []).findIndex((step) => norm(step).includes(norm(asked)) || norm(asked).includes(norm(step)));
      if (i >= 0) {
        d = x;
        stepIdx = i;
        break;
      }
    }
  }
  d = d ?? taskInFocus(snap, history, '') ?? doableWork(snap)[0]?.d ?? null;
  if (!d) return out('Which step should I do? Ask **what can you do for me?** to see the ones I can.');
  const ord = /\bstep\s+(\w+)/i.exec(text);
  if (stepIdx === null) stepIdx = ord && ORDINAL[ord[1].toLowerCase()] !== undefined ? ORDINAL[ord[1].toLowerCase()] : d.exec_done;
  const step = d.exec_steps?.[stepIdx] ?? null;
  const what = step ?? d.title;
  if (!aiCanDo(what) && !/\bdraft|write|andika\b/i.test(text)) {
    return out(`**${what}** needs you (I can’t ${NOT_AI.exec(what)?.[0]?.toLowerCase() ?? 'do that'} from here). I can help prepare for it, for example **draft notes for ${what}**.`, [d.id]);
  }
  if (!(st.mode === 'llm' && st.ready)) return out('Doing a step needs the AI model, which isn’t available right now.', [d.id]);
  let context = '';
  try {
    const mem = await brainSearch(snap.orgId, `${d.title} ${what}`, { k: 6, perDomino: 6 });
    context = mem.hits
      .filter((h) => h.dominoId === d.id || h.type !== 'domino')
      .slice(0, 5)
      .map((h) => `- ${String(h.text).replace(/\s+/g, ' ').slice(0, 400)}`)
      .join('\n');
  } catch {
    context = '';
  }
  const parent = d.parent_id ? snap.byId.get(d.parent_id)?.title : null;
  let body;
  try {
    body = await completeText({
      system: [
        'You do one piece of work for a team member: write the actual result, ready to use (not advice about how to do it).',
        'Use plain text with short paragraphs, "- " bullets and **bold**; no headings bigger than bold. Put [placeholders] for facts you do not know; never invent numbers, names or dates.',
        `Write in ${detectLang(text) === 'sw' ? 'Swahili' : 'English'}. Keep it under 300 words unless the work needs more.`,
      ].join('\n'),
      prompt: [
        `Task: ${d.title}${parent ? ` (part of: ${parent})` : ''}`,
        step ? `Step to do now: ${step} (step ${stepIdx + 1} of ${d.exec_required})` : null,
        d.exec_steps?.length ? `All steps: ${d.exec_steps.join(' → ')}` : null,
        d.description ? `Details: ${String(d.description).slice(0, 800)}` : null,
        context ? `What the team has written about it:\n${context}` : null,
        `Request: ${text}`,
      ]
        .filter(Boolean)
        .join('\n'),
      maxTokens: 900,
    });
  } catch (err) {
    return out(`I couldn’t do it right now (${err.message}).`, [d.id]);
  }
  body = String(body).trim().slice(0, 4600); // comments hold up to 5000 characters
  if (!body) return out('The model returned nothing; try again.', [d.id]);
  const isNext = stepIdx === d.exec_done;
  const actions = [{ type: 'note', dominoId: d.id, body: `Draft for ${step ? `step “${step}”` : `“${d.title}”`} (made with the assistant):\n\n${body}`, step }];
  if (isNext && WORKABLE.includes(d.state)) actions.push({ type: 'log', dominoId: d.id });
  return out(`Here’s **${what}**${step ? ` for **${d.title}**` : ''}:\n\n${body}\n\nReview it, then **save it to the task** and${isNext ? ' log the step' : ' log it when that step comes up'}.`, [d.id], actions);
}

// The model saying it did something it can't do (it only proposes; people confirm).
const CLAIM = /\b(?:i(?:'ve|’ve| have)?|i'll|i’ll|we(?:'ve|’ve)?)\s+(?:just\s+|now\s+|already\s+)?(?:marked|created|added|logged|started|assigned|completed|moved|updated|scheduled|set|finished|changed)\b|\bstarting\b[^.!?\n]*\bnow\b|\bnime(?:unda|ongeza|weka|anza|maliza|kamilisha)\w*|\b(?:is|are|has been|have been)\s+(?:now\s+)?(?:complete|completed|done|marked|logged|cleared|started|created|added)\b|^\s*confirmed\b/i;

/** Remove sentences that claim a change was made; say plainly what happens next. */
export function honest(reply, hasActions) {
  if (!CLAIM.test(reply)) return reply;
  const kept = reply
    .split(/(?<=[.!?])\s+|\n/)
    .filter((sentence) => !CLAIM.test(sentence) && !/^(?:great|ok|okay|sure|perfect|awesome|done|alright|got it)[!.]*$/i.test(sentence.trim()))
    .join(' ')
    .trim();
  const tail = hasActions ? 'Tap **Confirm** below to make the change.' : 'Nothing has been changed. Tell me exactly what to add, start or log (for example **done Call the bank**) and I’ll prepare it for you to confirm.';
  if (kept && hasActions && /\bconfirm\b/i.test(kept)) return kept;
  return kept ? `${kept}\n\n${tail}` : tail;
}

const lev = (a, b) => {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
};
/** Did the person name this person / task in their own words (allowing one typo)? */
const named = (message, title) => {
  const m = norm(message).split(' ').filter((w) => w.length >= 3);
  const t = norm(title).split(' ').filter((w) => w.length >= 3 && !STOP.has(w));
  return t.some((w) => m.some((x) => x === w || (w.length >= 4 && lev(x, w) <= 1) || (x.length >= 3 && w.startsWith(x))));
};

/** "… in Design" / "… under the Launch plan": the words after in/under cover most of the parent's title. */
const placedIn = (message, title) => {
  const t = norm(title).split(' ').filter((w) => w.length >= 3 && !STOP.has(w));
  if (!t.length) return false;
  const parts = norm(message).split(/\b(?:in|under|inside|into|within|kwenye|ndani ya|chini ya)\b/).slice(1);
  return parts.some((after) => {
    const m = after.split(' ').filter(Boolean);
    const hit = t.filter((w) => m.some((x) => x === w || (w.length >= 4 && lev(x, w) <= 1) || (x.length >= 3 && w.startsWith(x)))).length;
    return hit / t.length >= 0.5;
  });
};

/** Model actions are only kept when they match what the person actually asked for. */
export function groundActions(snap, actions, message) {
  return cleanActions(snap, actions).filter((a) => {
    const askedSteps = /\b(steps?|break|executions?|hatua|stages?|phases?|then|kisha)\b|[,;]/i.test(message);
    if (a.type === 'steps') return askedSteps && named(message, snap.byId.get(a.dominoId)?.title ?? '');
    if (a.type !== 'create') return true;
    if (a.execSteps && !askedSteps) delete a.execSteps;
    const dated = splitDate(a.title);
    if (dated.dueAt) {
      a.title = dated.title;
      if (!a.dueAt) a.dueAt = dated.dueAt;
    }
    if (/^(?:create|add|make)?\s*(?:a\s+|the\s+)?(?:new\s+)?(?:task|todo|to-do|domino|item)s?$/i.test(a.title.trim())) return false;
    // A parent only when the person said where it goes ("… in Design"), a date only when they gave one.
    if (a.parentId && !placedIn(message, snap.byId.get(a.parentId)?.title ?? '')) delete a.parentId;
    if (a.dueAt && !parseDue(message) && !/\b(?:due|by|deadline|before|until|mpaka|hadi|ifikapo)\b/i.test(message)) delete a.dueAt;
    if (a.assigneeId && !named(message, snap.people.find((p) => p.id === a.assigneeId)?.name ?? '') && !/\b(me|my|mimi)\b/i.test(message)) delete a.assigneeId;
    return true;
  });
}

// ---------------------------------------------------------------- memory (Domino Brain)

const MEMORY_Q = /\b(why|how come|what did|what was|said|say|says|mention|discuss|decid|decision|note|notes|remember|history|happened|when did|who said|explain|reason|context|background|kwa ?nini|alisema|walisema|ilitokea|kilitokea|sababu|maelezo|kumbuka)/;
const TYPE_LABEL = { domino: 'task details', history: 'history', comment: 'comment', execution: 'work note', file: 'file' };

/** The text of a memory piece without its header line, trimmed for display. History shows its latest lines. */
export function snippet(text, max = 220, type = null) {
  let lines = String(text).split('\n').slice(1);
  if (type === 'history') lines = lines.slice(-3).reverse();
  const body = lines.join(type === 'history' ? ' · ' : ' ').replace(/\s+/g, ' ').trim() || String(text);
  return body.length > max ? `${body.slice(0, max - 1)}…` : body;
}

/** Memory hits as numbered sources the app can show and open. */
export function asSources(hits) {
  return hits.map((h, i) => ({
    n: i + 1,
    type: h.type,
    label: TYPE_LABEL[h.type] ?? h.type,
    dominoId: h.dominoId,
    title: h.title,
    author: h.author ?? null,
    at: h.at ?? null,
    snippet: snippet(h.text, 260, h.type),
  }));
}

/** Without a model: show the best memory pieces as the answer. */
const WRITTEN_FIRST = { comment: 0, execution: 0, file: 1, history: 2, domino: 3 };
export function memoryReply(hits) {
  // People's own words explain "why" best, so they go first; ties keep the search order.
  const top = hits
    .map((h, i) => ({ h, i }))
    .sort((a, b) => (WRITTEN_FIRST[a.h.type] ?? 9) - (WRITTEN_FIRST[b.h.type] ?? 9) || a.i - b.i)
    .slice(0, 5)
    .map((x) => x.h);
  const h = top[0];
  const who = h.author && h.type !== 'domino' && h.type !== 'history' ? ` by ${h.author}` : '';
  const lead = `The closest note is a ${TYPE_LABEL[h.type] ?? h.type}${who} on **${h.title ?? 'the workspace'}**:\n“${snippet(h.text, 260, h.type)}” [1]`;
  const more = top.length > 1 ? `\n\n${top.length - 1} more related ${top.length === 2 ? 'piece is' : 'pieces are'} in the sources below.` : '';
  return { reply: `${lead}${more}`, refs: [...new Set(top.map((h) => h.dominoId).filter(Boolean))], actions: [], cited: top.map((_, i) => i + 1), ordered: top };
}

function memoryBlock(hits) {
  if (!hits?.length) return '';
  const lines = hits.map((h, i) => {
    const when = h.at ? String(h.at instanceof Date ? h.at.toISOString() : h.at).slice(0, 10) : '';
    const text = String(h.text).length > 900 ? `${String(h.text).slice(0, 900)}…` : String(h.text);
    return `[${i + 1}] (${TYPE_LABEL[h.type] ?? h.type}${when ? `, ${when}` : ''}, task now: ${STATE[h.state] ?? 'unknown'})\n${text}`;
  });
  return [
    '',
    'MEMORY: comments, work notes, files and task history that may answer this question. Use them when relevant.',
    'When you use a memory piece, cite it inline like [1] or [2][3], and list the numbers you cited in "sources".',
    'Do not invent citations. If memory and workspace data disagree, the workspace data is current.',
    lines.join('\n\n'),
  ].join('\n');
}

function systemPrompt(snap, memory, lang = 'en') {
  const brief = (d) => ({
    id: d.id,
    title: d.title,
    level: d.level,
    state: STATE[d.state] ?? d.state,
    due: d.due_at ? d.due_at.toISOString?.().slice(0, 10) ?? String(d.due_at).slice(0, 10) : null,
    progress: Math.round(d.progress * 100),
    steps: d.exec_required > 1 ? `${d.exec_done}/${d.exec_required}` : undefined,
    next_step: d.exec_required > 1 && d.exec_done < d.exec_required ? d.exec_steps?.[d.exec_done] ?? undefined : undefined,
    parent: d.parent_id ? snap.byId.get(d.parent_id)?.title : undefined,
    who: whoOf(d),
    signoff: d.approval_requested_at ? true : undefined,
  });
  const data = {
    today: snap.today,
    timezone: snap.tz,
    me: { id: snap.me.id, name: snap.me.name, role: snap.me.role },
    people: snap.people,
    next_for_me: snap.next.map((n) => ({ id: n.id, title: n.title, reason: n.reason })),
    dominoes: snap.dominoes.slice(0, 250).map(brief),
  };
  return [
    'You are the DominoFlow assistant inside a task app where work is a chain of dominoes (objectives > projects > tasks > actions).',
    'Answer the user using ONLY the workspace data below. Be brief, warm and practical. If the data does not say, say so.',
    'Use simple formatting: short paragraphs, "- " bullets, **bold** for task names. No tables, no HTML.',
    'The next task rule: dominoes with a deadline first (soonest first); without a deadline, first in, first out.',
    'You cannot change anything yourself. When the user wants a change, PROPOSE it as an action; the app shows a Confirm button.',
    'Actions (use ids from the data; dates as ISO 8601 with offset):',
    '  {"type":"create","title":"...","parentId":"<id or omit>","dueAt":"<iso or omit>","assigneeId":"<person id or omit>","execSteps":["<named steps, in order, or omit>"]}',
    '  {"type":"steps","dominoId":"<id of an open task>","execSteps":["<step 1>","<step 2>"]}   (name or replace the steps of a task)',
    'Steps (executions) are short action names, 2-8 words each. Include execSteps when the user lists steps or asks to break the task into steps.',
    '  {"type":"log","dominoId":"<id of an open leaf task>"}   (log one execution / mark done)',
    '  {"type":"start","dominoId":"<id of a task that is to do>"}',
    'Reply with ONE JSON object and nothing else:',
    '{"reply":"<text>","refs":["<ids of dominoes you mention>"],"actions":[<0-3 actions>],"sources":[<numbers of memory pieces you cited>]}',
    `Reply in ${lang === 'sw' ? 'Swahili' : 'English'}.`,
    'You never change anything yourself. NEVER say you created, added, started, marked, logged or assigned something: say "Confirm below to …" and put the action in "actions".',
    'Tasks that are done are finished: never offer to start or log them. Only use ids of open tasks in actions.',
    'For "create": use the title the user gave, cleaned up. If they gave no title, ask for one and return no action. Set parentId or assigneeId only when the user named that task or person.',
    '',
    `WORKSPACE DATA:\n${JSON.stringify(data)}`,
    memoryBlock(memory?.hits),
  ].join('\n');
}

/** A new task: the quoted title wins, and "…and break it down" adds suggested steps right away. */
async function finishCreate(result, message) {
  let create = (result.actions ?? []).find((a) => a.type === 'create');
  const quoted = quotedTitle(message);
  if (!create) {
    if (!quoted?.title) return result;
    create = { type: 'create', title: quoted.title };
    result = { ...result, reply: `Here’s the task. Confirm to add it.`, actions: [create] };
  }
  if (quoted?.title) {
    create.title = quoted.title;
    if (quoted.dueAt) create.dueAt = quoted.dueAt;
  }
  if (!create.execSteps?.length && BREAKDOWN.test(message)) {
    const context = message.replace(/["“”][^"“”]*["“”]/g, ' ');
    const steps = parseSteps(message).steps ?? (await suggestSteps(create.title, { request: context }));
    if (steps?.length) {
      create.execSteps = steps;
      return { ...result, reply: `Here’s the task with suggested steps. Confirm to add it, or tell me different steps.` };
    }
  }
  return result;
}

/**
 * Answer one message. `history` is the earlier conversation (oldest first, without this message).
 * Returns { reply, refs, actions (with labels), mode, note? }.
 */
export async function answer(snap, history, message, memory = null) {
  const status = aiStatus();
  const intent = intentOf(message);
  const useMemory = intent === 'memory' || intent === 'other';
  const hits = useMemory ? memory?.hits ?? [] : [];
  let result;
  let mode = 'rules';
  let note;
  const step = !['confirm', 'do', 'cando'].includes(intent) ? stepDone(snap, history, message) : null;
  if (intent === 'cando') {
    result = canDoReply(snap);
  } else if (intent === 'do') {
    result = await doStep(snap, history, message);
    if (result.actions.length) mode = 'llm';
  } else if (step) {
    result = step;
  } else if (intent === 'confirm') {
    result = followUp(snap, history, message);
  } else if (intent === 'breakdown') {
    result = await breakdown(snap, history, message);
    if (status.mode === 'llm' && status.ready && result.actions.length) mode = 'llm';
  } else if (intent === 'data' || intent === 'work') {
    // Exact answers straight from the workspace: fast, and never invented.
    result = ruleReply(snap, message);
  } else if (status.mode === 'llm' && status.ready) {
    try {
      const lang = detectLang(message);
      // Earlier turns in another language (or replies that went wrong) pull small models off course: keep a short, same-language history.
      const recent = history.slice(-8).filter((m) => detectLang(m.content) === lang).map((m) => ({ role: m.role, content: m.content }));
      const ask = `${message}\n\n(Reply in ${lang === 'sw' ? 'Swahili' : 'English'}, as one JSON object.)`;
      const raw = await completeJsonChat({ system: systemPrompt(snap, useMemory ? { hits } : null, lang), messages: [...recent, { role: 'user', content: ask }], maxTokens: 1500 });
      // Models sometimes cite a raw task id like [1f2e…]; those belong in refs, not the text.
      let reply = String(raw.reply ?? '').replace(/\s*\[[0-9a-f]{8}-[0-9a-f-]{27}\]/gi, '').slice(0, 6000) || '…';
      const actions = groundActions(snap, raw.actions, message);
      reply = honest(reply, actions.length > 0);
      const inline = [...reply.matchAll(/\[(\d{1,2})\]/g)].map((m) => Number(m[1]));
      result = {
        reply,
        refs: Array.isArray(raw.refs) ? raw.refs.filter((id) => snap.byId.has(id)).slice(0, 8) : [],
        actions,
        cited: [...new Set(inline)].filter((n) => Number.isInteger(n) && n >= 1 && n <= hits.length).sort((a, b) => a - b),
      };
      // A request to add a task that the model turned into no action: let the built-in parser try.
      if (intent === 'create' && !actions.length) result = ruleReply(snap, message);
      mode = 'llm';
    } catch (err) {
      note = `The AI model didn’t answer (${err.message}); this reply uses the built-in assistant.`;
    }
  }
  if (!result) {
    const rule = ruleReply(snap, message);
    result = hits.length && (intent === 'memory' || rule.fallback) ? memoryReply(hits) : rule;
  }
  if (intent === 'create') result = await finishCreate(result, message);
  const actions = cleanActions(snap, result.actions).map((a) => ({ ...a, label: describe(snap, a), status: 'proposed' }));
  const all = asSources(result.ordered ?? hits);
  const sources = (result.cited ?? []).map((n) => all[n - 1]).filter(Boolean);
  return { reply: result.reply, refs: [...new Set(result.refs)], actions, mode, ...(sources.length ? { sources } : {}), ...(note ? { note } : {}) };
}

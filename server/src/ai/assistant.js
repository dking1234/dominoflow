// The in-app assistant. It answers from a snapshot of the workspace and can *propose* changes
// (add a task, log an execution, start one) that the person confirms in the app — it never writes on its own.
// With an AI provider configured it uses the model; without one (or if the model fails) it uses built-in rules.
import { z } from 'zod';
import { aiStatus, completeJsonChat } from './provider.js';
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
  return { me, people, dominoes, next, tz, today, byId: new Map(dominoes.map((d) => [d.id, d])) };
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

/** A human label for a proposed action (shown on its Confirm card). */
export function describe(snap, a) {
  if (a.type === 'create') {
    const parent = a.parentId ? snap.byId.get(a.parentId)?.title : null;
    const who = a.assigneeId ? snap.people.find((p) => p.id === a.assigneeId)?.name : null;
    return `Add “${a.title}”${parent ? ` inside ${parent}` : ''}${a.dueAt ? `, due ${fmtDate(a.dueAt)}` : ''}${who ? `, assigned to ${who}` : ''}`;
  }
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
  const create = /^(?:please\s+)?(?:add|create|new|make|ongeza)\s+(?:a\s+|an\s+)?(?:new\s+)?(?:task|domino|todo|to-do|item)?\s*[:\-]?\s*(.+)$/i.exec(t);
  if (create) {
    let rest = create[1];
    const dueAt = parseDue(rest);
    const person = /\b(?:for|to|assign(?:ed)? to)\s+([A-Za-z][\w'-]+)/i.exec(rest);
    const assignee = person ? findPerson(snap, person[1]) : null;
    const parentM = /\b(?:in|under|inside)\s+(.+?)(?=\s+(?:for|due|by|tomorrow|today|next|on|in \d)\b|$)/i.exec(rest);
    const parent = parentM ? findDominoes(snap, parentM[1], { limit: 1, filter: (d) => OPEN(d) && d.level !== 'action' })[0] : null;
    if (dueAt) rest = rest.replace(DATE_TAIL, ' ');
    if (assignee) rest = rest.replace(person[0], ' ');
    if (parent) rest = rest.replace(parentM[0], ' ');
    rest = rest.replace(/\s+/g, ' ').replace(/[\s,.:;-]+$/, '').trim();
    if (!rest) return out('What should the task be called? For example: **Add task Call the bank tomorrow**.');
    const action = { type: 'create', title: rest.slice(0, 200), ...(parent ? { parentId: parent.id } : {}), ...(dueAt ? { dueAt } : {}), ...(assignee ? { assigneeId: assignee.id } : {}) };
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

  if (/\b(my tasks|mine|assigned to me|on my plate|my work|for me)\b/.test(s)) {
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
  }),
  z.object({ type: z.literal('log'), dominoId: z.string().uuid() }),
  z.object({ type: z.literal('start'), dominoId: z.string().uuid() }),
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
    return `[${i + 1}] (${TYPE_LABEL[h.type] ?? h.type}${when ? `, ${when}` : ''}, domino id ${h.dominoId})\n${text}`;
  });
  return [
    '',
    'MEMORY: comments, work notes, files and task history that may answer this question. Use them when relevant.',
    'When you use a memory piece, cite it inline like [1] or [2][3], and list the numbers you cited in "sources".',
    'Do not invent citations. If memory and workspace data disagree, the workspace data is current.',
    lines.join('\n\n'),
  ].join('\n');
}

function systemPrompt(snap, memory) {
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
    '  {"type":"create","title":"...","parentId":"<id or omit>","dueAt":"<iso or omit>","assigneeId":"<person id or omit>"}',
    '  {"type":"log","dominoId":"<id of an open leaf task>"}   (log one execution / mark done)',
    '  {"type":"start","dominoId":"<id of a task that is to do>"}',
    'Reply with ONE JSON object and nothing else:',
    '{"reply":"<text>","refs":["<ids of dominoes you mention>"],"actions":[<0-3 actions>],"sources":[<numbers of memory pieces you cited>]}',
    'The user may write in English or Swahili; answer in the language they used.',
    '',
    `WORKSPACE DATA:\n${JSON.stringify(data)}`,
    memoryBlock(memory?.hits),
  ].join('\n');
}

/**
 * Answer one message. `history` is the earlier conversation (oldest first, without this message).
 * Returns { reply, refs, actions (with labels), mode, note? }.
 */
export async function answer(snap, history, message, memory = null) {
  const status = aiStatus();
  const hits = memory?.hits ?? [];
  let result;
  let mode = 'rules';
  let note;
  if (status.mode === 'llm' && status.ready) {
    try {
      const messages = [...history.slice(-12).map((m) => ({ role: m.role, content: m.content })), { role: 'user', content: message }];
      const raw = await completeJsonChat({ system: systemPrompt(snap, memory), messages, maxTokens: 1500 });
      // Models sometimes cite a raw task id like [1f2e…]; those belong in refs, not the text.
      const reply = String(raw.reply ?? '').replace(/\s*\[[0-9a-f]{8}-[0-9a-f-]{27}\]/gi, '').slice(0, 6000) || '…';
      const inline = [...reply.matchAll(/\[(\d{1,2})\]/g)].map((m) => Number(m[1]));
      const listed = Array.isArray(raw.sources) ? raw.sources.map(Number) : [];
      result = {
        reply,
        refs: Array.isArray(raw.refs) ? raw.refs.filter((id) => snap.byId.has(id)).slice(0, 8) : [],
        actions: raw.actions,
        cited: [...new Set([...inline, ...listed])].filter((n) => Number.isInteger(n) && n >= 1 && n <= hits.length).sort((a, b) => a - b),
      };
      mode = 'llm';
    } catch (err) {
      note = `The AI model didn’t answer (${err.message}); this reply uses the built-in assistant.`;
    }
  }
  if (!result) {
    const rule = ruleReply(snap, message);
    result = hits.length && (MEMORY_Q.test(norm(message)) || rule.fallback) ? memoryReply(hits) : rule;
  }
  const actions = cleanActions(snap, result.actions).map((a) => ({ ...a, label: describe(snap, a), status: 'proposed' }));
  const all = asSources(result.ordered ?? hits);
  const sources = (result.cited ?? []).map((n) => all[n - 1]).filter(Boolean);
  return { reply: result.reply, refs: [...new Set(result.refs)], actions, mode, ...(sources.length ? { sources } : {}), ...(note ? { note } : {}) };
}

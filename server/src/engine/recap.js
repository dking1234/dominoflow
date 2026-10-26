// Daily recap (what happened, what's next) and meeting notes → action items.
// Both work without an AI model; when one is configured it writes a friendlier summary or reads messier notes.
import { aiConfig, completeJson, completeText } from '../ai/provider.js';

const leaf = `NOT EXISTS (SELECT 1 FROM dominoes c WHERE c.parent_id = d.id AND c.archived_at IS NULL)`;
const mine = `((d.owner_id = $2 AND NOT EXISTS (SELECT 1 FROM assignments a2 WHERE a2.domino_id = d.id))
              OR EXISTS (SELECT 1 FROM assignments a WHERE a.domino_id = d.id AND a.user_id = $2))`;

/** Facts for the recap: the last `hours` hours of the workspace (or only my tasks), plus what is coming up. */
export async function recapFacts(db, { orgId, userId, scope = 'workspace', hours = 24 }) {
  const only = scope === 'me' ? `AND ${mine}` : '';
  const q = (sql, params = [orgId, userId, hours]) => db.query(sql, params).then((r) => r.rows);
  const ev = (types, limit = 12) =>
    q(
      `SELECT d.id, d.title, u.name AS by, max(e.created_at) AS at, p.title AS plan
       FROM events e JOIN dominoes d ON d.id = e.domino_id LEFT JOIN users u ON u.id = e.actor_id
       LEFT JOIN LATERAL (SELECT r.title FROM domino_closure x JOIN dominoes r ON r.id = x.ancestor
                          WHERE x.descendant = d.id AND r.parent_id IS NULL AND r.id <> d.id LIMIT 1) p ON true
       WHERE e.org_id = $1 AND e.type = ANY($4) AND e.created_at > now() - make_interval(hours => $3::int)
         AND d.archived_at IS NULL AND $2::uuid IS NOT NULL ${only}
       GROUP BY d.id, d.title, u.name, p.title ORDER BY at DESC LIMIT ${limit}`,
      [orgId, userId, hours, types],
    );
  const finished = await ev(['domino.fell']);
  const started = (await ev(['domino.started'])).filter((s) => !finished.some((f) => f.id === s.id));
  const blocked = await q(
    `SELECT d.id, d.title FROM dominoes d
     WHERE d.org_id = $1 AND d.archived_at IS NULL AND d.state IN ('blocked', 'stalled') AND $2::uuid IS NOT NULL AND $3::int > 0 ${only}
     ORDER BY d.due_at NULLS LAST LIMIT 10`,
  );
  const ready = await ev(['domino.unlocked'], 8);
  const comments = (
    await q(
      `SELECT count(*)::int AS n FROM events e JOIN dominoes d ON d.id = e.domino_id
       WHERE e.org_id = $1 AND e.type = 'comment.added' AND e.created_at > now() - make_interval(hours => $3::int) AND $2::uuid IS NOT NULL ${only}`,
    )
  )[0].n;
  const open = `d.org_id = $1 AND d.archived_at IS NULL AND d.state <> 'fallen' AND ${leaf} AND $2::uuid IS NOT NULL AND $3::int > 0 ${only}`;
  const dueSoon = await q(`SELECT d.id, d.title, d.due_at FROM dominoes d WHERE ${open} AND d.due_at >= now() AND d.due_at < now() + interval '48 hours' ORDER BY d.due_at LIMIT 10`);
  const overdue = await q(`SELECT d.id, d.title, d.due_at FROM dominoes d WHERE ${open} AND d.due_at < now() ORDER BY d.due_at LIMIT 10`);
  return { scope, hours, finished, started, blocked, ready, comments, dueSoon, overdue };
}

const names = (xs, n = 3) => {
  const t = xs.slice(0, n).map((x) => `"${x.title}"`);
  return xs.length > n ? `${t.join(', ')} and ${xs.length - n} more` : t.length > 1 ? `${t.slice(0, -1).join(', ')} and ${t.at(-1)}` : (t[0] ?? '');
};

/** A plain summary built from the facts (no AI needed). */
export function ruleRecap(f) {
  const when = f.hours === 24 ? 'the last day' : f.hours < 24 ? `the last ${f.hours} hours` : `the last ${Math.round(f.hours / 24)} days`;
  const lines = [];
  if (!f.finished.length && !f.started.length && !f.comments) lines.push(`A quiet ${f.hours <= 24 ? 'day' : 'stretch'}: nothing was finished or started in ${when}.`);
  if (f.finished.length) lines.push(`${f.finished.length} finished: ${names(f.finished)}.`);
  if (f.started.length) lines.push(`${f.started.length} started: ${names(f.started)}.`);
  if (f.ready.length) lines.push(`${f.ready.length} now ready to start because the work before them fell: ${names(f.ready)}.`);
  if (f.comments) lines.push(`${f.comments} new comment${f.comments === 1 ? '' : 's'}.`);
  if (f.blocked.length) lines.push(`Stuck: ${names(f.blocked)}. These need someone to unblock them.`);
  if (f.overdue.length) lines.push(`Overdue: ${names(f.overdue)}.`);
  if (f.dueSoon.length) lines.push(`Due in the next two days: ${names(f.dueSoon)}.`);
  if (!f.blocked.length && !f.overdue.length && (f.finished.length || f.started.length)) lines.push('Nothing is stuck or late. Good momentum.');
  return lines.join(' ');
}

export const aiOn = () => aiConfig().provider !== 'none';

/** The recap, written by the AI when one is set up; the rule-based text otherwise (or if the AI fails). */
export async function writeRecap(f, { useAi = true } = {}) {
  const plain = ruleRecap(f);
  if (!useAi || !aiOn()) return { text: plain, by: 'rules' };
  const slim = (xs) => xs.map((x) => ({ title: x.title, plan: x.plan ?? undefined, by: x.by ?? undefined, }));
  try {
    const text = await completeText({
      system:
        'You write a short daily recap for a project team. 3 to 6 sentences, plain words, no headings or bullet points, no greeting. ' +
        'Lead with what moved forward, then what is stuck or late and what needs attention next. Use only the facts given; never invent tasks or names.',
      prompt: JSON.stringify({
        period_hours: f.hours,
        scope: f.scope === 'me' ? 'my tasks' : 'the whole workspace',
        finished: slim(f.finished),
        started: slim(f.started),
        now_ready: slim(f.ready),
        stuck: slim(f.blocked),
        overdue: slim(f.overdue),
        due_next_48h: slim(f.dueSoon),
        new_comments: f.comments,
      }),
      maxTokens: 600,
    });
    return text && text.length > 20 ? { text, by: 'ai' } : { text: plain, by: 'rules' };
  } catch {
    return { text: plain, by: 'rules' };
  }
}

// ---------------- meeting notes → action items

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WD = '(monday|mon|tuesday|tues|tue|wednesday|wed|thursday|thurs|thur|thu|friday|fri|saturday|sat|sunday|sun)';
const MO = '(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)';
const iso = (d) => d.toISOString().slice(0, 10);

/** Find a due date in a line ("by Friday", "tomorrow", "next week", "2026-11-03", "Nov 3", "3/11"). */
export function findDue(line, now = new Date()) {
  const s = line.toLowerCase();
  const base = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  const plus = (n) => iso(new Date(base.getTime() + n * 864e5));
  let m;
  if ((m = s.match(/\b(\d{4})-(\d{2})-(\d{2})\b/))) return `${m[1]}-${m[2]}-${m[3]}`;
  if (/\b(today|tonight|eod|end of day)\b/.test(s)) return plus(0);
  if (/\btomorrow\b/.test(s)) return plus(1);
  if (/\bnext week\b/.test(s)) return plus(((8 - base.getUTCDay()) % 7 || 7));
  if (/\b(end of (the )?week|eow|this week)\b/.test(s)) return plus((5 - base.getUTCDay() + 7) % 7);
  if (/\b(end of (the )?month|eom)\b/.test(s)) return iso(new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, 0)));
  if ((m = s.match(/\bin (\d{1,2}) (day|days|week|weeks)\b/))) return plus(Number(m[1]) * (m[2].startsWith('week') ? 7 : 1));
  if ((m = s.match(new RegExp(`\\b(?:by|on|before|due|until|this|next)\\s+${WD}\\b`)) || s.match(new RegExp(`[(\\[]${WD}[)\\]]|${WD}\\s*$`)))) {
    const name = m.slice(1).find(Boolean);
    const want = DAYS.findIndex((d) => d.startsWith(name.slice(0, 3)));
    const diff = (want - base.getUTCDay() + 7) % 7 || 7;
    return plus(diff);
  }
  if ((m = s.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${MO}\\b`))) || (m = s.match(new RegExp(`\\b${MO}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`)))) {
    const [day, mon] = /\d/.test(m[1]) ? [Number(m[1]), m[2].slice(0, 3)] : [Number(m[2]), m[1].slice(0, 3)];
    let d = new Date(Date.UTC(base.getUTCFullYear(), MONTHS.indexOf(mon), day));
    if (d < base) d = new Date(Date.UTC(base.getUTCFullYear() + 1, MONTHS.indexOf(mon), day));
    return iso(d);
  }
  return null;
}

/** Match a person named in a line ("@Asha", "Asha will…", "Asha:", "(Asha)") to a workspace member. */
export function findOwner(line, people) {
  const s = line.toLowerCase();
  let best = null;
  for (const p of people) {
    const full = p.name.toLowerCase();
    const first = full.split(/\s+/)[0];
    if (first.length < 2) continue;
    const re = (w) => new RegExp(`(^|[^a-z])@?${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`, 'i');
    if (s.includes(full) || re(first).test(s)) {
      if (!best || full.length > best.name.length) best = p;
    }
  }
  return best;
}

const ACTION = /\b(action|todo|to do|to-do|ai|follow ?up|next step)s?\b\s*[:\-]/i;
const WILL = /\b(will|to|should|must|needs? to|is going to|agreed to|owns?|takes?)\b/i;

/** Pull action items out of meeting notes without an AI model. */
export function ruleExtract(text, people, now = new Date()) {
  const items = [];
  const DATE_TAIL = new RegExp(
    `\\s*[(\\[]?\\s*(?:(?:by|before|due|on|until)\\s+)?(today|tonight|tomorrow|next week|this week|end of (the )?(week|month)|eod|eow|eom|in \\d{1,2} (days?|weeks?)|\\d{4}-\\d{2}-\\d{2}|(next\\s+)?${WD}|\\d{1,2}(st|nd|rd|th)?\\s+${MO}|${MO}\\s+\\d{1,2}(st|nd|rd|th)?)\\s*[)\\]]?\\.?\\s*$`,
    'i',
  );
  const VERB = /^(send|call|write|draft|book|fix|review|prepare|share|update|check|buy|order|schedule|confirm|finish|test|deploy|email|create|set up|follow|ask|find|plan|organi[sz]e|pay|collect|visit|meet|talk|contact|submit|sign|get|make|add|remove|move|clean|train|hire|print|publish|research|look into)\b/i;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (line.length < 4) continue;
    let body = line.replace(/^([-*•]|\d+[.)])\s+/, '');
    const bullet = body !== line;
    if (/^\[x\]/i.test(body)) continue;
    const box = /^(\[ ?\]|☐)\s*/.test(body);
    body = body.replace(/^(\[ ?\]|☐)\s*/, '');
    const action = ACTION.test(body);
    body = body.replace(ACTION, '').trim();
    const owner = findOwner(line, people);
    const core = body.replace(/^@?[A-Za-z]+\s*[:\-–]\s*/, '').replace(/^@?[A-Za-z]+\s+(will|to|should|is going to|agreed to)\s+/i, '');
    const looks = action || box || (owner && /\bwill\b/i.test(line)) || (bullet && (owner || VERB.test(core)));
    if (!looks) continue;
    let title = body;
    if (owner) {
      const first = owner.name.split(/\s+/)[0];
      const who = `(${owner.name}|${first})`;
      title = title
        .replace(new RegExp(`^@?${who}\\s*[:\\-–]\\s*`, 'i'), '')
        .replace(new RegExp(`^@?${who}\\s+(will|to|should|is going to|agreed to)\\s+`, 'i'), '')
        .replace(new RegExp(`\\s*[(\\[]@?${who}[)\\]]`, 'i'), '')
        .replace(new RegExp(`\\s*[-–]\\s*@?${who}\\s*$`, 'i'), '')
        .replace(new RegExp(`\\s+@${first}\\b`, 'i'), '')
        .trim();
    }
    title = title.replace(DATE_TAIL, '').trim();
    title = title.replace(/[.;,]+$/, '').trim();
    if (title.length < 3) continue;
    title = title[0].toUpperCase() + title.slice(1);
    items.push({ title: title.slice(0, 200), ownerId: owner?.id ?? null, ownerName: owner?.name ?? null, dueAt: findDue(line, now) });
  }
  // Drop exact repeats.
  const seen = new Set();
  return items.filter((i) => !seen.has(i.title.toLowerCase()) && seen.add(i.title.toLowerCase())).slice(0, 40);
}

/** Action items from notes: the AI reads them when one is set up, the rules otherwise. */
export async function extractActions(text, people, { useAi = true, now = new Date() } = {}) {
  if (!useAi || !aiOn()) return { items: ruleExtract(text, people, now), by: 'rules' };
  try {
    const out = await completeJson({
      system:
        'You read meeting notes and list the action items: concrete things someone agreed to do. ' +
        'Reply with JSON only: {"items":[{"title":"short imperative task","owner":"name as written or null","due":"YYYY-MM-DD or null"}]}. ' +
        `Today is ${iso(now)}; turn relative dates into real ones. Skip decisions, discussion and things already done. Use names only if they appear in the notes.`,
      prompt: `People in the workspace: ${people.map((p) => p.name).join(', ') || 'unknown'}\n\nNotes:\n${String(text).slice(0, 12000)}`,
    });
    const items = (Array.isArray(out?.items) ? out.items : [])
      .filter((i) => i && typeof i.title === 'string' && i.title.trim().length > 2)
      .slice(0, 40)
      .map((i) => {
        const owner = i.owner ? findOwner(String(i.owner), people) : null;
        const due = typeof i.due === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(i.due) ? i.due : null;
        return { title: i.title.trim().slice(0, 200), ownerId: owner?.id ?? null, ownerName: owner?.name ?? null, dueAt: due };
      });
    if (items.length) return { items, by: 'ai' };
    return { items: ruleExtract(text, people, now), by: 'rules' };
  } catch {
    return { items: ruleExtract(text, people, now), by: 'rules' };
  }
}

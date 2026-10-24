// What Domino Brain remembers: every piece of writing in a workspace, turned into plain-text documents.
import { storagePath } from '../engine/collab.js';
import { extractText, fileKind } from './extract.js';

const LEVEL = { objective: 'Objective', project: 'Project', task: 'Task', action: 'Action' };
const STATE = { locked: 'waiting', standing: 'to do', tipping: 'in progress', stalled: 'stalled', blocked: 'blocked', fallen: 'done' };
const MAX_FILE_BYTES = Number(process.env.BRAIN_MAX_FILE_MB || 15) * 1024 * 1024;
const unreadable = new Set(); // attachment ids with no text (scanned PDF…): not retried every sync
const day = (t) => (t ? new Date(t).toISOString().slice(0, 10) : '');

const HISTORY = {
  'domino.created': () => 'created',
  'domino.started': () => 'started',
  'domino.blocked': () => 'marked blocked',
  'domino.unblocked': () => 'unblocked',
  'domino.stalled': () => 'went stalled (no progress)',
  'domino.fell': () => 'finished',
  'domino.reopened': (p) => `reopened${p.reason === 'habit_renewed' ? ' (habit renewed)' : ''}`,
  'domino.assigned': () => 'assignees changed',
  'domino.updated': (p) => (p.fields?.length ? `edited (${p.fields.join(', ')})` : 'edited'),
  'approval.requested': () => 'sent for sign-off',
  'approval.approved': () => 'signed off',
  'approval.rejected': (p) => `sign-off rejected${p.reason ? `: "${p.reason}"` : ''}`,
  'plan.replanned': (p) => `plan re-planned (${p.changes ?? 0} changes)`,
  'risk.resolved': (p) => `risk cleared (${p.kind})`,
};

/** Split long text into overlapping chunks, preferring paragraph and sentence breaks. */
export function chunkText(text, size = 1200, overlap = 150) {
  const t = String(text || '').replace(/\r/g, '').trim();
  if (t.length <= size) return t ? [t] : [];
  const out = [];
  let start = 0;
  while (start < t.length) {
    let end = Math.min(start + size, t.length);
    if (end < t.length) {
      const window = t.slice(start + Math.floor(size * 0.5), end);
      const brk = Math.max(window.lastIndexOf('\n\n'), window.lastIndexOf('. '), window.lastIndexOf('\n'));
      if (brk > 0) end = start + Math.floor(size * 0.5) + brk + 1;
    }
    out.push(t.slice(start, end).trim());
    if (end >= t.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return out.filter(Boolean);
}

/**
 * Every document in a workspace: [{ type, id, dominoId, authorId, at, header, body }].
 * The header (which task it belongs to) is repeated on every chunk so each chunk stands on its own.
 */
export async function collectDocs(client, orgId, { knownFiles = new Set() } = {}) {
  const people = new Map((await client.query('SELECT u.id, u.name FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = $1', [orgId])).rows.map((r) => [r.id, r.name]));
  const name = (id) => people.get(id) || 'someone';

  const dominoes = (
    await client.query(
      `SELECT d.id, d.level, d.title, d.description, d.state, d.due_at, d.owner_id, d.parent_id, d.exec_steps, d.exec_required,
              d.created_at, d.fell_at,
              coalesce((SELECT array_agg(a.user_id) FROM assignments a WHERE a.domino_id = d.id), '{}') AS assignees,
              coalesce((SELECT array_agg(x.filename ORDER BY x.created_at) FROM attachments x WHERE x.domino_id = d.id AND x.deleted_at IS NULL), '{}') AS files
       FROM dominoes d WHERE d.org_id = $1 AND d.archived_at IS NULL`,
      [orgId],
    )
  ).rows;
  const byId = new Map(dominoes.map((d) => [d.id, d]));
  const path = (d) => {
    const parts = [];
    for (let p = byId.get(d.parent_id), n = 0; p && n < 8; p = byId.get(p.parent_id), n++) parts.unshift(p.title);
    return parts.join(' › ');
  };
  const label = (d) => `${LEVEL[d.level] ?? 'Task'} "${d.title}"${path(d) ? ` (in ${path(d)})` : ''}`;
  const docs = [];

  for (const d of dominoes) {
    const facts = [
      `State: ${STATE[d.state] ?? d.state}`,
      d.due_at ? `Due: ${day(d.due_at)}` : null,
      d.fell_at ? `Finished: ${day(d.fell_at)}` : null,
      d.owner_id ? `Owner: ${name(d.owner_id)}` : null,
      d.assignees.length ? `Assigned to: ${d.assignees.map(name).join(', ')}` : null,
    ].filter(Boolean);
    const lines = [facts.join(' · ')];
    if (d.exec_required > 1 && d.exec_steps?.length) lines.push(`Steps: ${d.exec_steps.join('; ')}`);
    if (d.files.length) lines.push(`Files: ${d.files.join(', ')}`);
    if (d.description?.trim()) lines.push('', d.description.trim());
    docs.push({ type: 'domino', id: d.id, dominoId: d.id, authorId: d.owner_id, at: d.created_at, header: label(d), body: lines.join('\n') });
  }

  const events = (
    await client.query(
      `SELECT domino_id, actor_id, type, payload, created_at FROM events
       WHERE org_id = $1 AND domino_id IS NOT NULL AND type = ANY($2) ORDER BY domino_id, created_at`,
      [orgId, Object.keys(HISTORY)],
    )
  ).rows;
  const alerts = (await client.query('SELECT domino_id, message, created_at, resolved_at FROM alerts WHERE org_id = $1 ORDER BY created_at', [orgId])).rows;
  const hist = new Map();
  const push = (id, at, line) => {
    if (!byId.has(id)) return;
    if (!hist.has(id)) hist.set(id, []);
    hist.get(id).push([new Date(at).getTime(), line]);
  };
  for (const e of events) push(e.domino_id, e.created_at, `${day(e.created_at)}: ${e.actor_id ? `${name(e.actor_id)} ` : ''}${HISTORY[e.type](e.payload || {})}`);
  for (const a of alerts) push(a.domino_id, a.created_at, `${day(a.created_at)}: risk alert: ${a.message}${a.resolved_at ? ` (cleared ${day(a.resolved_at)})` : ''}`);
  for (const [id, rows] of hist) {
    if (rows.length < 2) continue; // only "created" — nothing worth remembering yet
    rows.sort((a, b) => a[0] - b[0]);
    docs.push({ type: 'history', id, dominoId: id, authorId: null, at: new Date(rows.at(-1)[0]), header: `History of ${label(byId.get(id))}`, body: rows.map((r) => r[1]).join('\n') });
  }

  const comments = (
    await client.query(`SELECT id, domino_id, author_id, body, kind, created_at FROM comments WHERE org_id = $1 AND deleted_at IS NULL`, [orgId])
  ).rows;
  for (const c of comments) {
    const d = byId.get(c.domino_id);
    if (!d || !c.body?.trim()) continue;
    const what = c.kind === 'rejection' ? 'Sign-off rejected' : 'Comment';
    docs.push({ type: 'comment', id: String(c.id), dominoId: d.id, authorId: c.author_id, at: c.created_at, header: `${what} by ${name(c.author_id)} on ${day(c.created_at)}, about ${label(d)}`, body: c.body.trim() });
  }

  const execs = (
    await client.query(
      `SELECT e.id, e.domino_id, e.user_id, e.note, e.minutes_spent, e.created_at FROM executions e JOIN dominoes d ON d.id = e.domino_id
       WHERE d.org_id = $1 AND e.note IS NOT NULL AND btrim(e.note) <> ''`,
      [orgId],
    )
  ).rows;
  for (const x of execs) {
    const d = byId.get(x.domino_id);
    if (!d || (d.exec_steps ?? []).includes(x.note.trim())) continue; // a bare step name adds nothing
    docs.push({ type: 'execution', id: x.id, dominoId: d.id, authorId: x.user_id, at: x.created_at, header: `Work note by ${name(x.user_id)} on ${day(x.created_at)}, on ${label(d)}`, body: x.note.trim() + (x.minutes_spent ? ` (${x.minutes_spent} min)` : '') });
  }

  const files = (
    await client.query(`SELECT id, domino_id, uploader_id, filename, mime, size_bytes, storage_key, created_at FROM attachments WHERE org_id = $1 AND deleted_at IS NULL`, [orgId])
  ).rows;
  for (const f of files) {
    const d = byId.get(f.domino_id);
    const kind = fileKind(f.filename, f.mime ?? '');
    if (!d || !kind || f.size_bytes > MAX_FILE_BYTES || unreadable.has(f.id)) continue;
    // Files never change after upload: once read, keep the stored chunks instead of reading it again.
    if (knownFiles.has(f.id)) {
      docs.push({ type: 'file', id: f.id, keep: true });
      continue;
    }
    let text = null;
    try {
      text = await extractText(storagePath(f.storage_key), kind);
    } catch {
      text = null;
    }
    if (!text) {
      unreadable.add(f.id);
      continue;
    }
    docs.push({ type: 'file', id: f.id, dominoId: d.id, authorId: f.uploader_id, at: f.created_at, header: `File "${f.filename}" uploaded by ${name(f.uploader_id)} to ${label(d)}`, body: text });
  }
  return docs;
}

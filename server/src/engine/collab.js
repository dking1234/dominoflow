// Team collaboration (plan phase 3): comments with @mentions, attachments, sign-off, and a per-domino timeline.
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { AppError, notFound } from './errors.js';
import { addEvent } from './context.js';
import { notify } from './reminders.js';
import { teamRole } from './permissions.js';
import { config } from '../config.js';

const short = (s, n = 140) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

async function dominoIn(client, orgId, id) {
  const { rows } = await client.query(
    'SELECT id, title, owner_id, team_id, org_id, approval_requested_by FROM dominoes WHERE id = $1 AND org_id = $2 AND archived_at IS NULL',
    [id, orgId],
  );
  if (!rows[0]) throw notFound('domino');
  return rows[0];
}

/** Queue a notification (inserted now, pushed to the person after the transaction commits). */
async function queue(client, ctx, n) {
  ctx.notifications.push(await notify(client, { orgId: ctx.orgId, ...n }));
}

/** People who follow a domino: its owner, assignees and everyone who has commented on it. */
async function watchers(client, dominoId) {
  const { rows } = await client.query(
    `SELECT owner_id AS id FROM dominoes WHERE id = $1 AND owner_id IS NOT NULL
     UNION SELECT user_id FROM assignments WHERE domino_id = $1
     UNION SELECT author_id FROM comments WHERE domino_id = $1 AND author_id IS NOT NULL AND deleted_at IS NULL`,
    [dominoId],
  );
  return rows.map((r) => r.id);
}

async function membersAmong(client, orgId, ids) {
  if (!ids.length) return [];
  const { rows } = await client.query('SELECT user_id FROM memberships WHERE org_id = $1 AND user_id = ANY($2)', [orgId, ids]);
  return rows.map((r) => r.user_id);
}

// ---------------------------------------------------------------- comments

export async function addComment(client, ctx, dominoId, { body, mentions = [], attachmentIds = [] }) {
  const text = body.trim();
  if (!text && !attachmentIds.length) throw new AppError(422, 'empty_comment', 'write something or attach a file');
  const d = await dominoIn(client, ctx.orgId, dominoId);
  const mentioned = (await membersAmong(client, ctx.orgId, [...new Set(mentions)])).filter((id) => id !== ctx.actorId);
  const { rows } = await client.query(
    `INSERT INTO comments (org_id, domino_id, author_id, body, mentions) VALUES ($1, $2, $3, $4, $5)
     RETURNING id, created_at`,
    [ctx.orgId, dominoId, ctx.actorId, text, mentioned],
  );
  const comment = rows[0];
  if (attachmentIds.length) {
    const linked = await client.query(
      `UPDATE attachments SET comment_id = $1
       WHERE id = ANY($2) AND domino_id = $3 AND uploader_id = $4 AND comment_id IS NULL AND deleted_at IS NULL`,
      [comment.id, attachmentIds, dominoId, ctx.actorId],
    );
    if (linked.rowCount !== new Set(attachmentIds).size) {
      throw new AppError(422, 'bad_attachment', 'attach files you uploaded to this domino');
    }
  }
  await addEvent(client, ctx, 'comment.added', dominoId, { commentId: comment.id, title: d.title });

  const author = (await client.query('SELECT name FROM users WHERE id = $1', [ctx.actorId])).rows[0]?.name ?? 'Someone';
  const preview = short(text || 'attached a file');
  for (const userId of mentioned) {
    await queue(client, ctx, { userId, dominoId, kind: 'mention', title: `${author} mentioned you on ${d.title}`, body: preview });
  }
  const others = (await membersAmong(client, ctx.orgId, await watchers(client, dominoId))).filter(
    (id) => id !== ctx.actorId && !mentioned.includes(id),
  );
  for (const userId of others) {
    await queue(client, ctx, { userId, dominoId, kind: 'comment', title: `${author} commented on ${d.title}`, body: preview });
  }
  return { id: comment.id, createdAt: comment.created_at, mentions: mentioned };
}

async function ownComment(client, ctx, id, { allowAdmin = false, role } = {}) {
  const c = (
    await client.query('SELECT * FROM comments WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL FOR UPDATE', [id, ctx.orgId])
  ).rows[0];
  if (!c) throw notFound('comment');
  const mine = c.author_id === ctx.actorId;
  if (!mine && !(allowAdmin && role === 'admin')) {
    throw new AppError(403, 'forbidden', allowAdmin ? 'only the author or an admin can delete this' : 'only the author can edit this');
  }
  if (c.kind !== 'comment') throw new AppError(409, 'locked_comment', 'sign-off notes cannot be changed');
  return c;
}

export async function editComment(client, ctx, id, { body, mentions = [] }) {
  const c = await ownComment(client, ctx, id);
  const text = body.trim();
  if (!text) throw new AppError(422, 'empty_comment', 'a comment cannot be empty');
  const keep = (await membersAmong(client, ctx.orgId, [...new Set(mentions)])).filter((m) => m !== ctx.actorId);
  await client.query('UPDATE comments SET body = $2, mentions = $3, edited_at = now() WHERE id = $1', [id, text, keep]);
  // Only people newly mentioned by the edit are notified.
  const fresh = keep.filter((m) => !c.mentions.includes(m));
  if (fresh.length) {
    const d = await dominoIn(client, ctx.orgId, c.domino_id);
    const author = (await client.query('SELECT name FROM users WHERE id = $1', [ctx.actorId])).rows[0]?.name ?? 'Someone';
    for (const userId of fresh) {
      await queue(client, ctx, { userId, dominoId: c.domino_id, kind: 'mention', title: `${author} mentioned you on ${d.title}`, body: short(text) });
    }
  }
  await addEvent(client, ctx, 'comment.edited', c.domino_id, { commentId: c.id });
}

export async function deleteComment(client, ctx, id, role) {
  const c = await ownComment(client, ctx, id, { allowAdmin: true, role });
  await client.query('UPDATE comments SET deleted_at = now() WHERE id = $1', [id]);
  const files = await client.query(
    'UPDATE attachments SET deleted_at = now() WHERE comment_id = $1 AND deleted_at IS NULL RETURNING storage_key',
    [id],
  );
  await addEvent(client, ctx, 'comment.deleted', c.domino_id, { commentId: c.id });
  return files.rows.map((r) => r.storage_key);
}

// ---------------------------------------------------------------- attachments

const SAFE_NAME = /[^\w.\- ()[\]]+/g;
export const cleanFilename = (name) => {
  const base = path.basename(String(name || 'file')).replace(SAFE_NAME, '_').replace(/^\.+/, '').trim();
  return (base || 'file').slice(0, 160);
};
export const storagePath = (key) => {
  const full = path.resolve(config.uploadDir, key);
  if (!full.startsWith(config.uploadDir + path.sep)) throw new AppError(400, 'bad_key', 'invalid file');
  return full;
};

export async function saveAttachment(client, ctx, dominoId, { filename, mime, data }) {
  await dominoIn(client, ctx.orgId, dominoId);
  if (!data?.length) throw new AppError(422, 'empty_file', 'the file is empty');
  const id = crypto.randomUUID();
  const key = `${ctx.orgId}/${id}`;
  const full = storagePath(key);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, data);
  try {
    const { rows } = await client.query(
      `INSERT INTO attachments (id, org_id, domino_id, uploader_id, filename, mime, size_bytes, storage_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, domino_id, comment_id, filename, mime, size_bytes, created_at, uploader_id`,
      [id, ctx.orgId, dominoId, ctx.actorId, cleanFilename(filename), mime, data.length, key],
    );
    await addEvent(client, ctx, 'attachment.added', dominoId, { attachmentId: id, filename: rows[0].filename });
    return rows[0];
  } catch (err) {
    await rm(full, { force: true });
    throw err;
  }
}

export async function getAttachment(client, orgId, id) {
  const { rows } = await client.query(
    'SELECT * FROM attachments WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL',
    [id, orgId],
  );
  if (!rows[0]) throw notFound('file');
  return rows[0];
}

export async function deleteAttachment(client, ctx, id, who) {
  const a = await getAttachment(client, ctx.orgId, id);
  const leadish = ['admin', 'lead'].includes(who.role);
  if (a.uploader_id !== ctx.actorId && !leadish) throw new AppError(403, 'forbidden', 'only the uploader or a lead can remove this file');
  await client.query('UPDATE attachments SET deleted_at = now() WHERE id = $1', [id]);
  await addEvent(client, ctx, 'attachment.removed', a.domino_id, { attachmentId: id, filename: a.filename });
  return a.storage_key;
}

export const removeStored = (keys) => Promise.all(keys.map((k) => rm(storagePath(k), { force: true }).catch(() => {})));

// ---------------------------------------------------------------- sign-off

/** Who may sign off a domino: workspace admins and leads, and leads of the domino's team. */
export async function approvers(client, orgId, dominoId) {
  const d = await dominoIn(client, orgId, dominoId);
  const { rows } = await client.query(
    `SELECT user_id FROM memberships WHERE org_id = $1 AND role IN ('admin', 'lead')
     UNION SELECT user_id FROM team_members WHERE team_id = $2 AND role = 'lead'`,
    [orgId, d.team_id],
  );
  return rows.map((r) => r.user_id);
}

/**
 * Can `who` sign off this domino? Approvers can't approve their own work unless nobody else could.
 * Returns { ok, reason }.
 */
export async function approvalCheck(client, who, dominoId) {
  const d = await dominoIn(client, who.orgId, dominoId);
  const list = await approvers(client, who.orgId, dominoId);
  const tRole = await teamRole(client, who.id, d.team_id);
  const isApprover = list.includes(who.id) || tRole === 'lead';
  if (!isApprover) return { ok: false, reason: 'only an admin, a lead or this team’s lead can sign this off' };
  const others = list.filter((id) => id !== d.approval_requested_by);
  if (d.approval_requested_by === who.id && others.length > 0) {
    return { ok: false, reason: 'someone else has to sign off your own work' };
  }
  return { ok: true };
}

/** After a sign-off request: tell the approvers (except the requester, unless they are the only one). */
export async function notifyApprovalRequested(client, ctx, dominoId) {
  const d = await dominoIn(client, ctx.orgId, dominoId);
  const list = await approvers(client, ctx.orgId, dominoId);
  const targets = list.filter((id) => id !== ctx.actorId);
  const who = (await client.query('SELECT name FROM users WHERE id = $1', [ctx.actorId])).rows[0]?.name ?? 'Someone';
  for (const userId of targets) {
    await queue(client, ctx, { userId, dominoId, kind: 'approval_request', title: `${who} asks you to sign off ${d.title}` });
  }
}

export async function notifyApprovalDecision(client, ctx, dominoId, { requestedBy, approved, reason, title }) {
  if (!requestedBy || requestedBy === ctx.actorId) return;
  const who = (await client.query('SELECT name FROM users WHERE id = $1', [ctx.actorId])).rows[0]?.name ?? 'A lead';
  await queue(client, ctx, {
    userId: requestedBy,
    dominoId,
    kind: approved ? 'approved' : 'rejected',
    title: approved ? `${who} signed off ${title} — it fell` : `${who} sent ${title} back`,
    body: approved ? null : short(reason),
  });
}

// ---------------------------------------------------------------- detail + timeline

const EVENT_TYPES = [
  'domino.created', 'domino.started', 'domino.execution', 'domino.fell', 'domino.unlocked', 'domino.locked',
  'domino.blocked', 'domino.unblocked', 'domino.reopened', 'domino.verified', 'domino.updated', 'domino.assigned',
  'edge.created', 'edge.removed', 'plan.replanned', 'plan.moved_in', 'habit.renewed',
  'approval.requested', 'approval.approved', 'approval.rejected', 'attachment.added', 'attachment.removed',
  'risk.stalled', 'risk.drifting', 'risk.overdue', 'risk.at_risk', 'risk.resolved',
];

export async function dominoDetail(client, who, dominoId) {
  const { rows } = await client.query(
    `SELECT d.*, (SELECT json_object_agg(fv.field_id, fv.value) FROM domino_field_values fv WHERE fv.domino_id = d.id) AS fields, u.name AS owner_name, t.name AS team_name, p.title AS parent_title, rq.name AS approval_requested_by_name,
       CASE WHEN u.avatar_key IS NOT NULL THEN '/api/v1/avatars/' || u.avatar_key END AS owner_avatar,
       (SELECT count(*)::int FROM dominoes c WHERE c.parent_id = d.id AND c.archived_at IS NULL) AS child_count,
       EXISTS (SELECT 1 FROM reward_ledger rl WHERE rl.domino_id = d.id AND rl.status = 'pending') AS pending_review,
       coalesce((SELECT json_agg(json_build_object('id', au.id, 'name', au.name,
                   'avatar', CASE WHEN au.avatar_key IS NOT NULL THEN '/api/v1/avatars/' || au.avatar_key END) ORDER BY au.name)
                 FROM assignments a JOIN users au ON au.id = a.user_id WHERE a.domino_id = d.id), '[]') AS assignees
     FROM dominoes d LEFT JOIN users u ON u.id = d.owner_id LEFT JOIN teams t ON t.id = d.team_id
     LEFT JOIN dominoes p ON p.id = d.parent_id LEFT JOIN users rq ON rq.id = d.approval_requested_by
     WHERE d.id = $1 AND d.org_id = $2 AND d.archived_at IS NULL`,
    [dominoId, who.orgId],
  );
  const d = rows[0];
  if (!d) throw notFound('domino');

  const comments = (
    await client.query(
      `SELECT c.id, c.body, c.kind, c.created_at, c.edited_at, c.author_id, u.name AS author_name,
              CASE WHEN u.avatar_key IS NOT NULL THEN '/api/v1/avatars/' || u.avatar_key END AS author_avatar,
              coalesce((SELECT json_agg(json_build_object('id', m.id, 'name', m.name)) FROM users m WHERE m.id = ANY(c.mentions)), '[]') AS mentions
       FROM comments c LEFT JOIN users u ON u.id = c.author_id
       WHERE c.domino_id = $1 AND c.deleted_at IS NULL ORDER BY c.created_at, c.id`,
      [dominoId],
    )
  ).rows;
  const attachments = (
    await client.query(
      `SELECT a.id, a.comment_id, a.filename, a.mime, a.size_bytes, a.created_at, a.uploader_id, u.name AS uploader_name
       FROM attachments a LEFT JOIN users u ON u.id = a.uploader_id
       WHERE a.domino_id = $1 AND a.deleted_at IS NULL ORDER BY a.created_at`,
      [dominoId],
    )
  ).rows;
  const events = (
    await client.query(
      `SELECT e.id, e.type, e.payload, e.created_at, e.actor_id, u.name AS actor_name
       FROM events e LEFT JOIN users u ON u.id = e.actor_id
       WHERE e.domino_id = $1 AND e.type = ANY($2) ORDER BY e.id DESC LIMIT 200`,
      [dominoId, EVENT_TYPES],
    )
  ).rows.reverse();

  const byComment = new Map();
  for (const a of attachments) {
    if (!a.comment_id) continue;
    if (!byComment.has(a.comment_id)) byComment.set(a.comment_id, []);
    byComment.get(a.comment_id).push(a);
  }
  // A file sent with a comment shows inside the comment, so its upload event would only repeat it.
  const inComments = new Set(attachments.filter((a) => a.comment_id).map((a) => a.id));
  const shownEvents = events.filter((e) => !(e.type === 'attachment.added' && inComments.has(e.payload?.attachmentId)));
  const timeline = [
    ...comments.map((c) => ({ type: 'comment', at: c.created_at, ...c, attachments: byComment.get(Number(c.id)) ?? [] })),
    ...shownEvents.map(({ type, ...e }) => ({ ...e, type: 'event', event: type, at: e.created_at })),
  ].sort((a, b) => new Date(a.at) - new Date(b.at));

  const viewer = who.role === 'viewer';
  const approval = d.approval_requested_at ? await approvalCheck(client, who, dominoId) : { ok: false };
  return {
    domino: d,
    timeline,
    files: attachments.filter((a) => !a.comment_id),
    allFiles: attachments,
    can: {
      comment: !viewer,
      approve: approval.ok,
      approveReason: approval.ok ? null : approval.reason ?? null,
      upload: !viewer,
    },
  };
}

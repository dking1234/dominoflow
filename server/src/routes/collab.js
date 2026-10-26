// Collaboration endpoints: domino detail + timeline, comments, attachments, sign-off.
import express, { Router } from 'express';
import { setting } from '../engine/settings.js';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { z } from 'zod';
import { pool, tx } from '../db/pool.js';
import { createContext } from '../engine/context.js';
import { approveDomino, rejectDomino, updateDomino } from '../engine/cascade.js';
import { actor, authorize, forbidden } from '../engine/permissions.js';
import { AppError } from '../engine/errors.js';
import { publish } from '../realtime.js';
import { config } from '../config.js';
import {
  addComment,
  approvalCheck,
  deleteAttachment,
  deleteComment,
  dominoDetail,
  editComment,
  getAttachment,
  notifyApprovalDecision,
  removeStored,
  saveAttachment,
  storagePath,
} from '../engine/collab.js';

export const collabRouter = Router();
const uuid = z.string().uuid();
const commentId = z.coerce.number().int().positive();

/** Run fn in a transaction with a fresh context, then push its events and notifications. */
async function run(req, fn) {
  const ctx = createContext({ orgId: req.user.orgId, actorId: req.user.id });
  const result = await tx((c) => fn(c, ctx));
  publish(ctx);
  return { result, ctx };
}

/** Members (not viewers) may comment and upload on any domino they can see. */
async function participant(c, user) {
  const who = await actor(c, user);
  if (who.role === 'viewer') throw forbidden('viewers have read-only access');
  return who;
}

collabRouter.get('/dominoes/:id/detail', async (req, res) => {
  const client = await pool.connect();
  try {
    const who = await actor(client, req.user);
    res.json(await dominoDetail(client, who, uuid.parse(req.params.id)));
  } finally {
    client.release();
  }
});

// ---- comments
const commentBody = z.object({
  body: z.string().max(5000).default(''),
  mentions: z.array(uuid).max(20).optional(),
  attachmentIds: z.array(uuid).max(10).optional(),
});

collabRouter.post('/dominoes/:id/comments', async (req, res) => {
  const id = uuid.parse(req.params.id);
  const input = commentBody.parse(req.body);
  const { result } = await run(req, async (c, ctx) => {
    await participant(c, req.user);
    return addComment(c, ctx, id, input);
  });
  res.status(201).json({ comment: result });
});

collabRouter.patch('/comments/:id', async (req, res) => {
  const input = z.object({ body: z.string().min(1).max(5000), mentions: z.array(uuid).max(20).optional() }).parse(req.body);
  await run(req, async (c, ctx) => {
    await participant(c, req.user);
    return editComment(c, ctx, commentId.parse(req.params.id), input);
  });
  res.status(204).end();
});

collabRouter.delete('/comments/:id', async (req, res) => {
  const { result } = await run(req, async (c, ctx) => {
    const who = await actor(c, req.user);
    return deleteComment(c, ctx, commentId.parse(req.params.id), who.role);
  });
  await removeStored(result);
  res.status(204).end();
});

// ---- attachments (raw body; the browser sends the file as application/octet-stream)
const MAX = () => setting('upload_max_mb') * 1024 * 1024;
collabRouter.post(
  '/dominoes/:id/attachments',
  (req, res, next) => express.raw({ type: () => true, limit: MAX() })(req, res, next),
  async (req, res) => {
    const id = uuid.parse(req.params.id);
    const filename = decodeURIComponent(String(req.get('x-filename') || 'file'));
    const mime = String(req.get('x-content-type') || 'application/octet-stream').slice(0, 120);
    const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const { result } = await run(req, async (c, ctx) => {
      await participant(c, req.user);
      return saveAttachment(c, ctx, id, { filename, mime, data });
    });
    res.status(201).json({ attachment: result });
  },
);

// Images and PDFs can be shown inline; everything else downloads. nosniff stops the browser guessing.
const INLINE = /^(image\/(png|jpe?g|gif|webp)|application\/pdf)$/;
collabRouter.get('/attachments/:id', async (req, res) => {
  const a = await getAttachment(pool, req.user.orgId, uuid.parse(req.params.id));
  const file = storagePath(a.storage_key);
  await stat(file).catch(() => {
    throw new AppError(410, 'file_missing', 'this file is no longer on the server');
  });
  const inline = INLINE.test(a.mime) && req.query.download === undefined;
  res.setHeader('Content-Type', inline ? a.mime : 'application/octet-stream');
  res.setHeader('Content-Length', a.size_bytes);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.setHeader(
    'Content-Disposition',
    `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(a.filename)}`,
  );
  createReadStream(file).pipe(res);
});

collabRouter.delete('/attachments/:id', async (req, res) => {
  const { result } = await run(req, async (c, ctx) => {
    const who = await actor(c, req.user);
    return deleteAttachment(c, ctx, uuid.parse(req.params.id), who);
  });
  await removeStored([result]);
  res.status(204).end();
});

// ---- sign-off
collabRouter.post('/dominoes/:id/approve', async (req, res) => {
  const id = uuid.parse(req.params.id);
  const { result, ctx } = await run(req, async (c, ctx) => {
    const who = await actor(c, req.user);
    const check = await approvalCheck(c, who, id);
    if (!check.ok) throw forbidden(check.reason);
    const r = await approveDomino(c, ctx, id);
    await notifyApprovalDecision(c, ctx, id, { ...r, approved: true });
    return r;
  });
  res.json({ fell: ctx.fell, unlocked: ctx.unlocked, credits: ctx.credits, result });
});

collabRouter.post('/dominoes/:id/reject', async (req, res) => {
  const id = uuid.parse(req.params.id);
  const { reason } = z.object({ reason: z.string().trim().min(1, 'say what needs to change').max(2000) }).parse(req.body);
  const { result } = await run(req, async (c, ctx) => {
    const who = await actor(c, req.user);
    const check = await approvalCheck(c, who, id);
    if (!check.ok) throw forbidden(check.reason);
    const r = await rejectDomino(c, ctx, id, reason);
    await notifyApprovalDecision(c, ctx, id, { ...r, approved: false, reason });
    return r;
  });
  res.json({ result });
});

// Turning sign-off on or off is an edit (owner or lead).
collabRouter.put('/dominoes/:id/requires-approval', async (req, res) => {
  const id = uuid.parse(req.params.id);
  const { required } = z.object({ required: z.boolean() }).parse(req.body);
  const { ctx } = await run(req, async (c, ctx) => {
    await authorize(c, req.user, 'edit', id);
    return updateDomino(c, ctx, id, { requiresApproval: required });
  });
  res.json({ required, fell: ctx.fell, unlocked: ctx.unlocked, credits: ctx.credits });
});

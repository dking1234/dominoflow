// Domino Brain: search the workspace memory, see what it holds, refresh it.
import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { requireRole } from '../engine/permissions.js';
import { brainStatus, freshen, search, syncOrg } from '../brain/index.js';

export const brainRouter = Router();

brainRouter.get('/brain/status', async (req, res) => {
  res.json({ brain: await brainStatus(req.user.orgId) });
});

brainRouter.get('/brain/search', async (req, res) => {
  const { q, k } = z.object({ q: z.string().trim().min(1).max(500), k: z.coerce.number().int().min(1).max(25).default(10) }).parse(req.query);
  await freshen(req.user.orgId);
  res.json(await search(req.user.orgId, q, { k }));
});

// Admins can force a full refresh (for example after switching the embedding model).
brainRouter.post('/brain/sync', async (req, res) => {
  const client = await pool.connect();
  try {
    await requireRole(client, req.user, ['admin', 'lead'], 'refreshing the memory is for admins and leads');
  } finally {
    client.release();
  }
  const result = await syncOrg(req.user.orgId, { embedCap: 500 });
  res.json({ result, brain: await brainStatus(req.user.orgId) });
});

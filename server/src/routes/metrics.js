import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { metrics } from '../engine/metrics.js';

export const metricsRouter = Router();

metricsRouter.get('/metrics', async (req, res) => {
  const q = z
    .object({ scope: z.enum(['all', 'mine']).default('all'), rootId: z.string().uuid().optional() })
    .parse(req.query);
  const client = await pool.connect();
  try {
    res.json(await metrics(client, { orgId: req.user.orgId, userId: req.user.id, scope: q.scope, rootId: q.rootId ?? null }));
  } finally {
    client.release();
  }
});

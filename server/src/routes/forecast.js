// Phase 4: forecasts, calibration, auto-replan.
import { Router } from 'express';
import { z } from 'zod';
import { pool, tx } from '../db/pool.js';
import { AppError } from '../engine/errors.js';
import { createContext } from '../engine/context.js';
import { authorize } from '../engine/permissions.js';
import { forecastOrg, summarize, driver, snapshot, accuracy, calibration } from '../engine/forecast.js';
import { proposeReplan, applyReplan } from '../engine/replan.js';
import { publish } from '../realtime.js';

export const forecastRouter = Router();
const uuid = z.string().uuid();

async function withClient(fn) {
  const client = await pool.connect();
  try {
    return await fn(client);
  } finally {
    client.release();
  }
}

// All top-level plans, soonest finish first.
forecastRouter.get('/forecasts', async (req, res) => {
  const out = await withClient(async (c) => {
    const f = await forecastOrg(c, req.user.orgId);
    const roots = [...f.model.byId.values()].filter((d) => !d.parent_id || !f.model.byId.has(d.parent_id));
    const plans = roots
      .map((d) => {
        const s = summarize(f.model, f.sim, d.id);
        const drv = s.done ? null : driver(f.model, f.base, d.id);
        const { histogram, ...rest } = s;
        void histogram;
        return { ...rest, driver: drv, progress: Number(d.progress) };
      })
      .filter((p) => !p.done || p.state === 'fallen');
    for (const p of plans) await snapshot(c, req.user.orgId, p);
    plans.sort((a, b) => (a.done ? 1 : 0) - (b.done ? 1 : 0) || (a.p50 ?? '').localeCompare(b.p50 ?? ''));
    return { plans, accuracy: await accuracy(c, req.user.orgId), generatedAt: f.generatedAt, runs: f.runs };
  });
  res.json(out);
});

// One plan (or any domino with children): distribution, critical path, per-item dates.
forecastRouter.get('/forecasts/:id', async (req, res) => {
  const id = uuid.parse(req.params.id);
  const out = await withClient(async (c) => {
    const f = await forecastOrg(c, req.user.orgId);
    const { model, cpm, base } = f;
    if (!model.byId.has(id)) throw new AppError(404, 'not_found', 'domino not found');
    const summary = summarize(model, f.sim, id);
    if (!model.byId.get(id).parent_id) await snapshot(c, req.user.orgId, summary);
    const items = model.openLeavesUnder(id).map((leafId) => {
      const i = model.leafIndex.get(leafId);
      const l = model.leaves[i];
      const sorted = Array.from(f.sim.finishes[i]).sort((a, b) => a - b);
      const at = (q) => new Date(model.now + sorted[Math.floor((sorted.length - 1) * q)] * 864e5).toISOString();
      const cp = cpm.get(leafId);
      return {
        id: leafId,
        title: l.title,
        doers: l.doers.map((p) => model.people.get(p)?.name).filter(Boolean),
        hours: Math.round(l.hours * l.calib.bias * 10) / 10,
        start: new Date(model.now + base.start[i] * 864e5).toISOString(),
        p50: at(0.5),
        p90: at(0.9),
        slackDays: Math.round(cp.slack * 10) / 10,
        critical: cp.critical && model.openLeavesUnder(id).length > 1,
      };
    });
    items.sort((a, b) => a.start.localeCompare(b.start));
    return {
      ...summary,
      driver: summary.done ? null : driver(model, base, id),
      criticalPath: items.filter((x) => x.critical),
      items,
      assumptions: {
        runs: f.runs,
        hoursPerDay: 'each person works capacity_hours_week / 7 hours a day, one item at a time',
        unassigned: 'work with no owner or assignee runs in parallel at 30 h/week',
        noise: 'estimates vary by each person’s history (default ±35%)',
      },
      generatedAt: f.generatedAt,
    };
  });
  res.json(out);
});

forecastRouter.get('/calibration', async (req, res) => {
  const out = await withClient(async (c) => {
    const calib = await calibration(c, req.user.orgId);
    return Object.fromEntries(calib);
  });
  res.json({ calibration: out });
});

forecastRouter.post('/replan/:id', async (req, res) => {
  const id = uuid.parse(req.params.id);
  const out = await withClient((c) => proposeReplan(c, req.user.orgId, id));
  res.json(out);
});

forecastRouter.post('/replan/:id/apply', async (req, res) => {
  const id = uuid.parse(req.params.id);
  const { changes } = z.object({ changes: z.array(z.any()).min(1).max(10) }).parse(req.body);
  const ctx = createContext({ orgId: req.user.orgId, actorId: req.user.id });
  await tx(async (c) => {
    await authorize(c, req.user, 'edit', id);
    await applyReplan(c, ctx, id, changes);
  });
  publish(ctx);
  const after = await withClient(async (c) => {
    const f = await forecastOrg(c, req.user.orgId, { fresh: true });
    return summarize(f.model, f.sim, id);
  });
  res.json({ applied: changes.length, forecast: after });
});

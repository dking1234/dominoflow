// Company report (admins and leads): GET the numbers, POST for an AI-written executive summary.
import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { requireRole } from '../engine/permissions.js';
import { companyReport } from '../engine/report.js';
import { exportTraining, trainingKinds } from '../engine/insights.js';
import { aiStatus, completeJson } from '../ai/provider.js';

export const reportsRouter = Router();

const params = z.object({
  preset: z.enum(['this-week', 'last-week', 'this-month', 'last-month', 'this-quarter', 'last-30', 'last-90', 'all-time', 'custom']).default('last-30'),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  teamId: z.string().uuid().optional(),
});

async function build(req, input) {
  const p = params.parse(input);
  const client = await pool.connect();
  try {
    await requireRole(client, req.user, ['admin', 'lead'], 'the company report is for admins and leads');
    return await companyReport(client, { orgId: req.user.orgId, userId: req.user.id, ...p });
  } finally {
    client.release();
  }
}

reportsRouter.get('/reports/company', async (req, res) => {
  res.json(await build(req, req.query));
});

const SYSTEM = [
  'You are an operations analyst writing the executive summary of a company work report.',
  'Use ONLY the numbers given. Be specific (name plans, people and figures), balanced and brief.',
  'Return ONE JSON object: {"summary":"3-5 sentences","highlights":["..."],"concerns":["..."],"recommendations":["concrete next steps"]}',
  'At most 5 items per list. Use **bold** for plan or person names. No other formatting.',
].join('\n');

reportsRouter.post('/reports/company/narrative', async (req, res) => {
  const r = await build(req, req.body ?? {});
  const fallback = { summary: r.summary, ...r.findings, mode: 'rules' };
  const s = aiStatus();
  if (!(s.mode === 'llm' && s.ready)) return res.json(fallback);
  const brief = {
    meta: r.meta,
    kpis: r.kpis,
    prediction: r.prediction,
    plans: r.portfolio.slice(0, 12).map(({ critical, ...p }) => ({ ...p, critical: critical.slice(0, 3).map((c) => c.title) })),
    risks: { ...r.risks, items: r.risks.items.slice(0, 8) },
    people: r.people.map(({ avatar, id, ...p }) => p),
    teams: r.teams,
    quality: r.quality,
    overdue: r.overdue.slice(0, 8),
    computedFindings: r.findings,
  };
  try {
    const out = await completeJson({ system: SYSTEM, prompt: `REPORT DATA:\n${JSON.stringify(brief)}` });
    const list = (x) => (Array.isArray(x) ? x.map(String).slice(0, 5) : []);
    res.json({
      summary: String(out.summary ?? r.summary).slice(0, 2000),
      highlights: list(out.highlights),
      concerns: list(out.concerns),
      recommendations: list(out.recommendations),
      mode: 'llm',
      model: s.model,
    });
  } catch (err) {
    res.json({ ...fallback, note: `The AI model didn’t answer (${err.message}); this summary is built from the numbers.` });
  }
});

// Training data for fine-tuning, as JSON lines (admins and leads). Contains task titles and chat text.
reportsRouter.get('/reports/training/:kind', async (req, res) => {
  const kind = z.enum(trainingKinds).parse(req.params.kind);
  const client = await pool.connect();
  try {
    await requireRole(client, req.user, ['admin', 'lead'], 'training data is for admins and leads');
    const body = await exportTraining(client, { orgId: req.user.orgId, kind });
    res.setHeader('content-type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('content-disposition', `attachment; filename="dominoflow-${kind}-${new Date().toISOString().slice(0, 10)}.jsonl"`);
    res.send(body);
  } finally {
    client.release();
  }
});

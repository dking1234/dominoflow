import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import { ZodError } from 'zod';
import { config } from './config.js';
import { authRouter } from './routes/auth.js';
import { apiRouter } from './routes/dominoes.js';
import { aiRouter } from './routes/ai.js';
import { teamsRouter } from './routes/teams.js';
import { forecastRouter } from './routes/forecast.js';
import { workspacesRouter } from './routes/workspaces.js';
import { personalRouter } from './routes/personal.js';
import { collabRouter } from './routes/collab.js';
import { avatarsRouter, publicAvatars } from './routes/avatars.js';
import { metricsRouter } from './routes/metrics.js';
import { assistantRouter } from './routes/assistant.js';
import { reportsRouter } from './routes/reports.js';
import { notifyRouter } from './routes/notify.js';
import { brainRouter } from './routes/brain.js';
import { agentRouter } from './routes/agent.js';
import { systemRouter } from './routes/system.js';
import { accountRouter } from './routes/account.js';
import { automationsRouter } from './routes/automations.js';
import { fieldsRouter } from './routes/fields.js';
import { goalsRouter } from './routes/goals.js';
import { templatesRouter } from './routes/templates.js';
import { recapRouter } from './routes/recap.js';
import { loadSettings } from './engine/settings.js';
import { guestGate } from './engine/guests.js';
import { requireAuth } from './middleware/auth.js';
import { AppError } from './engine/errors.js';
import { checkDb, checkAi } from './health.js';
import { liveClients } from './realtime.js';
import { securityHeaders, isLocal } from './middleware/security.js';

/** Which web build the server is handing out (changes when npm run build/serve/share rebuilds it). */
function webBuild() {
  try {
    return String(Math.round(fs.statSync(path.join(config.webDist, 'index.html')).mtimeMs));
  } catch {
    return null;
  }
}

export function createApp() {
  const app = express();
  void loadSettings(); // system settings saved in the app (falls back to .env until loaded)
  // Behind ngrok (or another proxy on this computer) the real client address is in X-Forwarded-For.
  app.set('trust proxy', 'loopback');
  app.disable('x-powered-by');
  app.use(securityHeaders);
  // Same-origin requests (the web app served below, the desktop app) need no CORS; others must be listed.
  app.use(cors({ origin: (origin, cb) => cb(null, !origin || config.corsOrigins.includes(origin) || config.corsOrigins.includes('*')) }));
  app.use(express.json({ limit: '1mb' }));

  // Cheap liveness + DB check; add ?deep=1 to also probe the AI provider.
  app.get('/health', async (req, res) => {
    const db = await checkDb();
    const out = { ok: db.ok, uptimeSec: Math.round(process.uptime()), db, realtime: { clients: liveClients() }, webBuild: webBuild() };
    if (req.query.deep && isLocal(req)) { // details only for this computer, never through the tunnel
      out.ai = await checkAi();
      const { verifyEmail, emailStats } = await import('./notify/channels/email.js');
      const { appUrl } = await import('./notify/dispatch.js');
      out.email = { ...(await verifyEmail()), ...emailStats, linksPointTo: appUrl() };
    }
    // Outside this computer (through ngrok or the network) only the essentials are shown.
    if (!isLocal(req)) return res.status(db.ok ? 200 : 503).json({ ok: out.ok, webBuild: out.webBuild });
    res.status(db.ok ? 200 : 503).json(out);
  });
  app.use('/api/v1', guestGate); // guests reach only the plans shared with them
  app.use('/api/v1/auth', authRouter);
  app.use('/api/v1', publicAvatars); // profile photos load without a token (unguessable links)
  app.use('/api/v1', requireAuth, apiRouter);
  app.use('/api/v1', requireAuth, aiRouter);
  app.use('/api/v1', requireAuth, teamsRouter);
  app.use('/api/v1', requireAuth, forecastRouter);
  app.use('/api/v1', requireAuth, workspacesRouter);
  app.use('/api/v1', requireAuth, personalRouter);
  app.use('/api/v1', requireAuth, collabRouter);
  app.use('/api/v1', requireAuth, avatarsRouter);
  app.use('/api/v1', requireAuth, metricsRouter);
  app.use('/api/v1', requireAuth, assistantRouter);
  app.use('/api/v1', requireAuth, reportsRouter);
  app.use('/api/v1', requireAuth, notifyRouter);
  app.use('/api/v1', requireAuth, brainRouter);
  app.use('/api/v1', requireAuth, agentRouter);
  app.use('/api/v1', requireAuth, systemRouter);
  app.use('/api/v1', requireAuth, accountRouter);
  app.use('/api/v1', requireAuth, automationsRouter);
  app.use('/api/v1', requireAuth, fieldsRouter);
  app.use('/api/v1', requireAuth, goalsRouter);
  app.use('/api/v1', requireAuth, templatesRouter);
  app.use('/api/v1', requireAuth, recapRouter);

  // Desktop app updates: GET /desktop/latest.json and the files it names (no login; it is the public app).
  app.use('/desktop', express.static(config.desktopReleases, { index: false, maxAge: 0, setHeaders: (res, p) => {
    res.setHeader('Cache-Control', p.endsWith('.json') ? 'no-cache' : 'public, max-age=86400');
    if (p.endsWith('.exe')) res.setHeader('Content-Disposition', `attachment; filename="${path.basename(p)}"`);
  } }));
  app.use('/desktop', (_req, _res, next) => next(new AppError(404, 'not_found', 'no desktop release here yet')));

  // The built web app, when it exists (npm run build). Unknown non-API paths get index.html (single-page app).
  const index = path.join(config.webDist, 'index.html');
  if (fs.existsSync(index)) {
    app.use(express.static(config.webDist, { index: false, maxAge: '1h', setHeaders: (res, p) => p.endsWith('.html') && res.setHeader('Cache-Control', 'no-cache') }));
    app.get(/^\/(?!api\/|socket\.io\/|health).*/, (_req, res) => res.sendFile(index, { headers: { 'Cache-Control': 'no-cache' } }));
  }

  app.use((_req, _res, next) => next(new AppError(404, 'not_found', 'route not found')));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err instanceof ZodError) {
      return res.status(422).json({ code: 'validation', message: 'invalid input', details: err.issues });
    }
    if (err instanceof AppError) {
      return res.status(err.status).json({ code: err.code, message: err.message, details: err.details });
    }
    if (err?.type === 'entity.too.large') {
      return res.status(413).json({ code: 'too_large', message: 'that file is too large' });
    }
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ code: 'bad_json', message: 'request body is not valid JSON' });
    }
    console.error(err);
    res.status(500).json({ code: 'internal', message: 'something went wrong' });
  });
  return app;
}

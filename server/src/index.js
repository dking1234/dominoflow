import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { createApp } from './app.js';
import { initRealtime, publish, toUser } from './realtime.js';
import { startJobs } from './jobs/queue.js';
import { registerJobs, scheduleJobs } from './jobs/index.js';
import { aiStatus } from './ai/provider.js';
import { preload } from './ai/ollama.js';
import { migrate, describeDbError } from './db/migrator.js';
import { config } from './config.js';

try {
  await migrate({ quiet: true });
} catch (err) {
  const where = config.databaseUrl.replace(/\/\/[^@]*@/, '//***@');
  console.error(`\nCannot use the database at ${where}\n  ${describeDbError(err)}`);
  console.error('Start PostgreSQL (or Docker), or set DATABASE_URL in server/.env, then run npm run dev again.\n');
  process.exit(1);
}
// One-time fresh start: a file server/WIPE-ALL-DATA-ON-START containing "yes, delete everything" deletes all data
// (accounts, tasks, chats, files, queued jobs) once, then the file is removed. Same as npm run db:wipe -- --yes.
const wipeMarker = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'WIPE-ALL-DATA-ON-START');
if (fs.existsSync(wipeMarker)) {
  if (fs.readFileSync(wipeMarker, 'utf8').trim().toLowerCase() === 'yes, delete everything') {
    const { wipe } = await import('./db/wipe.js');
    console.log('WIPE-ALL-DATA-ON-START found: deleting all DominoFlow data…');
    await wipe();
    fs.rmSync(wipeMarker);
    console.log('All data deleted. Create the first account in the app; it becomes the admin of the workspace it names.');
  } else {
    console.warn('WIPE-ALL-DATA-ON-START found but it does not say "yes, delete everything"; nothing was deleted.');
  }
}
// Sign-in and admin history is kept for the retention period set in System settings (checked daily).
const pruneHistory = async () => {
  try {
    const { pool } = await import('./db/pool.js');
    const { setting } = await import('./engine/settings.js');
    const days = setting('audit_retention_days');
    await pool.query("DELETE FROM auth_events WHERE created_at < now() - make_interval(days => $1)", [days]);
    await pool.query("DELETE FROM admin_audit WHERE created_at < now() - make_interval(days => $1)", [days]);
    const { purgeDueAccounts } = await import('./routes/account.js');
    const n = await purgeDueAccounts(); // accounts whose 30-day deletion wait is over
    if (n) console.log(`[accounts] deleted ${n} account(s) after their waiting period`);
  } catch (err) {
    console.error('[history] prune failed:', err.message);
  }
};
setTimeout(pruneHistory, 60_000).unref();
setInterval(pruneHistory, 24 * 60 * 60_000).unref();
const server = http.createServer(createApp());
initRealtime(server);
server.listen(config.port, () => {
  const ai = aiStatus();
  console.log(`DominoFlow API on http://localhost:${config.port}`);
  if (fs.existsSync(path.join(config.webDist, 'index.html'))) {
    const ips = Object.values(os.networkInterfaces()).flat().filter((n) => n && n.family === 'IPv4' && !n.internal && !n.address.startsWith('169.254.')).map((n) => n.address);
    console.log(`Web app (for the team and the desktop app): ${ips.map((ip) => `http://${ip}:${config.port}`).join('  ') || `http://localhost:${config.port}`}`);
    if (/^https:/.test(process.env.APP_URL || '') && config.jwtSecret === 'dev-only-secret-change-me') {
      console.warn('  WARNING: the app is public (APP_URL is https) but JWT_SECRET is the dev default. Set a long random JWT_SECRET in server/.env.');
    }
    if (!process.env.APP_URL) console.log('  Tip: set APP_URL in server/.env to one of these, so links in emails open the right address.');
  }
  console.log(`AI planner: ${ai.mode === 'template' ? 'template mode (set AI_PROVIDER in server/.env)' : `${ai.provider} / ${ai.model}${ai.ready ? '' : ' (missing AI_API_KEY)'}`}`);
  // Make sure the local model is running and loaded, so the first question is fast.
  if (process.env.NODE_ENV !== 'test') void preload().catch(() => {});
});
// Background jobs: on Redis (BullMQ) when REDIS_URL is set, otherwise in this process.
const jobs = await startJobs();
registerJobs({ publish, toUser });
if (jobs.worker) await scheduleJobs();
console.log(`Background jobs: ${jobs.mode === 'redis' ? `Redis queue${jobs.worker ? '' : ' (processed by npm run worker)'}` : 'in-process'}`);

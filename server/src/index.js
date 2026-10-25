import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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

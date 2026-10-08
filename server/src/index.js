import http from 'node:http';
import { createApp } from './app.js';
import { initRealtime, publish, toUser } from './realtime.js';
import { startPersonalScheduler } from './engine/reminders.js';
import { startRiskScheduler } from './engine/risk.js';
import { aiStatus } from './ai/provider.js';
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
  console.log(`AI planner: ${ai.mode === 'template' ? 'template mode (set AI_PROVIDER in server/.env)' : `${ai.provider} / ${ai.model}${ai.ready ? '' : ' (missing AI_API_KEY)'}`}`);
});
startRiskScheduler({ intervalMs: Number(process.env.RISK_SCAN_MINUTES || 10) * 60_000, publish });
startPersonalScheduler({ intervalMs: 60_000, publish, toUser });

import http from 'node:http';
import { createApp } from './app.js';
import { initRealtime } from './realtime.js';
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
  console.log(`DominoFlow API on http://localhost:${config.port}`);
});

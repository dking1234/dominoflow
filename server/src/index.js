import http from 'node:http';
import { createApp } from './app.js';
import { initRealtime } from './realtime.js';
import { migrate } from './db/migrator.js';
import { config } from './config.js';

await migrate({ quiet: true });
const server = http.createServer(createApp());
initRealtime(server);
server.listen(config.port, () => {
  console.log(`DominoFlow API on http://localhost:${config.port}`);
});

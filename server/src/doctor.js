// npm run doctor: checks every connection DominoFlow depends on and says how to fix what fails.
import { existsSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { pool } from './db/pool.js';
import { checkDb, checkAi } from './health.js';
import { checkNotifications } from './notify/check.js';
import { readdir } from 'node:fs/promises';

const green = (s) => `\x1b[32m${s}\x1b[0m`;
const red = (s) => `\x1b[31m${s}\x1b[0m`;
const amber = (s) => `\x1b[33m${s}\x1b[0m`;
let failures = 0;
const pass = (label, note = '') => console.log(`${green('✔')} ${label}${note ? `  ${note}` : ''}`);
const fail = (label, fix) => (failures++, console.log(`${red('✘')} ${label}\n    → ${fix}`));
const warn = (label, fix) => console.log(`${amber('!')} ${label}\n    → ${fix}`);

async function get(url, timeoutMs = 3000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  return { status: res.status, body: await res.json().catch(() => null) };
}

console.log('\nDominoFlow doctor\n');

// 1. Configuration
const envPath = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(envPath)) pass('server/.env found');
else fail('server/.env is missing', 'copy server/.env.example to server/.env and fill it in');
if (!process.env.JWT_SECRET || /change-me/.test(config.jwtSecret)) {
  warn('JWT_SECRET is a placeholder', 'set a long random JWT_SECRET before anyone else uses this server');
} else pass('JWT_SECRET set');

// 2. Database
const where = config.databaseUrl.replace(/\/\/[^@]*@/, '//***@');
const db = await checkDb();
if (!db.ok) {
  fail(`PostgreSQL at ${where}`, `${db.error} Start PostgreSQL (docker compose up -d uses port 5433) or fix DATABASE_URL.`);
} else {
  const files = (await readdir(new URL('./db/migrations/', import.meta.url))).filter((f) => f.endsWith('.sql')).sort();
  const latest = files.at(-1);
  pass(`PostgreSQL at ${where}`, `${db.latencyMs} ms`);
  if (db.latestMigration === latest) pass('Migrations up to date', latest);
  else warn(`Migrations behind (database at ${db.latestMigration ?? 'none'}, code at ${latest})`, 'run npm run db:migrate (the API also migrates on start)');
}
await pool.end().catch(() => {});

// 3. API + realtime
const api = `http://localhost:${config.port}`;
let apiUp = false;
try {
  const h = await get(`${api}/health`);
  apiUp = true;
  if (h.status === 200) pass(`API on ${api}`, `${h.body?.realtime?.clients ?? 0} live client(s)`);
  else fail(`API on ${api} answers but reports a problem`, JSON.stringify(h.body?.db ?? h.body));
  const sock = await fetch(`${api}/socket.io/?EIO=4&transport=polling`, { signal: AbortSignal.timeout(3000) });
  if (sock.ok) pass('Realtime (socket.io) handshake');
  else fail('Realtime (socket.io) handshake', `HTTP ${sock.status}; check that nothing else is serving port ${config.port}`);
} catch {
  warn(`API is not running on ${api}`, 'start it with npm run dev (then run the doctor again to test realtime and LAN access)');
}

// 4. Web dev server
try {
  await fetch('http://localhost:5173/', { signal: AbortSignal.timeout(2000) });
  pass('Web dev server on http://localhost:5173');
  try {
    const p = await fetch('http://localhost:5173/api/v1/auth/me', { signal: AbortSignal.timeout(3000) });
    if (p.status === 401) pass('Web → API proxy');
    else fail('Web → API proxy', `got HTTP ${p.status}; the API should answer 401 here. Is the API running on :4000?`);
  } catch {
    fail('Web → API proxy', 'the proxy did not answer; restart npm run dev');
  }
} catch {
  warn('Web dev server is not running', 'npm run dev starts it on http://localhost:5173');
}
if (!/localhost:5173|127\.0\.0\.1:5173/.test(config.corsOrigin)) {
  warn(`CORS_ORIGIN is ${config.corsOrigin}`, 'that is fine in production; for local dev it should be http://localhost:5173');
}

// 5. AI planner
const ai = await checkAi();
if (ai.ok) pass(`AI planner: ${ai.provider}${ai.model && ai.provider !== 'none' ? ` / ${ai.model}` : ''}`, ai.note ?? '');
else fail(`AI planner: ${ai.provider} / ${ai.model}`, `${ai.error}${ai.available?.length ? ` (pulled: ${ai.available.join(', ')})` : ''}`);
if (ai.models?.length) {
  console.log(`  · Ollama models on this computer (set AI_MODEL in server/.env to switch):`);
  for (const m of [...ai.models].sort((x, y) => y.sizeGb - x.sizeGb)) {
    console.log(`      ${m.name === ai.model || m.name === `${ai.model}:latest` ? '▸' : ' '} ${m.name}${m.params ? `  ${m.params}` : ''}  ${m.sizeGb} GB`);
  }
}

// 5b. Background jobs and notification channels (Phase 5)
for (const c of await checkNotifications()) {
  if (c.level === 'pass') pass(c.label, c.note ?? '');
  else if (c.level === 'fail') fail(c.label, c.note);
  else console.log(`${amber('·')} ${c.label}${c.note ? `\n    → ${c.note}` : ''}`);
}

// 6. Mobile (Expo) reaches the API over the LAN
const lan = Object.values(networkInterfaces())
  .flat()
  .filter((n) => n && n.family === 'IPv4' && !n.internal && !n.address.startsWith('169.254.'))
  .map((n) => n.address);
if (!lan.length) warn('No LAN address found', 'connect this computer to the same Wi-Fi as your phone to use the mobile app');
// Other computers on the same network open the web app here.
for (const ip of lan) {
  const web = `http://${ip}:5173`;
  try {
    await fetch(`${web}/`, { signal: AbortSignal.timeout(2000) });
    pass(`Other computers: open ${web}`, 'same Wi-Fi/network as this computer');
  } catch {
    warn(`Web app not reachable on ${web}`, 'restart npm run dev (it now listens on the network), and allow Node.js through the firewall for private networks');
  }
}
for (const ip of lan) {
  const url = `http://${ip}:${config.port}`;
  if (!apiUp) {
    console.log(`  · mobile server address: ${url}`);
    continue;
  }
  try {
    await get(`${url}/health`, 2000);
    pass(`Mobile server address ${url}`, 'enter this in the app’s sign-in screen');
  } catch {
    fail(`API not reachable on ${url}`, `allow Node.js through the firewall for private networks (Windows: Defender Firewall → Allow an app) on port ${config.port}`);
  }
}

console.log(failures ? `\n${red(`${failures} problem(s) found.`)}\n` : `\n${green('All connections look good.')}\n`);
process.exit(failures ? 1 : 0);

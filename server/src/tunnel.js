// Open the ngrok tunnel to this server on your free static domain:  npm run tunnel
// Set NGROK_DOMAIN=your-name.ngrok-free.app in server/.env (and APP_URL=https://your-name.ngrok-free.app).
// Needs the ngrok app installed and `ngrok config add-authtoken <token>` done once.
import 'dotenv/config';
import { spawn } from 'node:child_process';
import { config } from './config.js';

const domain = (process.env.NGROK_DOMAIN || '').replace(/^https?:\/\//, '').replace(/\/.*$/, '').trim();
if (!domain) {
  console.error('Set NGROK_DOMAIN=your-name.ngrok-free.app in server/.env (ngrok dashboard → Domains).');
  process.exit(1);
}
const url = `https://${domain}`;
if ((process.env.APP_URL || '').replace(/\/$/, '') !== url) {
  console.warn(`Note: APP_URL in server/.env is "${process.env.APP_URL || ''}". Set APP_URL=${url} so email links open the tunnel.`);
}
console.log(`Tunnel: ${url} → http://localhost:${config.port}`);
const child = spawn('ngrok', ['http', String(config.port), `--url=${url}`], { stdio: 'inherit', shell: process.platform === 'win32' });
child.on('error', (err) => {
  console.error(`Could not start ngrok (${err.message}). Install it from ngrok.com and run: ngrok config add-authtoken <token>`);
  process.exit(1);
});
child.on('exit', (code) => process.exit(code ?? 0));

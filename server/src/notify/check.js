// Doctor checks for Phase 5: background jobs and each notification channel.
import { Redis } from 'ioredis';
import { verifyEmail, emailConfig } from './channels/email.js';
import { webpushReady, generateVapid } from './channels/webpush.js';
import { whatsappConfig, whatsappReady } from './channels/whatsapp.js';
import { checkEmbeddings } from '../brain/embed.js';

/** Returns [{ level: 'pass' | 'warn' | 'fail' | 'info', label, note }] */
export async function checkNotifications() {
  const out = [];
  // Jobs
  if (!process.env.REDIS_URL) {
    out.push({ level: 'info', label: 'Background jobs: in-process', note: 'set REDIS_URL to queue them on Redis (they then survive restarts and retry)' });
  } else {
    const r = new Redis(process.env.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 3000, enableOfflineQueue: false, retryStrategy: () => null });
    r.on('error', () => {});
    try {
      await r.connect();
      await r.ping();
      out.push({ level: 'pass', label: `Background jobs: Redis at ${process.env.REDIS_URL}` });
    } catch (err) {
      out.push({ level: 'fail', label: `Redis at ${process.env.REDIS_URL}`, note: `${err.message}. Start Redis (docker compose up -d, Memurai, or Redis in WSL) or remove REDIS_URL to run jobs in-process` });
    } finally {
      r.disconnect();
    }
  }
  // Email
  if (!emailConfig().host) out.push({ level: 'info', label: 'Email: off', note: 'set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM (or SMTP_HOST=console to print emails here)' });
  else {
    const v = await verifyEmail();
    out.push(v.ok ? { level: 'pass', label: `Email: ${emailConfig().host}`, note: v.note ?? `from ${emailConfig().from}` } : { level: 'fail', label: `Email via ${emailConfig().host}`, note: v.error });
  }
  // Browser push
  if (webpushReady()) out.push({ level: 'pass', label: 'Browser push: VAPID keys set', note: 'works on http://localhost and on https sites' });
  else {
    const k = generateVapid();
    out.push({ level: 'info', label: 'Browser push: off', note: `add these two lines to server/.env to turn it on:\n      VAPID_PUBLIC_KEY=${k.publicKey}\n      VAPID_PRIVATE_KEY=${k.privateKey}` });
  }
  // WhatsApp
  if (!whatsappReady()) out.push({ level: 'info', label: 'WhatsApp: off', note: 'set WHATSAPP_TOKEN and WHATSAPP_PHONE_ID (see server/WHATSAPP.md)' });
  else {
    const c = whatsappConfig();
    try {
      const res = await fetch(`https://graph.facebook.com/${c.version}/${c.phoneId}?fields=display_phone_number,verified_name`, {
        headers: { authorization: `Bearer ${c.token}` },
        signal: AbortSignal.timeout(5000),
      });
      const d = await res.json().catch(() => null);
      if (res.ok) out.push({ level: 'pass', label: `WhatsApp: ${d.verified_name ?? 'business number'} ${d.display_phone_number ?? ''}`.trim(), note: `templates ${c.notifyTemplate}, ${c.verifyTemplate} (${c.lang})` });
      else out.push({ level: 'fail', label: 'WhatsApp token or phone id', note: d?.error?.message ?? `HTTP ${res.status}` });
    } catch (err) {
      out.push({ level: 'fail', label: 'WhatsApp (graph.facebook.com)', note: `not reachable: ${err.cause?.code || err.message}` });
    }
  }
  // Memory (Domino Brain)
  out.push(await checkEmbeddings());
  return out;
}

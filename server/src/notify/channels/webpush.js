// Browser notifications (Web Push with VAPID keys). Browsers allow it on https:// and on localhost.
import webpush from 'web-push';

export const vapidKeys = () => ({ publicKey: process.env.VAPID_PUBLIC_KEY || '', privateKey: process.env.VAPID_PRIVATE_KEY || '' });
export const webpushReady = () => Boolean(vapidKeys().publicKey && vapidKeys().privateKey);
export const generateVapid = () => webpush.generateVAPIDKeys();

/**
 * Send to one subscription. Returns { gone: true } when the browser has dropped it (delete it then).
 */
export async function sendWebPush(sub, payload) {
  const { publicKey, privateKey } = vapidKeys();
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || `mailto:${process.env.MAIL_FROM || 'admin@dominoflow.local'}`, publicKey, privateKey);
  try {
    const res = await webpush.sendNotification({ endpoint: sub.endpoint, keys: sub.keys }, JSON.stringify(payload), { TTL: 24 * 3600 });
    return { status: res.statusCode };
  } catch (err) {
    if (err.statusCode === 404 || err.statusCode === 410) return { gone: true };
    throw new Error(`web push ${err.statusCode ?? ''} ${err.body || err.message}`.trim());
  }
}

// Browser notifications: register the service worker and subscribe this browser to Web Push.
import { api } from './api.js';

export function pushSupport() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return { ok: false, why: "This browser doesn't support notifications." };
  }
  if (!window.isSecureContext) {
    return { ok: false, why: `Browsers only allow notifications on https:// or localhost. Open DominoFlow at http://localhost:5173 on this computer, or serve it over https.` };
  }
  return { ok: true };
}

const toKey = (b64) => {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

const browserName = () => {
  const ua = navigator.userAgent;
  const b = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Linux/.test(ua) ? 'Linux' : '';
  return `${b}${os ? ` on ${os}` : ''}`;
};

export async function currentSubscription() {
  if (!pushSupport().ok) return null;
  const reg = await navigator.serviceWorker.getRegistration('/sw.js');
  return reg ? reg.pushManager.getSubscription() : null;
}

/** Ask permission, subscribe, and save the subscription on the server. Returns the new settings. */
export async function enablePush(publicKey) {
  const s = pushSupport();
  if (!s.ok) throw new Error(s.why);
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('Notifications are blocked for this site. Allow them in the browser’s site settings, then try again.');
  const reg = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toKey(publicKey) }));
  const json = sub.toJSON();
  return api('/me/push', { method: 'POST', body: { kind: 'web', endpoint: json.endpoint, keys: json.keys, label: browserName() } });
}

export async function disablePush() {
  const sub = await currentSubscription();
  if (!sub) return null;
  const endpoint = sub.endpoint;
  await sub.unsubscribe().catch(() => {});
  return api('/me/push', { method: 'DELETE', body: { endpoint } });
}

/** When a notification is clicked while DominoFlow is open, the service worker asks us to open that task. */
export function listenForOpen(onOpen) {
  if (!('serviceWorker' in navigator)) return () => {};
  const fn = (e) => {
    if (e.data?.type !== 'open') return;
    const m = /#\/d\/([0-9a-f-]{36})/.exec(e.data.url || '');
    if (m) onOpen(m[1]);
  };
  navigator.serviceWorker.addEventListener('message', fn);
  return () => navigator.serviceWorker.removeEventListener('message', fn);
}

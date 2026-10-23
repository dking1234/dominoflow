// Phone notifications through Expo's push service (the mobile app registers an Expo push token).
const EXPO_URL = 'https://exp.host/--/api/v2/push/send';

/** Send to several Expo tokens. Returns per-token results; `gone` = the device unregistered. */
export async function sendExpo(tokens, { title, body, data }) {
  if (!tokens.length) return [];
  const res = await fetch(EXPO_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(tokens.map((to) => ({ to, title, body, data, sound: 'default', channelId: 'default' }))),
    signal: AbortSignal.timeout(15000),
  });
  const out = await res.json().catch(() => null);
  if (!res.ok || !Array.isArray(out?.data)) throw new Error(`Expo push HTTP ${res.status}: ${JSON.stringify(out?.errors ?? out)}`);
  return out.data.map((t, i) => ({
    token: tokens.at(i),
    ok: t.status === 'ok',
    id: t.id,
    gone: t.details?.error === 'DeviceNotRegistered',
    error: t.status === 'ok' ? null : t.message,
  }));
}

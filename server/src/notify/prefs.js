// Who gets what where: defaults per event, each person's overrides, quiet hours.
import { emailReady } from './channels/email.js';
import { webpushReady } from './channels/webpush.js';
import { whatsappReady } from './channels/whatsapp.js';

export const CHANNELS = ['email', 'webpush', 'expo', 'whatsapp'];

// Event groups people see in settings, and the notification kinds that belong to each.
export const EVENTS = [
  { key: 'reminder', label: 'Reminders you set', kinds: ['reminder', 'habit'], urgent: true, defaults: { email: false, webpush: true, expo: true, whatsapp: true } },
  { key: 'mention', label: '@mentions', kinds: ['mention'], defaults: { email: true, webpush: true, expo: true, whatsapp: false } },
  { key: 'comment', label: 'Comments on your work', kinds: ['comment'], defaults: { email: false, webpush: true, expo: true, whatsapp: false } },
  { key: 'assigned', label: 'Assigned to you', kinds: ['assigned'], defaults: { email: true, webpush: true, expo: true, whatsapp: false } },
  { key: 'approval_request', label: 'Sign-off requests', kinds: ['approval_request'], defaults: { email: true, webpush: true, expo: true, whatsapp: true } },
  { key: 'decision', label: 'Your work signed off / sent back', kinds: ['approved', 'rejected'], defaults: { email: true, webpush: true, expo: true, whatsapp: false } },
  { key: 'risk', label: 'Overdue and high risks on your tasks', kinds: ['risk'], urgent: true, defaults: { email: true, webpush: true, expo: true, whatsapp: true } },
  { key: 'nudge', label: 'Nudges from your lead', kinds: ['nudge'], defaults: { email: false, webpush: true, expo: true, whatsapp: true } },
  { key: 'automation', label: 'Messages from workspace rules', kinds: ['automation'], defaults: { email: false, webpush: true, expo: true, whatsapp: false } },
  { key: 'agent', label: 'Chief of staff suggestions (leads)', kinds: ['agent'], defaults: { email: true, webpush: true, expo: false, whatsapp: false } },
];
const BY_KIND = new Map(EVENTS.flatMap((e) => e.kinds.map((k) => [k, e])));
export const eventOf = (kind) => BY_KIND.get(kind) ?? null;
export const isUrgent = (kind) => Boolean(eventOf(kind)?.urgent) || kind === 'test';

/** Which channels this server can send on right now. */
export function channelsConfigured() {
  return { email: emailReady(), webpush: webpushReady(), expo: process.env.EXPO_PUSH !== 'false', whatsapp: whatsappReady() };
}
/** Is any outside channel configured? (Nothing to queue when none is.) */
export const anyChannel = () => {
  const c = channelsConfigured();
  return c.email || c.webpush || c.whatsapp;
};

export async function loadPrefs(client, userId) {
  const row = (await client.query('SELECT * FROM notification_prefs WHERE user_id = $1', [userId])).rows[0];
  return {
    channels: row?.channels ?? {},
    quietEnabled: row?.quiet_enabled ?? true,
    quietStart: (row?.quiet_start ?? '21:00').slice(0, 5),
    quietEnd: (row?.quiet_end ?? '07:00').slice(0, 5),
    digestEmail: row?.digest_email ?? true,
    digestWhatsapp: row?.digest_whatsapp ?? false,
    digestLastSent: row?.digest_last_sent ?? null,
  };
}

/** The effective on/off grid: defaults overlaid with the person's choices. */
export function effectiveGrid(prefs) {
  return Object.fromEntries(EVENTS.map((e) => [e.key, Object.fromEntries(CHANNELS.map((c) => [c, prefs.channels?.[e.key]?.[c] ?? e.defaults[c]]))]));
}

export function wants(prefs, kind, channel) {
  if (kind === 'test') return true;
  const e = eventOf(kind);
  if (!e) return false; // unknown kinds stay in-app only
  return prefs.channels?.[e.key]?.[channel] ?? e.defaults[channel];
}

const minutes = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};
/** Local minutes since midnight in a time zone. */
export function localMinutes(tz, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const get = (t) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return get('hour') * 60 + get('minute');
}

/** Milliseconds until quiet hours end (0 when not in quiet hours, or for urgent events). */
export function quietDelay(prefs, tz, kind, now = new Date()) {
  if (!prefs.quietEnabled || isUrgent(kind)) return 0;
  const s = minutes(prefs.quietStart);
  const e = minutes(prefs.quietEnd);
  if (s === e) return 0;
  const m = localMinutes(tz, now);
  const inQuiet = s < e ? m >= s && m < e : m >= s || m < e;
  if (!inQuiet) return 0;
  const left = (e - m + 1440) % 1440;
  return left * 60_000;
}

// System settings the super admin edits in the app. Effective value = saved in the database, else server/.env, else default.
// Secrets (SMTP password, JWT secret, database URL) are never stored here; they stay in server/.env.
import { pool } from '../db/pool.js';
import { AppError } from './errors.js';

const int = (min, max) => (v) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new AppError(422, 'bad_setting', `must be a whole number from ${min} to ${max}`);
  return n;
};
const bool = (v) => {
  if (typeof v !== 'boolean') throw new AppError(422, 'bad_setting', 'must be true or false');
  return v;
};
const oneOf = (...xs) => (v) => {
  if (!xs.includes(v)) throw new AppError(422, 'bad_setting', `must be one of: ${xs.join(', ')}`);
  return v;
};
const url = (v) => {
  const s = String(v ?? '').trim().replace(/\/+$/, '');
  if (s === '') return '';
  if (!/^https?:\/\/[^\s/]+(\/[^\s]*)?$/i.test(s)) throw new AppError(422, 'bad_setting', 'must be an address like https://team.example.com');
  return s;
};

const text = (max) => (v) => {
  const t = String(v ?? '').trim();
  if (t.length > max) throw new AppError(422, 'bad_setting', `keep it under ${max} characters`);
  return t;
};
const domains = (v) => {
  const list = (Array.isArray(v) ? v : String(v ?? '').split(/[\s,;]+/))
    .map((d) => String(d).trim().toLowerCase().replace(/^@/, ''))
    .filter(Boolean);
  for (const d of list) if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d)) throw new AppError(422, 'bad_setting', `"${d}" is not a domain like company.com`);
  return [...new Set(list)];
};
const timezone = (v) => {
  const t = String(v ?? '').trim();
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: t });
  } catch {
    throw new AppError(422, 'bad_setting', 'unknown time zone (example: Africa/Dar_es_Salaam)');
  }
  return t;
};
// Older saves used true/false for sign-in codes.
const otpLevel = (v) => (v === true ? 'everyone' : v === false ? 'off' : oneOf('off', 'admins', 'everyone')(v));

/**
 * Every editable setting: where it comes from in .env, its default, how to check a new value, and how the
 * System settings screen shows it (group, type, labels).
 */
export const SETTINGS = {
  // ---- sign-up
  registration: { env: 'REGISTRATION', def: 'open', parse: oneOf('open', 'invite'), group: 'signup', type: 'choice', options: [['invite', 'Invited only'], ['open', 'Anyone']], label: 'Who can create accounts' },
  verify_email: { env: 'VERIFY_EMAIL', def: true, parse: bool, fromEnv: (s) => s !== 'false', group: 'signup', type: 'choice', options: [[true, 'Required'], [false, 'Off']], label: 'Verify email with a code when creating an account', help: 'New people enter a 6-digit code sent to their email before they can use their account. Needs working email.' },
  signup_domains: { env: 'SIGNUP_DOMAINS', def: [], parse: domains, group: 'signup', type: 'list', label: 'Only these email domains can sign up', help: 'For example ispear.co.tz. Leave empty to allow any. Invited people are always allowed.' },
  guests_enabled: { env: 'GUESTS_ENABLED', def: true, parse: bool, fromEnv: (s) => s !== 'false', group: 'signup', type: 'choice', options: [[true, 'Allowed'], [false, 'Off']], label: 'Guests (people outside the team)', help: 'Admins and leads can invite guests who see only the plans shared with them.' },
  guest_domains: { env: 'GUEST_DOMAINS', def: [], parse: domains, group: 'signup', type: 'list', label: 'Guests only from these email domains', help: 'For example a client company. Leave empty to allow any.' },
  default_timezone: { env: 'DEFAULT_TIMEZONE', def: 'Africa/Dar_es_Salaam', parse: timezone, group: 'signup', type: 'text', label: 'Time zone for new accounts', help: 'Used when a browser does not report one. People can change their own.' },
  // ---- sign-in
  require_otp: { env: 'REQUIRE_LOGIN_OTP', def: 'off', parse: otpLevel, fromEnv: (s) => (s === 'true' ? 'everyone' : s === 'false' ? 'off' : s), group: 'signin', type: 'choice', options: [['off', 'Each person chooses'], ['admins', 'Admins'], ['everyone', 'Everyone']], label: 'Sign-in codes (OTP) required for', help: 'An emailed 6-digit code after the password. "Admins" covers workspace admins and super admins.' },
  password_min_length: { env: 'PASSWORD_MIN_LENGTH', def: 8, parse: int(8, 64), group: 'signin', type: 'int', unit: 'characters', label: 'Shortest allowed password' },
  lockout_attempts: { env: 'LOCKOUT_ATTEMPTS', def: 8, parse: int(3, 20), group: 'signin', type: 'int', unit: 'wrong passwords', label: 'Lock an account after' },
  lockout_minutes: { env: 'LOCKOUT_MINUTES', def: 15, parse: int(5, 240), group: 'signin', type: 'int', unit: 'minutes', label: 'Keep a locked account locked for' },
  session_days: { env: 'SESSION_DAYS', def: 7, parse: int(1, 90), group: 'signin', type: 'int', unit: 'days', label: 'Stay signed in for', help: 'Applies to new sign-ins.' },
  // ---- server
  public_url: { env: 'APP_URL', def: '', parse: url, group: 'server', type: 'text', label: 'Public address', help: 'Used in links inside emails (invites, password resets, notifications).' },
  maintenance: { env: 'MAINTENANCE', def: false, parse: bool, fromEnv: (s) => s === 'true', group: 'server', type: 'choice', options: [[false, 'Off'], [true, 'On']], label: 'Maintenance mode', help: 'Only super admins can sign in and use the app. Everyone else sees the message below.' },
  maintenance_message: { env: 'MAINTENANCE_MESSAGE', def: 'DominoFlow is being updated. Please try again shortly.', parse: text(300), group: 'server', type: 'text', label: 'Maintenance message' },
  announcement: { env: 'ANNOUNCEMENT', def: '', parse: text(300), group: 'server', type: 'text', label: 'Announcement for everyone', help: 'Shown as a bar at the top of the app for every signed-in person. Leave empty for none.' },
  upload_max_mb: { env: 'UPLOAD_MAX_MB', def: 10, parse: int(1, 100), group: 'server', type: 'int', unit: 'MB', label: 'Largest file people can attach' },
  audit_retention_days: { env: 'AUDIT_RETENTION_DAYS', def: 365, parse: int(30, 3650), group: 'server', type: 'int', unit: 'days', label: 'Keep sign-in and admin history for' },
};

let cache = new Map(); // key -> { value, updated_at, updated_by }
let loaded = false;

export async function loadSettings(db = pool) {
  try {
    const { rows } = await db.query('SELECT key, value, updated_at, updated_by FROM system_settings');
    cache = new Map(rows.map((r) => [r.key, { value: r.value, updatedAt: r.updated_at, updatedBy: r.updated_by }]));
    loaded = true;
  } catch {
    /* table not there yet (before migrations) */
  }
}

/** The value in effect right now (synchronous; refreshed whenever a setting is saved). */
export function setting(key) {
  const s = SETTINGS[key];
  if (!s) throw new Error(`unknown setting ${key}`);
  if (cache.has(key)) {
    try {
      return s.parse(cache.get(key).value); // old saved shapes are upgraded on read
    } catch {
      return s.def;
    }
  }
  const env = process.env[s.env];
  if (env !== undefined && env !== '') {
    try {
      return s.parse(s.fromEnv ? s.fromEnv(env) : typeof s.def === 'number' ? Number(env) : env);
    } catch {
      return s.def;
    }
  }
  return s.def;
}

/** All settings with where each value comes from (for the System settings screen). */
export function describeSettings() {
  return Object.entries(SETTINGS).map(([key, s]) => ({
    key,
    label: s.label,
    help: s.help ?? null,
    group: s.group,
    type: s.type,
    unit: s.unit ?? null,
    options: s.options ?? null,
    value: setting(key),
    source: cache.has(key) ? 'app' : process.env[s.env] ? 'env' : 'default',
    env: s.env,
    default: s.def,
    updatedAt: cache.get(key)?.updatedAt ?? null,
  }));
}

/** Save (or with `null`, clear back to .env/default) one setting. Returns the old and new values. */
export async function saveSetting(key, raw, userId, db = pool) {
  const s = SETTINGS[key];
  if (!s) throw new AppError(422, 'bad_setting', `unknown setting ${key}`);
  const before = setting(key);
  if (raw === null) {
    await db.query('DELETE FROM system_settings WHERE key = $1', [key]);
  } else {
    const value = s.parse(raw);
    await db.query(
      `INSERT INTO system_settings (key, value, updated_by, updated_at) VALUES ($1, $2, $3, now())
       ON CONFLICT (key) DO UPDATE SET value = $2, updated_by = $3, updated_at = now()`,
      [key, JSON.stringify(value), userId],
    );
  }
  await loadSettings(db);
  return { before, after: setting(key) };
}

export const settingsLoaded = () => loaded;

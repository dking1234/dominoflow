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

/** Every editable setting: where it comes from in .env, its default, and how to check a new value. */
export const SETTINGS = {
  registration: { env: 'REGISTRATION', def: 'open', parse: oneOf('open', 'invite'), group: 'security', label: 'Who can create accounts' },
  require_otp: { env: 'REQUIRE_LOGIN_OTP', def: false, parse: bool, group: 'security', label: 'Sign-in codes (OTP) required for everyone', fromEnv: (s) => s === 'true' },
  password_min_length: { env: 'PASSWORD_MIN_LENGTH', def: 8, parse: int(8, 64), group: 'security', label: 'Shortest allowed password' },
  lockout_attempts: { env: 'LOCKOUT_ATTEMPTS', def: 8, parse: int(3, 20), group: 'security', label: 'Wrong passwords before an account locks' },
  lockout_minutes: { env: 'LOCKOUT_MINUTES', def: 15, parse: int(5, 240), group: 'security', label: 'How long a locked account waits (minutes)' },
  session_days: { env: 'SESSION_DAYS', def: 7, parse: int(1, 90), group: 'security', label: 'Stay signed in for (days)' },
  public_url: { env: 'APP_URL', def: '', parse: url, group: 'server', label: 'Public address (used in email links)' },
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
  if (cache.has(key)) return cache.get(key).value;
  const env = process.env[s.env];
  if (env !== undefined && env !== '') {
    try {
      return s.fromEnv ? s.fromEnv(env) : s.parse(typeof s.def === 'number' ? Number(env) : env);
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
    group: s.group,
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

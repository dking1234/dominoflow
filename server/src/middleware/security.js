// Request-level protection: security headers, simple rate limits, sign-in lockout, and an auth event log.
import { pool } from '../db/pool.js';
import { AppError } from '../engine/errors.js';
import { setting } from '../engine/settings.js';

// ---------------------------------------------------------------- headers
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self' ws: wss:",
  "worker-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

export function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), geolocation=(), microphone=(self), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
  if (!req.path.startsWith('/api/')) res.setHeader('Content-Security-Policy', CSP);
  res.removeHeader('X-Powered-By');
  next();
}

// ---------------------------------------------------------------- rate limits (in memory, per process)
const buckets = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (b.reset < now) buckets.delete(k);
}, 60_000).unref();

/** Count one hit for `key`; throw 429 when more than `max` in `windowMs`. */
export function hit(key, max, windowMs, message = 'too many attempts; wait a few minutes and try again') {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.reset < now) {
    b = { n: 0, reset: now + windowMs };
    buckets.set(key, b);
  }
  b.n += 1;
  if (b.n > max) {
    const mins = Math.max(1, Math.ceil((b.reset - now) / 60_000));
    throw new AppError(429, 'rate_limited', `${message} (about ${mins} min)`);
  }
}
export const resetHits = (key) => buckets.delete(key);

/** Express middleware: limit by client IP (this computer itself is not limited). */
export const limitByIp = (name, max, windowMs) => (req, _res, next) => {
  if (isLocal(req) && !process.env.RATE_LIMIT_LOCAL) return next();
  try {
    hit(`${name}:${req.ip}`, max, windowMs);
    next();
  } catch (err) {
    next(err);
  }
};

// ---------------------------------------------------------------- sign-in lockout (per account)
const LOCK_AFTER = () => setting('lockout_attempts'); // wrong passwords (System settings)
const LOCK_WINDOW = () => setting('lockout_minutes') * 60_000;
const failures = new Map(); // email -> { n, until, first }

export function assertNotLocked(email) {
  const f = failures.get(email.toLowerCase());
  if (f?.until && f.until > Date.now()) {
    const mins = Math.ceil((f.until - Date.now()) / 60_000);
    throw new AppError(429, 'account_locked', `too many wrong passwords; this account is locked for ${mins} more minute${mins === 1 ? '' : 's'}. Use "Forgot password?" if you need to.`);
  }
}
/** Returns true when this failure locked the account. */
export function recordFailure(email) {
  const k = email.toLowerCase();
  const now = Date.now();
  let f = failures.get(k);
  if (!f || now - f.first > LOCK_WINDOW()) f = { n: 0, first: now, until: 0 };
  f.n += 1;
  if (f.n >= LOCK_AFTER()) {
    f.until = now + LOCK_WINDOW();
    f.n = 0;
    f.first = now;
  }
  failures.set(k, f);
  return f.until > now;
}
export const clearFailures = (email) => failures.delete(email.toLowerCase());

// ---------------------------------------------------------------- auth event log
export async function authEvent(req, kind, { userId = null, email = null } = {}) {
  try {
    await pool.query('INSERT INTO auth_events (user_id, email, kind, ip, user_agent) VALUES ($1, $2, $3, $4, $5)', [
      userId,
      email,
      kind,
      req?.ip ?? null,
      String(req?.headers?.['user-agent'] ?? '').slice(0, 300) || null,
    ]);
  } catch (err) {
    console.error('[auth] could not log event:', err.message);
  }
}

// ---------------------------------------------------------------- passwords
const COMMON = new Set(
  'password password1 password123 12345678 123456789 1234567890 qwerty123 qwertyuiop iloveyou11 11111111 00000000 abc12345 letmein1 welcome1 admin123 dominoflow test1234 passw0rd football baseball sunshine princess'.split(' '),
);
/** Throws 422 when a new password is too easy to guess. */
export function checkPassword(password, email = '') {
  const p = String(password);
  const min = setting('password_min_length');
  if (p.length < min) throw new AppError(422, 'weak_password', `use at least ${min} characters`);
  const low = p.toLowerCase();
  if (COMMON.has(low) || /^(.)\1+$/.test(p) || /^(0123456789|1234567890|abcdefgh)/i.test(p)) {
    throw new AppError(422, 'weak_password', 'that password is too common; choose something harder to guess');
  }
  const local = String(email).split('@')[0].toLowerCase();
  if (local.length >= 4 && low.includes(local)) throw new AppError(422, 'weak_password', "don't use your email name in your password");
}

/** Only this computer (not people coming in through ngrok or the network). */
export const isLocal = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.ip);

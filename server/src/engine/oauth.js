// Sign in with Google or Microsoft (OpenID Connect, authorization code + PKCE).
// Turned on by putting the app's client id and secret in server/.env:
//   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET
//   MICROSOFT_CLIENT_ID, MICROSOFT_CLIENT_SECRET, MICROSOFT_TENANT (default "common": work, school and personal accounts)
// The redirect URL to register with the provider is  <APP_URL>/api/v1/auth/oauth/<provider>/callback
import crypto from 'node:crypto';
import { AppError } from './errors.js';
import { appUrl } from '../notify/dispatch.js';

const MS_CONSUMER_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad';

const PROVIDERS = {
  google: {
    label: 'Google',
    id: () => process.env.GOOGLE_CLIENT_ID,
    secret: () => process.env.GOOGLE_CLIENT_SECRET,
    authorize: () => 'https://accounts.google.com/o/oauth2/v2/auth',
    token: () => 'https://oauth2.googleapis.com/token',
    extra: { prompt: 'select_account' },
  },
  microsoft: {
    label: 'Microsoft',
    id: () => process.env.MICROSOFT_CLIENT_ID,
    secret: () => process.env.MICROSOFT_CLIENT_SECRET,
    authorize: () => `https://login.microsoftonline.com/${process.env.MICROSOFT_TENANT || 'common'}/oauth2/v2.0/authorize`,
    token: () => `https://login.microsoftonline.com/${process.env.MICROSOFT_TENANT || 'common'}/oauth2/v2.0/token`,
    extra: { prompt: 'select_account' },
  },
};

export const oauthProviders = () =>
  Object.entries(PROVIDERS)
    .filter(([, p]) => p.id() && p.secret())
    .map(([key, p]) => ({ id: key, label: p.label }));

export function provider(name) {
  const p = PROVIDERS[name];
  if (!p) throw new AppError(404, 'not_found', 'unknown sign-in provider');
  if (!p.id() || !p.secret()) throw new AppError(400, 'oauth_off', `${p.label} sign-in is not set up on this server`);
  return p;
}

export const callbackUrl = (name) => `${appUrl()}/api/v1/auth/oauth/${name}/callback`;

// Short-lived in-memory stores: pending sign-ins (state → details) and finished ones waiting to be picked up.
const pending = new Map();
const results = new Map();
const sweep = () => {
  const now = Date.now();
  for (const m of [pending, results]) for (const [k, v] of m) if (v.exp < now) m.delete(k);
};
const rand = (n = 32) => crypto.randomBytes(n).toString('base64url');

/** Start: the provider URL to send the person to, plus (desktop app) a poll id to collect the result with. */
export function begin(name, { invite = null, linkUserId = null, desktop = false, deviceToken = null, timezone = null } = {}) {
  sweep();
  const p = provider(name);
  const state = rand();
  const verifier = rand(48);
  const nonce = rand(16);
  const poll = desktop ? rand() : null;
  pending.set(state, { provider: name, verifier, nonce, invite, linkUserId, poll, deviceToken, timezone, exp: Date.now() + 10 * 60_000 });
  const q = new URLSearchParams({
    client_id: p.id(),
    redirect_uri: callbackUrl(name),
    response_type: 'code',
    scope: 'openid email profile',
    state,
    nonce,
    code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    ...p.extra,
  });
  return { url: `${p.authorize()}?${q}`, poll };
}

/** Take the pending sign-in for a state (once). */
export function takeState(state) {
  sweep();
  const s = pending.get(String(state ?? ''));
  if (!s) throw new AppError(400, 'oauth_state', 'this sign-in link expired or was already used; try again');
  pending.delete(String(state));
  return s;
}

const decodeJwt = (jwt) => {
  try {
    return JSON.parse(Buffer.from(String(jwt).split('.')[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
};

/** Swap the code for the person's identity. The id token comes straight from the provider over TLS (OIDC code flow). */
export async function identify(name, code, st) {
  const p = provider(name);
  let res;
  try {
    res = await fetch(p.token(), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({ client_id: p.id(), client_secret: p.secret(), code: String(code), code_verifier: st.verifier, grant_type: 'authorization_code', redirect_uri: callbackUrl(name) }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    throw new AppError(502, 'oauth_unreachable', `could not reach ${p.label}: ${err.cause?.code || err.message}`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.id_token) throw new AppError(502, 'oauth_failed', `${p.label} sign-in failed: ${data.error_description || data.error || `HTTP ${res.status}`}`);
  const c = decodeJwt(data.id_token);
  if (!c?.sub) throw new AppError(502, 'oauth_failed', `${p.label} sent no account id`);
  if (c.aud !== p.id() && !(Array.isArray(c.aud) && c.aud.includes(p.id()))) throw new AppError(502, 'oauth_failed', 'the sign-in was meant for another app');
  if (c.nonce !== st.nonce) throw new AppError(400, 'oauth_failed', 'the sign-in could not be matched; try again');
  if (c.exp && c.exp * 1000 < Date.now() - 60_000) throw new AppError(400, 'oauth_failed', 'the sign-in expired; try again');
  if (name === 'google') {
    return { provider: name, subject: c.sub, email: c.email ?? null, emailVerified: c.email_verified === true || c.email_verified === 'true', name: c.name || c.given_name || null };
  }
  // Microsoft: the email claim is only trusted for personal accounts or when Microsoft says the domain owner verified it.
  const email = c.email || (c.preferred_username?.includes('@') ? c.preferred_username : null);
  const verified = c.tid === MS_CONSUMER_TENANT || c.xms_edov === true || c.xms_edov === 'true' || c.xms_edov === 1;
  return { provider: name, subject: `${c.tid ?? 'x'}:${c.oid ?? c.sub}`, email, emailVerified: Boolean(email && verified), name: c.name || null };
}

/** Keep a finished sign-in for the page (one-time code) or the desktop app (poll id) to collect. */
export function stash(result, poll = null) {
  sweep();
  const code = poll ?? rand();
  results.set(code, { result, exp: Date.now() + 5 * 60_000 });
  return code;
}
export function collect(code) {
  sweep();
  const r = results.get(String(code ?? ''));
  if (!r) return null;
  results.delete(String(code));
  return r.result;
}
export const label = (name) => PROVIDERS[name]?.label ?? name;

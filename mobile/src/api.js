// API client for the DominoFlow server. The server URL and token live in SecureStore.
import * as SecureStore from 'expo-secure-store';

const KEYS = { server: 'dominoflow.server', token: 'dominoflow.token' };
let session = { server: null, token: null };

export class ApiError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Accepts "192.168.1.20", "192.168.1.20:4000" or a full URL. */
export function normalizeServer(input) {
  let s = String(input || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  // React Native's URL implementation is partial, so parse by hand.
  const m = /^(?:(https?):\/\/)?([^/:]+)(?::(\d+))?/i.exec(s);
  if (!m) return '';
  const scheme = (m[1] || 'http').toLowerCase();
  const port = m[3] || (scheme === 'http' ? '4000' : '');
  return `${scheme}://${m[2]}${port ? `:${port}` : ''}`;
}

export async function loadSession() {
  const [server, token] = await Promise.all([SecureStore.getItemAsync(KEYS.server), SecureStore.getItemAsync(KEYS.token)]);
  session = { server, token };
  return session;
}

export async function saveSession(next) {
  session = { ...session, ...next };
  await Promise.all([
    session.server ? SecureStore.setItemAsync(KEYS.server, session.server) : SecureStore.deleteItemAsync(KEYS.server),
    session.token ? SecureStore.setItemAsync(KEYS.token, session.token) : SecureStore.deleteItemAsync(KEYS.token),
  ]);
}

export const signOut = () => saveSession({ token: null });

export async function api(path, { method = 'GET', body, server = session.server, timeoutMs = 15000 } = {}) {
  if (!server) throw new ApiError(0, 'Set the server address first.');
  let res;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    res = await fetch(`${server}/api/v1${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(session.token ? { authorization: `Bearer ${session.token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: abort.signal,
    });
  } catch {
    throw new ApiError(
      0,
      `Cannot reach ${server}. Check the phone is on the same Wi-Fi as the computer running "npm run dev", and that Windows Firewall allows port 4000.`,
    );
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401) await signOut();
    throw new ApiError(res.status, data?.message || `Request failed (${res.status})`, data?.code);
  }
  return data;
}

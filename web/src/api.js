const TOKEN_KEY = 'dominoflow.token';

export const auth = {
  get token() {
    try {
      return localStorage.getItem(TOKEN_KEY);
    } catch {
      return null;
    }
  },
  set(token) {
    try {
      if (token) localStorage.setItem(TOKEN_KEY, token);
      else localStorage.removeItem(TOKEN_KEY);
    } catch {
      /* storage unavailable */
    }
  },
};

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.message || `request failed (${status})`);
    this.status = status;
    this.code = body?.code;
    this.details = body?.details;
  }
}

export async function api(path, { method = 'GET', body, token = auth.token } = {}) {
  let res;
  try {
    res = await fetch(`/api/v1${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, { code: 'offline', message: 'No connection to DominoFlow. Check your network or that the server is running.' });
  }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok && !data && res.status >= 500) {
    throw new ApiError(res.status, {
      message: 'Cannot reach the API. Check the terminal running npm run dev: the server or database is not up.',
    });
  }
  if (!res.ok) {
    // Maintenance mode: back to the sign-in screen, which shows the message.
    if (res.status === 503 && data?.code === 'maintenance' && auth.token && token === auth.token) {
      auth.set(null);
      window.location.reload();
    }
    if (res.status === 401 && auth.token && token === auth.token) {
      auth.set(null);
      try {
        if (data?.code === 'session_ended') sessionStorage.setItem('df.signedOut', data.message);
      } catch {
        /* storage unavailable */
      }
      window.location.reload();
    }
    throw new ApiError(res.status, data);
  }
  return data;
}

/** Upload a file as the raw request body (name and type travel in headers). */
export async function uploadFile(path, file) {
  let res;
  try {
    res = await fetch(`/api/v1${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        'x-filename': encodeURIComponent(file.name),
        'x-content-type': file.type || 'application/octet-stream',
        ...(auth.token ? { authorization: `Bearer ${auth.token}` } : {}),
      },
      body: file,
    });
  } catch {
    throw new ApiError(0, { code: 'offline', message: 'Upload failed: no connection.' });
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data ?? { message: res.status === 413 ? 'That file is too large.' : 'Upload failed.' });
  return data;
}

/** Fetch a protected file (attachments need the auth header, so plain links won't do). */
export async function fetchBlob(path) {
  const res = await fetch(`/api/v1${path}`, { headers: auth.token ? { authorization: `Bearer ${auth.token}` } : {} });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new ApiError(res.status, data ?? { message: 'Could not open the file.' });
  }
  return res.blob();
}

import { useEffect, useState } from 'react';
import { api, auth } from '../api.js';
import { Close, Shield } from './Icons.jsx';
import PasswordInput, { StrengthBar } from './PasswordInput.jsx';

const when = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : null);

// Password & security: change the password, and turn on sign-in codes by email (two-step sign-in).
export default function SecurityModal({ user, onClose, onSaved, notify }) {
  return (
    <div className="modal-overlay" onMouseDown={onClose}>
      <div className="modal panel stack profile" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>Password &amp; security</h3>
          <button type="button" className="icon-btn ghost" onClick={onClose} title="Close">
            <Close size={16} />
          </button>
        </div>
        <ChangePassword user={user} onSaved={onSaved} notify={notify} />
        <SignInCodes user={user} onSaved={onSaved} notify={notify} />
        <Sessions notify={notify} />
      </div>
    </div>
  );
}

export function ChangePassword({ user, onSaved, notify }) {
  const [f, setF] = useState({ current: '', password: '', confirm: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k) => (e) => {
    setF({ ...f, [k]: e.target.value });
    setError('');
  };
  const save = async (e) => {
    e.preventDefault();
    if (f.password !== f.confirm) return setError('The two new passwords are different');
    setBusy(true);
    try {
      const r = await api('/auth/password', { method: 'POST', body: { current: f.current, password: f.password } });
      if (r.token) auth.set(r.token); // this device stays signed in; others are signed out
      setF({ current: '', password: '', confirm: '' });
      onSaved({ passwordChangedAt: new Date().toISOString() });
      notify('Password changed. Other devices were signed out, and we emailed you a confirmation.', 'success');
    } catch (err) {
      setError(err.details?.[0]?.message ?? err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="sec-block stack" onSubmit={save}>
      <h4>Change password</h4>
      <p className="muted small" style={{ margin: 0 }}>
        {user.passwordChangedAt ? `Last changed ${when(user.passwordChangedAt)}.` : 'Use at least 8 characters; longer is stronger.'}
      </p>
      <PasswordInput placeholder="Current password" value={f.current} onChange={set('current')} autoComplete="current-password" required />
      <PasswordInput placeholder="New password (8+ characters)" value={f.password} onChange={set('password')} autoComplete="new-password" minLength={8} required />
      <StrengthBar password={f.password} />
      <PasswordInput placeholder="Type the new password again" value={f.confirm} onChange={set('confirm')} autoComplete="new-password" minLength={8} required />
      {error && <div className="error">{error}</div>}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="primary-btn" disabled={busy || !f.current || f.password.length < 8}>
          {busy ? 'Saving…' : 'Change password'}
        </button>
      </div>
    </form>
  );
}

export function SignInCodes({ user, onSaved, notify }) {
  const [step, setStep] = useState(null); // null | { challenge, email } | 'disable'
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (fn) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (err) {
      setError(err.details?.[0]?.message ?? err.message);
    } finally {
      setBusy(false);
    }
  };
  const start = () => run(async () => setStep(await api('/auth/otp/setup', { method: 'POST' })));
  const enable = (e) => {
    e.preventDefault();
    run(async () => {
      await api('/auth/otp/enable', { method: 'POST', body: { challenge: step.challenge, code } });
      onSaved({ otpEnabled: true });
      setStep(null);
      setCode('');
      notify('Sign-in codes are on. Next time you sign in we will email you a code.', 'success');
    });
  };
  const disable = (e) => {
    e.preventDefault();
    run(async () => {
      await api('/auth/otp/disable', { method: 'POST', body: { password } });
      onSaved({ otpEnabled: false });
      setStep(null);
      setPassword('');
      notify('Sign-in codes are off', 'info');
    });
  };
  return (
    <div className="sec-block stack">
      <h4>
        <Shield size={16} /> Sign-in codes (OTP) <span className={user.otpEnabled ? 'badge-on' : 'badge-off'}>{user.otpEnabled ? 'On' : 'Off'}</span>
      </h4>
      <p className="muted small" style={{ margin: 0 }}>
        After your password, we email a 6-digit code to {user.email}. Someone who learns your password still can't sign in without your email.
      </p>
      {!step && !user.otpEnabled && (
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="primary-btn" onClick={start} disabled={busy}>
            {busy ? 'Sending code…' : 'Turn on'}
          </button>
        </div>
      )}
      {step && step !== 'disable' && (
        <form className="stack" onSubmit={enable}>
          <span className="small">Enter the code we sent to <b>{step.email}</b>:</span>
          <input
            className="otp-input"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="••••••"
            autoFocus
            aria-label="6-digit code"
          />
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="chip-btn" onClick={() => setStep(null)}>
              Cancel
            </button>
            <button className="primary-btn" disabled={busy || code.length !== 6}>
              Confirm
            </button>
          </div>
        </form>
      )}
      {!step && user.otpEnabled && (
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="chip-btn" onClick={() => setStep('disable')}>
            Turn off
          </button>
        </div>
      )}
      {step === 'disable' && (
        <form className="stack" onSubmit={disable}>
          <PasswordInput placeholder="Your password, to turn codes off" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" autoFocus required />
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="chip-btn" onClick={() => setStep(null)}>
              Cancel
            </button>
            <button className="primary-btn" disabled={busy || !password}>
              Turn off
            </button>
          </div>
        </form>
      )}
      {error && <div className="error">{error}</div>}
    </div>
  );
}

const EVENT = {
  login_ok: 'Signed in',
  login_failed: 'Wrong password',
  login_locked: 'Locked after wrong passwords',
  otp_sent: 'Sign-in code sent',
  otp_failed: 'Wrong sign-in code',
  password_changed: 'Password changed',
  password_reset: 'Password reset by email link',
  signed_out_everywhere: 'Signed out other devices',
  otp_on: 'Sign-in codes turned on',
  otp_off: 'Sign-in codes turned off',
};
const BAD = new Set(['login_failed', 'login_locked', 'otp_failed']);

/** Rough device name from the browser's user agent. */
function device(ua = '') {
  if (!ua) return 'Unknown device';
  const app = /Electron\//.test(ua) ? 'Desktop app' : /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${app} on ${os}` : app;
}

export function Sessions({ notify, showSignOut = true }) {
  const [events, setEvents] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = () => api('/auth/security/events').then((r) => setEvents(r.events)).catch(() => setEvents([]));
  useEffect(() => {
    load();
  }, []);
  const signOutOthers = async () => {
    setBusy(true);
    try {
      const r = await api('/auth/logout-all', { method: 'POST' });
      auth.set(r.token);
      notify('Signed out of every other device and browser', 'success');
      load();
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="sec-block stack">
      <h4>Recent sign-in activity</h4>
      <p className="muted small" style={{ margin: 0 }}>
        Something you don't recognise? Change your password and sign out other devices.
      </p>
      {events === null ? (
        <span className="muted small">Loading…</span>
      ) : events.length === 0 ? (
        <span className="muted small">Nothing yet.</span>
      ) : (
        <ul className="sec-events">
          {events.slice(0, 8).map((e, i) => (
            <li key={i} className={BAD.has(e.kind) ? 'bad' : ''}>
              <b>{EVENT[e.kind] ?? e.kind}</b>
              <span className="muted small">
                {new Date(e.created_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })} · {device(e.user_agent)}
                {e.ip ? ` · ${e.ip.replace(/^::ffff:/, '')}` : ''}
              </span>
            </li>
          ))}
        </ul>
      )}
      {showSignOut && <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button type="button" className="chip-btn" onClick={signOutOthers} disabled={busy}>
          {busy ? 'Signing out…' : 'Sign out other devices'}
        </button>
      </div>}
    </div>
  );
}

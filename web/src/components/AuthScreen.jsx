import { useEffect, useState } from 'react';
import { api } from '../api.js';
import DominoTile from './DominoTile.jsx';
import PasswordInput, { StrengthBar } from './PasswordInput.jsx';

// Trusted-device tokens per email ("don't ask for a code on this device for 30 days").
const TRUST_KEY = 'df.trusted';
const trusted = () => {
  try {
    return JSON.parse(localStorage.getItem(TRUST_KEY) || '{}');
  } catch {
    return {};
  }
};
const saveTrust = (email, token) => {
  try {
    localStorage.setItem(TRUST_KEY, JSON.stringify({ ...trusted(), [email.toLowerCase()]: token }));
  } catch {
    /* storage unavailable */
  }
};
const flash = (msg) => {
  try {
    sessionStorage.setItem('df.flash', msg);
  } catch {
    /* storage unavailable */
  }
};

export default function AuthScreen({ onAuth }) {
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ name: '', email: '', password: '', orgName: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // Invite links look like /?invite=TOKEN (Phase 3).
  const [inviteToken] = useState(() => new URLSearchParams(window.location.search).get('invite'));
  const [invite, setInvite] = useState(null);
  // Password reset links look like /?reset=TOKEN.
  const [resetToken] = useState(() => new URLSearchParams(window.location.search).get('reset'));
  const [info, setInfo] = useState(() => {
    try {
      const m = sessionStorage.getItem('df.signedOut');
      sessionStorage.removeItem('df.signedOut');
      return m ? m[0].toUpperCase() + m.slice(1) + '.' : '';
    } catch {
      return '';
    }
  });
  // Invite-only servers hide "Create account" unless you came from an invite link.
  const [signup, setSignup] = useState('open');
  const [maintenance, setMaintenance] = useState(null);
  const [providers, setProviders] = useState([]);
  const [waitingFor, setWaitingFor] = useState(null); // desktop app: provider name while the browser sign-in is open
  useEffect(() => {
    api('/auth/config')
      .then((c) => {
        setSignup(c.signup);
        setMaintenance(c.maintenance);
        setProviders(c.oauth ?? []);
      })
      .catch(() => {});
  }, []);
  const canSignUp = signup === 'open' || Boolean(inviteToken);
  // Two-step sign-in: the server emailed a 6-digit code.
  const [otp, setOtp] = useState(null); // { challenge, email }
  const [code, setCode] = useState('');
  const [trust, setTrust] = useState(false);
  const [useBackup, setUseBackup] = useState(false);
  const [wait, setWait] = useState(0);
  useEffect(() => {
    if (wait <= 0) return undefined;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);
  useEffect(() => {
    if (resetToken) setMode('reset');
  }, [resetToken]);
  useEffect(() => {
    if (!inviteToken) return;
    api(`/auth/invites/${encodeURIComponent(inviteToken)}`)
      .then((i) => {
        setInvite(i);
        setMode('register'); // already have an account? switch to Sign in and the invite is accepted after
        setForm((f) => ({ ...f, email: i.email }));
      })
      .catch((err) => setError(err.message));
  }, [inviteToken]);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setInfo('');
    try {
      if (mode === 'forgot') {
        const r = await api('/auth/forgot', { method: 'POST', body: { email: form.email } });
        setInfo(r.message);
        return;
      }
      if (mode === 'reset') {
        if (form.password !== form.confirm) throw new Error('the two passwords are different');
        const r = await api('/auth/reset', { method: 'POST', body: { token: resetToken, password: form.password } });
        window.history.replaceState(null, '', window.location.pathname);
        onAuth(r.token, r.user, r.workspaces);
        return;
      }
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const body =
        mode === 'login'
          ? { email: form.email, password: form.password, deviceToken: trusted()[form.email.toLowerCase()] ?? null }
          : invite
            ? { name: form.name, email: form.email, password: form.password, inviteToken, timezone }
            : { name: form.name, email: form.email, password: form.password, orgName: form.orgName || undefined, timezone };
      let r = await api(`/auth/${mode}`, { method: 'POST', body });
      if (r.otpRequired || r.verifyRequired) {
        // verify = confirm the email (new account); otp = two-step sign-in. Remember where we came from for invites.
        setOtp({ challenge: r.challenge, email: r.email, purpose: r.verifyRequired ? 'verify' : 'login', from: mode });
        setCode('');
        setWait(30);
        setMode('otp');
        return;
      }
      await finish(r, mode);
    } catch (err) {
      setError(err.details?.[0]?.message ? `${err.details[0].path?.join('.')}: ${err.details[0].message}` : err.message);
    } finally {
      setBusy(false);
    }
  }

  async function finish(r0, from) {
    let r = r0;
    if (r.deviceToken) saveTrust(form.email, r.deviceToken);
    if (r.welcomeBack === 'deletion_cancelled') flash('Welcome back! Your account deletion was cancelled.');
    else if (r.welcomeBack === 'reactivated') flash('Welcome back! Your account is active again.');
    if (r.backupCodesLeft != null) flash(`Signed in with a backup code. ${r.backupCodesLeft} left${r.backupCodesLeft <= 2 ? ': make a new set in Settings → Password & security' : ''}.`);
    // An existing account signing in from an invite link joins that workspace now (sign-up joins on the server).
    if (invite && from !== 'register') {
      r = await api(`/auth/invites/${encodeURIComponent(inviteToken)}/accept`, { method: 'POST', token: r.token });
    }
    if (inviteToken) window.history.replaceState(null, '', window.location.pathname);
    onAuth(r.token, r.user, r.workspaces);
  }

  async function submitCode(e) {
    e?.preventDefault();
    if (useBackup ? code.replace(/[^a-z0-9]/gi, '').length !== 10 : !/^\d{6}$/.test(code)) return setError(useBackup ? 'A backup code looks like abcde-12345' : 'Enter the 6-digit code from the email');
    setBusy(true);
    setError('');
    try {
      if (useBackup) {
        await finish(await api('/auth/login/backup', { method: 'POST', body: { challenge: otp.challenge, code } }), otp.from);
        return;
      }
      const path = otp.purpose === 'verify' ? '/auth/verify' : '/auth/login/otp';
      await finish(await api(path, { method: 'POST', body: { challenge: otp.challenge, code, ...(otp.purpose === 'login' && trust ? { trust: true } : {}) } }), otp.from);
    } catch (err) {
      setError(err.message);
      if (['otp_invalid', 'otp_locked'].includes(err.code)) setTimeout(() => backToLogin(), 2500);
    } finally {
      setBusy(false);
    }
  }

  async function resend() {
    setError('');
    try {
      await api('/auth/login/otp/resend', { method: 'POST', body: { challenge: otp.challenge } });
      setInfo(`A new code is on its way to ${otp.email}.`);
      setWait(30);
    } catch (err) {
      setError(err.message);
    }
  }

  // ---- Google / Microsoft
  async function oauthResult(r) {
    if (r.otpRequired) {
      setOtp({ challenge: r.challenge, email: r.email, purpose: 'login', from: 'oauth' });
      setCode('');
      setWait(30);
      setMode('otp');
      return;
    }
    let saved = null;
    try {
      saved = sessionStorage.getItem('df.oauthInvite');
      sessionStorage.removeItem('df.oauthInvite');
    } catch {
      /* storage unavailable */
    }
    if (r.created) flash(`Welcome! Your account was created with ${r.via}.`);
    if (saved && !r.created) {
      try {
        const j = await api(`/auth/invites/${encodeURIComponent(saved)}/accept`, { method: 'POST', token: r.token });
        return onAuth(j.token, j.user, j.workspaces);
      } catch {
        /* invite not usable: just sign in */
      }
    }
    onAuth(r.token, r.user, r.workspaces);
  }
  async function startOauth(p) {
    setError('');
    setBusy(true);
    const desktop = Boolean(window.dfDesktop);
    try {
      const deviceToken = Object.values(trusted())[0] ?? null;
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const r = await api(`/auth/oauth/${p.id}/begin`, { method: 'POST', body: { invite: inviteToken || null, desktop, deviceToken, timezone: tz } });
      try {
        if (inviteToken) sessionStorage.setItem('df.oauthInvite', inviteToken);
      } catch {
        /* storage unavailable */
      }
      if (!desktop) {
        window.location.assign(r.url);
        return;
      }
      // Desktop app: Google and Microsoft sign in in the normal browser; this window waits for the result.
      window.open(r.url, '_blank');
      setWaitingFor(p.label);
      const until = Date.now() + 10 * 60_000;
      while (Date.now() < until) {
        await new Promise((ok) => setTimeout(ok, 2000));
        const res = await api('/auth/oauth/finish', { method: 'POST', body: { code: r.poll } });
        if (!res.pending) {
          setWaitingFor(null);
          await oauthResult(res);
          return;
        }
        if (!window.__dfOauthWaiting) break;
      }
      setWaitingFor(null);
    } catch (err) {
      setWaitingFor(null);
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    window.__dfOauthWaiting = Boolean(waitingFor);
  }, [waitingFor]);
  // Back from Google / Microsoft in the browser: the page address carries a one-time code.
  useEffect(() => {
    const m = /^#oauth=([\w-]+)$/.exec(window.location.hash);
    if (!m) return;
    window.history.replaceState(null, '', window.location.pathname);
    setBusy(true);
    api('/auth/oauth/finish', { method: 'POST', body: { code: m[1] } })
      .then((r) => (r.pending ? setError('That sign-in link expired; try again.') : oauthResult(r)))
      .catch((err) => setError(err.message))
      .finally(() => setBusy(false));
  }, []);

  function backToLogin() {
    setOtp(null);
    setCode('');
    setMode('login');
    setInfo('');
  }

  return (
    <div className="auth">
      <div className="auth-card">
        <div className="brand-lg">
          <DominoTile top={2} topDone={2} bottom={5} state="fallen" size="sm" />
          <div>
            <h1>DominoFlow</h1>
            <p className="muted">Push the domino that knocks down the most.</p>
          </div>
        </div>
        {maintenance && <div className="error">{maintenance}</div>}
        {invite && (
          <div className="invite-banner">
            {invite.invitedBy ?? 'Someone'} invited you to <b>{invite.orgName}</b> as {invite.role}
            {invite.teamName ? <> in the <b>{invite.teamName}</b> team</> : null}.{' '}
            {mode === 'register' ? 'Create your account to join, or sign in if you already have one.' : 'Sign in to join.'}
          </div>
        )}
        {mode === 'otp' && otp && (
          <form onSubmit={submitCode} className="stack">
            <h3 style={{ margin: 0 }}>{otp.purpose === 'verify' ? 'Confirm your email' : 'Check your email'}</h3>
            <p className="muted small" style={{ margin: 0 }}>
              {otp.purpose === 'verify' ? 'To finish creating your account, enter' : 'We sent'} the 6-digit code {otp.purpose === 'verify' ? 'we sent' : ''} to <b>{otp.email}</b>. It works for 10 minutes. Not there? Check spam.
            </p>
            {useBackup ? (
              <input
                className="otp-input"
                style={{ letterSpacing: 4 }}
                value={code}
                onChange={(e) => {
                  setCode(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 11));
                  setError('');
                }}
                placeholder="abcde-12345"
                autoFocus
                aria-label="Backup code"
              />
            ) : (
              <input
                className="otp-input"
                value={code}
                onChange={(e) => {
                  const v = e.target.value.replace(/\D/g, '').slice(0, 6);
                  setCode(v);
                  setError('');
                }}
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="••••••"
                autoFocus
                aria-label="6-digit code"
              />
            )}
            {otp.purpose === 'login' && !useBackup && (
              <label className="check-row small">
                <input type="checkbox" checked={trust} onChange={(e) => setTrust(e.target.checked)} style={{ width: 'auto' }} />
                Don't ask for a code on this device for 30 days
              </label>
            )}
            {error && <div className="error">{error}</div>}
            {info && <div className="invite-banner">{info}</div>}
            <button className="primary" disabled={busy || (useBackup ? code.length < 10 : code.length !== 6)}>
              {busy ? 'Checking…' : otp.purpose === 'verify' ? 'Confirm and continue' : 'Verify and sign in'}
            </button>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <button type="button" className="link-btn" onClick={backToLogin}>
                ← Back
              </button>
              {!useBackup && (
                <button type="button" className="link-btn" onClick={resend} disabled={wait > 0}>
                  {wait > 0 ? `Send a new code in ${wait}s` : 'Send a new code'}
                </button>
              )}
            </div>
            {otp.purpose === 'login' && (
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  setUseBackup((b) => !b);
                  setCode('');
                  setError('');
                }}
              >
                {useBackup ? 'Use the emailed code instead' : "Can't get the email? Use a backup code"}
              </button>
            )}
          </form>
        )}
        {(mode === 'forgot' || mode === 'reset') && (
          <form onSubmit={submit} className="stack">
            <h3 style={{ margin: 0 }}>{mode === 'forgot' ? 'Forgot your password?' : 'Choose a new password'}</h3>
            {mode === 'forgot' ? (
              <>
                <p className="muted small">Enter your email and we will send you a link to choose a new password.</p>
                <input type="email" placeholder="Email" value={form.email} onChange={set('email')} required />
              </>
            ) : (
              <>
                <PasswordInput placeholder="New password (8+ characters)" value={form.password} onChange={set('password')} minLength={8} autoComplete="new-password" required />
                <StrengthBar password={form.password} />
                <PasswordInput placeholder="Type it again" value={form.confirm ?? ''} onChange={set('confirm')} minLength={8} autoComplete="new-password" required />
              </>
            )}
            {error && <div className="error">{error}</div>}
            {info && <div className="invite-banner">{info}</div>}
            <button className="primary" disabled={busy}>
              {busy ? 'Please wait…' : mode === 'forgot' ? 'Send reset link' : 'Save and sign in'}
            </button>
            <button type="button" className="link-btn" onClick={() => { setMode('login'); setError(''); setInfo(''); }}>
              ← Back to sign in
            </button>
          </form>
        )}
        {mode !== 'forgot' && mode !== 'reset' && mode !== 'otp' && (<>
        {canSignUp ? (
          <div className="tabs">
            <button className={mode === 'login' ? 'on' : ''} onClick={() => setMode('login')} type="button">
              Sign in
            </button>
            <button className={mode === 'register' ? 'on' : ''} onClick={() => setMode('register')} type="button">
              Create account
            </button>
          </div>
        ) : (
          <p className="muted small" style={{ margin: 0 }}>Sign in with your account. New here? Ask your admin to invite your email.</p>
        )}
        {info && mode === 'login' && <div className="invite-banner">{info}</div>}
        <form onSubmit={submit} className="stack">
          {mode === 'register' && (
            <>
              <input placeholder="Your name" value={form.name} onChange={set('name')} required />
              {!invite && (
                <input
                  placeholder="Team workspace name (optional)"
                  title="You always get a private personal workspace. Name a team workspace here to set one up too."
                  value={form.orgName}
                  onChange={set('orgName')}
                />
              )}
            </>
          )}
          <input type="email" placeholder="Email" value={form.email} onChange={set('email')} required readOnly={Boolean(invite && mode === 'register')} />
          <PasswordInput
            placeholder={mode === 'login' ? 'Password' : 'Password (8+ characters)'}
            value={form.password}
            onChange={set('password')}
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            required
          />
          {mode === 'register' && <StrengthBar password={form.password} />}
          {error && <div className="error">{error}</div>}
          <button className="primary" disabled={busy}>
            {busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}
          </button>
          {mode === 'login' && (
            <button type="button" className="link-btn" onClick={() => { setMode('forgot'); setError(''); }}>
              Forgot password?
            </button>
          )}
        </form>
        {providers.length > 0 && (
          <div className="oauth-box">
            <div className="oauth-or">
              <span>or</span>
            </div>
            {waitingFor ? (
              <div className="invite-banner">
                Finish signing in with {waitingFor} in your browser. This window continues by itself.{' '}
                <button type="button" className="link-btn" onClick={() => setWaitingFor(null)}>
                  Cancel
                </button>
              </div>
            ) : (
              providers.map((p) => (
                <button key={p.id} type="button" className="oauth-btn" disabled={busy} onClick={() => startOauth(p)}>
                  <OauthLogo id={p.id} /> Continue with {p.label}
                </button>
              ))
            )}
          </div>
        )}
        </>)}
      </div>
    </div>
  );
}

function OauthLogo({ id }) {
  if (id === 'google')
    return (
      <svg width="16" height="16" viewBox="0 0 48 48" aria-hidden="true">
        <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
        <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
        <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
        <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
      </svg>
    );
  return (
    <svg width="15" height="15" viewBox="0 0 23 23" aria-hidden="true">
      <path fill="#f35325" d="M1 1h10v10H1z" />
      <path fill="#81bc06" d="M12 1h10v10H12z" />
      <path fill="#05a6f0" d="M1 12h10v10H1z" />
      <path fill="#ffba08" d="M12 12h10v10H12z" />
    </svg>
  );
}

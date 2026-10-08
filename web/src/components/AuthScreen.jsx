import { useEffect, useState } from 'react';
import { api } from '../api.js';
import DominoTile from './DominoTile.jsx';

export default function AuthScreen({ onAuth }) {
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ name: '', email: '', password: '', orgName: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // Invite links look like /?invite=TOKEN (Phase 3).
  const [inviteToken] = useState(() => new URLSearchParams(window.location.search).get('invite'));
  const [invite, setInvite] = useState(null);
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
    try {
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const body =
        mode === 'login'
          ? { email: form.email, password: form.password }
          : invite
            ? { name: form.name, email: form.email, password: form.password, inviteToken, timezone }
            : { name: form.name, email: form.email, password: form.password, orgName: form.orgName || undefined, timezone };
      let r = await api(`/auth/${mode}`, { method: 'POST', body });
      if (invite && mode === 'login') {
        // An existing account signing in from an invite link joins that workspace now.
        r = await api(`/auth/invites/${encodeURIComponent(inviteToken)}/accept`, {
          method: 'POST',
          token: r.token,
        });
      }
      if (inviteToken) window.history.replaceState(null, '', window.location.pathname);
      onAuth(r.token, r.user, r.workspaces);
    } catch (err) {
      setError(err.details?.[0]?.message ? `${err.details[0].path?.join('.')}: ${err.details[0].message}` : err.message);
    } finally {
      setBusy(false);
    }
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
        {invite && (
          <div className="invite-banner">
            {invite.invitedBy ?? 'Someone'} invited you to <b>{invite.orgName}</b> as {invite.role}
            {invite.teamName ? <> in the <b>{invite.teamName}</b> team</> : null}.{' '}
            {mode === 'register' ? 'Create your account to join, or sign in if you already have one.' : 'Sign in to join.'}
          </div>
        )}
        <div className="tabs">
          <button className={mode === 'login' ? 'on' : ''} onClick={() => setMode('login')} type="button">
            Sign in
          </button>
          <button className={mode === 'register' ? 'on' : ''} onClick={() => setMode('register')} type="button">
            Create account
          </button>
        </div>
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
          <input type="password" placeholder="Password (8+ characters)" value={form.password} onChange={set('password')} required />
          {error && <div className="error">{error}</div>}
          <button className="primary" disabled={busy}>
            {busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}
          </button>
        </form>
        <p className="muted small">Demo: demo@dominoflow.local / domino123 (after <code>npm run db:seed</code>)</p>
      </div>
    </div>
  );
}

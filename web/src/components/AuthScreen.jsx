import { useState } from 'react';
import { api } from '../api.js';
import DominoTile from './DominoTile.jsx';

export default function AuthScreen({ onAuth }) {
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ name: '', email: '', password: '', orgName: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const body =
        mode === 'login'
          ? { email: form.email, password: form.password }
          : { name: form.name, email: form.email, password: form.password, orgName: form.orgName || undefined };
      const r = await api(`/auth/${mode}`, { method: 'POST', body });
      onAuth(r.token, r.user);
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
              <input placeholder="Workspace name (optional)" value={form.orgName} onChange={set('orgName')} />
            </>
          )}
          <input type="email" placeholder="Email" value={form.email} onChange={set('email')} required />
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

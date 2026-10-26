import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, auth, fetchBlob } from '../api.js';
import Avatar from './Avatar.jsx';
import PasswordInput from './PasswordInput.jsx';
import { ChangePassword, Sessions as Activity, SignInCodes } from './SecurityModal.jsx';

// My account pages (everyone, for their own account), in the spirit of an "accounts center".

const when = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const ago = (iso) => {
  if (!iso) return '—';
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 2) return 'active now';
  if (m < 60) return `${m} min ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} days ago`;
};
const hhmm = (min) => (min == null ? '' : `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`);
const toMin = (v) => {
  if (!v) return null;
  const [h, m] = v.split(':').map(Number);
  return h * 60 + m;
};
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function Page({ title, sub, children }) {
  return (
    <div className="settings-page stack">
      <div className="settings-head">
        <div>
          <h2>{title}</h2>
          {sub && <p className="muted small">{sub}</p>}
        </div>
      </div>
      {children}
    </div>
  );
}

function useAccount() {
  const [profile, setProfile] = useState(null);
  const load = useCallback(() => api('/account').then((r) => setProfile(r.profile)), []);
  useEffect(() => {
    load().catch(() => {});
  }, [load]);
  return { profile, setProfile, load };
}

// ---------------------------------------------------------------- Profile
export function ProfilePage({ user, onEditPhoto, onSaved, notify }) {
  const { profile, setProfile, load } = useAccount();
  const [f, setF] = useState(null);
  useEffect(() => {
    if (profile) setF({ phone: profile.phone ?? '', timezone: profile.timezone ?? '', workStart: hhmm(profile.workStart), workEnd: hhmm(profile.workEnd), workDays: profile.workDays ?? [1, 2, 3, 4, 5] });
  }, [profile]);
  const zones = useMemo(() => {
    try {
      return Intl.supportedValuesOf('timeZone');
    } catch {
      return [];
    }
  }, []);
  const save = async (e) => {
    e.preventDefault();
    try {
      const r = await api('/account/profile', {
        method: 'PATCH',
        body: { phone: f.phone.trim() || null, timezone: f.timezone, workStart: toMin(f.workStart), workEnd: toMin(f.workEnd), workDays: f.workDays },
      });
      setProfile(r.profile);
      onSaved?.({ timezone: r.profile.timezone });
      notify('Profile saved', 'success');
    } catch (err) {
      notify(err.message, 'error');
    }
  };
  if (!profile || !f) return <p className="muted">Loading…</p>;
  return (
    <Page title="Profile" sub="How people see you, and how DominoFlow reaches you.">
      <div className="sec-block">
        <div className="row" style={{ gap: 14 }}>
          <Avatar name={user.name} src={user.avatar} size={64} />
          <div className="grow">
            <b style={{ fontSize: 17 }}>{user.name}</b>
            <div className="muted small">Member since {new Date(profile.createdAt).toLocaleDateString(undefined, { dateStyle: 'medium' })}</div>
          </div>
          <button className="chip-btn" onClick={onEditPhoto}>
            Edit name & photo
          </button>
        </div>
      </div>
      <EmailBlock profile={profile} onChanged={load} notify={notify} />
      <form className="sec-block stack" onSubmit={save}>
        <h4>Contact and time</h4>
        <label>
          Phone number <span className="muted small">(for your team and WhatsApp alerts)</span>
          <input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="+255 712 345 678" inputMode="tel" />
        </label>
        <label>
          Time zone
          <select value={f.timezone} onChange={(e) => setF({ ...f, timezone: e.target.value })}>
            {(zones.includes(f.timezone) ? zones : [f.timezone, ...zones]).map((z) => (
              <option key={z}>{z}</option>
            ))}
          </select>
        </label>
        <div className="stack" style={{ gap: 6 }}>
          <span>
            Working hours <span className="muted small">(so teammates know when you're available)</span>
          </span>
          <div className="row" style={{ gap: 8 }}>
            <input type="time" value={f.workStart} onChange={(e) => setF({ ...f, workStart: e.target.value })} style={{ maxWidth: 140 }} />
            <span className="muted">to</span>
            <input type="time" value={f.workEnd} onChange={(e) => setF({ ...f, workEnd: e.target.value })} style={{ maxWidth: 140 }} />
          </div>
          <div className="day-pick">
            {DAYS.map((d, i) => {
              const n = i + 1;
              const on = f.workDays.includes(n);
              return (
                <button type="button" key={d} className={on ? 'on' : ''} onClick={() => setF({ ...f, workDays: on ? f.workDays.filter((x) => x !== n) : [...f.workDays, n] })}>
                  {d}
                </button>
              );
            })}
          </div>
        </div>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="primary-btn">Save</button>
        </div>
      </form>
    </Page>
  );
}

function EmailBlock({ profile, onChanged, notify }) {
  const [step, setStep] = useState(null); // null | 'form' | { challenge, email }
  const [f, setF] = useState({ email: '', password: '', code: '' });
  const [busy, setBusy] = useState(false);
  const run = async (fn) => {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="sec-block stack">
      <h4>
        Sign-in email {profile.emailVerified ? <span className="badge-on">Confirmed</span> : <span className="badge-off">Not confirmed</span>}
      </h4>
      <div className="row">
        <span className="grow">{profile.email}</span>
        {!step && (
          <button className="chip-btn" onClick={() => setStep('form')}>
            Change email
          </button>
        )}
      </div>
      {step === 'form' && (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => {
              const r = await api('/account/email', { method: 'POST', body: { email: f.email, password: f.password } });
              setStep(r);
              setF({ ...f, password: '', code: '' });
            });
          }}
        >
          <input type="email" placeholder="New email address" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} required />
          <PasswordInput placeholder="Your password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="current-password" required />
          <p className="muted small" style={{ margin: 0 }}>
            We'll send a code to the new address. Your old address gets a notice once it's changed.
          </p>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="chip-btn" onClick={() => setStep(null)}>
              Cancel
            </button>
            <button className="primary-btn" disabled={busy}>
              Send code
            </button>
          </div>
        </form>
      )}
      {step && step !== 'form' && (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => {
              await api('/account/email/confirm', { method: 'POST', body: { challenge: step.challenge, code: f.code } });
              notify(`You now sign in with ${step.email}`, 'success');
              setStep(null);
              onChanged();
            });
          }}
        >
          <span className="small">
            Enter the code we sent to <b>{step.email}</b>:
          </span>
          <input className="otp-input" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.replace(/\D/g, '').slice(0, 6) })} inputMode="numeric" autoComplete="one-time-code" placeholder="••••••" autoFocus />
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="chip-btn" onClick={() => setStep(null)}>
              Cancel
            </button>
            <button className="primary-btn" disabled={busy || f.code.length !== 6}>
              Confirm new email
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Password & security
export function SecurityPage({ user, onSaved, notify }) {
  const [tick, setTick] = useState(0);
  const refresh = () => setTick((t) => t + 1);
  return (
    <Page title="Password & security" sub="Your own account. Only you see this.">
      <Checkup key={`c${tick}`} />
      <ChangePassword user={user} onSaved={(p) => (onSaved(p), refresh())} notify={notify} />
      <SignInCodes user={user} onSaved={(p) => (onSaved(p), refresh())} notify={notify} />
      <Connected notify={notify} />
      {user.otpEnabled && <BackupCodes notify={notify} onChanged={refresh} />}
      {user.otpEnabled && <TrustedDevices notify={notify} />}
      <Devices notify={notify} onChanged={refresh} />
      <Activity notify={notify} showSignOut={false} />
    </Page>
  );
}

// Google / Microsoft accounts that can sign in to this account.
function Connected({ notify }) {
  const [data, setData] = useState(null);
  const [waiting, setWaiting] = useState(null);
  const load = () => api('/auth/identities').then(setData).catch(() => setData({ identities: [], available: [] }));
  useEffect(() => {
    load();
  }, []);
  if (!data || (!data.available.length && !data.identities.length)) return null;
  const connect = async (p) => {
    try {
      const r = await api(`/auth/oauth/${p.id}/link`, { method: 'POST', body: { desktop: true } });
      window.open(r.url, '_blank');
      setWaiting(p.label);
      const until = Date.now() + 10 * 60_000;
      while (Date.now() < until) {
        await new Promise((ok) => setTimeout(ok, 2000));
        const res = await api('/auth/oauth/finish', { method: 'POST', body: { code: r.poll } }).catch((err) => ({ error: err.message }));
        if (res.error) {
          notify(res.error, 'error');
          break;
        }
        if (!res.pending) {
          notify(`${res.linked} connected${res.email ? ` (${res.email})` : ''}`, 'success');
          break;
        }
      }
    } catch (err) {
      notify(err.message, 'error');
    }
    setWaiting(null);
    load();
  };
  const remove = async (provider) => {
    if (!window.confirm('Disconnect it? You can still sign in with your email and password (use "Forgot password" if you never set one).')) return;
    await api(`/auth/identities/${provider}`, { method: 'DELETE' }).catch((e) => notify(e.message, 'error'));
    load();
  };
  const label = { google: 'Google', microsoft: 'Microsoft' };
  return (
    <div className="sec-block stack">
      <h4>Connected accounts</h4>
      <p className="muted small" style={{ margin: 0 }}>Sign in with Google or Microsoft instead of typing your password. Sign-in codes still apply if you turned them on.</p>
      <ul className="dev-list">
        {Object.keys(label)
          .filter((k) => data.available.some((a) => a.id === k) || data.identities.some((i) => i.provider === k))
          .map((k) => {
            const i = data.identities.find((x) => x.provider === k);
            return (
              <li key={k}>
                <div className="grow">
                  <b>{label[k]}</b>
                  <div className="muted small">{i ? `${i.email ?? 'connected'}${i.last_used_at ? ` · last used ${new Date(i.last_used_at).toLocaleDateString()}` : ''}` : 'Not connected'}</div>
                </div>
                {i ? (
                  <button className="chip-btn danger" onClick={() => remove(k)}>
                    Disconnect
                  </button>
                ) : (
                  <button className="chip-btn" disabled={Boolean(waiting)} onClick={() => connect({ id: k, label: label[k] })}>
                    {waiting === label[k] ? 'Waiting for the browser…' : 'Connect'}
                  </button>
                )}
              </li>
            );
          })}
      </ul>
    </div>
  );
}

function Checkup() {
  const [c, setC] = useState(null);
  useEffect(() => {
    api('/account/checkup').then(setC).catch(() => {});
  }, []);
  if (!c) return null;
  const todo = c.items.filter((i) => !i.ok);
  return (
    <div className={`sec-block checkup ${c.score >= 85 ? 'good' : c.score >= 55 ? 'mid' : 'low'}`}>
      <div className="row" style={{ gap: 14, alignItems: 'center' }}>
        <div className="checkup-score">{c.score}</div>
        <div className="grow">
          <h4 style={{ margin: 0 }}>Security checkup</h4>
          <span className="muted small">{todo.length ? `${todo.length} thing${todo.length === 1 ? '' : 's'} to improve` : 'Your account is well protected.'}</span>
        </div>
      </div>
      <ul className="checkup-list">
        {c.items.map((i) => (
          <li key={i.key} className={i.ok ? 'ok' : 'todo'}>
            <span className="checkup-dot">{i.ok ? '✓' : '!'}</span>
            <div>
              <b>{i.title}</b>
              {!i.ok && <div className="muted small">{i.fix}</div>}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function BackupCodes({ notify, onChanged }) {
  const [info, setInfo] = useState(null);
  const [codes, setCodes] = useState(null);
  const [pw, setPw] = useState(null);
  const load = () => api('/account/backup-codes').then(setInfo).catch(() => {});
  useEffect(() => {
    load();
  }, []);
  const make = async (e) => {
    e.preventDefault();
    try {
      const r = await api('/account/backup-codes', { method: 'POST', body: { password: pw } });
      setCodes(r.codes);
      setPw(null);
      load();
      onChanged();
    } catch (err) {
      notify(err.message, 'error');
    }
  };
  const copy = () => navigator.clipboard?.writeText(codes.join('\n')).then(() => notify('Codes copied', 'success'));
  const download = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([`DominoFlow backup codes (each works once)\n\n${codes.join('\n')}\n`], { type: 'text/plain' }));
    a.download = 'dominoflow-backup-codes.txt';
    a.click();
  };
  return (
    <div className="sec-block stack">
      <h4>Backup codes</h4>
      <p className="muted small" style={{ margin: 0 }}>
        If you can't get the emailed sign-in code, use one of these instead. Each works once. Keep them somewhere safe (not in your email).
      </p>
      {codes ? (
        <>
          <div className="backup-grid">
            {codes.map((c) => (
              <code key={c}>{c}</code>
            ))}
          </div>
          <p className="warn-text small" style={{ margin: 0 }}>
            Save these now: they won't be shown again.
          </p>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="chip-btn" onClick={copy}>
              Copy
            </button>
            <button className="chip-btn" onClick={download}>
              Download
            </button>
            <button className="primary-btn" onClick={() => setCodes(null)}>
              I've saved them
            </button>
          </div>
        </>
      ) : pw !== null ? (
        <form className="row" onSubmit={make}>
          <PasswordInput placeholder="Your password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus required />
          <button className="primary-btn">Show codes</button>
          <button type="button" className="chip-btn" onClick={() => setPw(null)}>
            Cancel
          </button>
        </form>
      ) : (
        <div className="row">
          <span className="grow small">{info?.total ? `${info.remaining} of ${info.total} left · made ${when(info.created_at)}` : 'No backup codes yet.'}</span>
          <button className="primary-btn" onClick={() => setPw('')}>
            {info?.total ? 'Make a new set' : 'Make backup codes'}
          </button>
        </div>
      )}
    </div>
  );
}

function TrustedDevices({ notify }) {
  const [list, setList] = useState(null);
  const load = () => api('/account/trusted-devices').then((r) => setList(r.devices)).catch(() => setList([]));
  useEffect(() => {
    load();
  }, []);
  const remove = async (id) => {
    await api(id ? `/account/trusted-devices/${id}` : '/account/trusted-devices', { method: 'DELETE' }).catch((e) => notify(e.message, 'error'));
    load();
  };
  if (!list?.length) return null;
  return (
    <div className="sec-block stack">
      <h4>Trusted devices</h4>
      <p className="muted small" style={{ margin: 0 }}>These skip the sign-in code for 30 days. Remove any you don't use any more.</p>
      <ul className="dev-list">
        {list.map((d) => (
          <li key={d.id}>
            <div className="grow">
              <b>{d.device}</b>
              <div className="muted small">
                Trusted {when(d.created_at)} · until {new Date(d.expires_at).toLocaleDateString(undefined, { dateStyle: 'medium' })}
              </div>
            </div>
            <button className="chip-btn" onClick={() => remove(d.id)}>
              Remove
            </button>
          </li>
        ))}
      </ul>
      {list.length > 1 && (
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="chip-btn" onClick={() => remove(null)}>
            Remove all
          </button>
        </div>
      )}
    </div>
  );
}

function Devices({ notify, onChanged }) {
  const [list, setList] = useState(null);
  const load = () => api('/account/sessions').then((r) => setList(r.sessions)).catch(() => setList([]));
  useEffect(() => {
    load();
  }, []);
  const out = async (s) => {
    try {
      await api(`/account/sessions/${s.id}`, { method: 'DELETE' });
      notify(`${s.device} was signed out`, 'success');
      load();
      onChanged();
    } catch (err) {
      notify(err.message, 'error');
    }
  };
  const outAll = async () => {
    try {
      const r = await api('/auth/logout-all', { method: 'POST' });
      auth.set(r.token);
      notify('Signed out of every other device', 'success');
      load();
      onChanged();
    } catch (err) {
      notify(err.message, 'error');
    }
  };
  return (
    <div className="sec-block stack">
      <h4>Where you're signed in</h4>
      {!list ? (
        <span className="muted small">Loading…</span>
      ) : (
        <ul className="dev-list">
          {list.map((s) => (
            <li key={s.id}>
              <div className="grow">
                <b>{s.device}</b> {s.current && <span className="badge-on">This device</span>}
                <div className="muted small">
                  {s.current ? 'Active now' : ago(s.last_seen_at)} · signed in {when(s.created_at)}
                  {s.ip ? ` · ${s.ip}` : ''}
                </div>
              </div>
              {!s.current && (
                <button className="chip-btn" onClick={() => out(s)}>
                  Sign out
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {list?.length > 1 && (
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="chip-btn" onClick={outAll}>
            Sign out all other devices
          </button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Your information
export function InfoPage({ notify }) {
  const [busy, setBusy] = useState(false);
  const download = async () => {
    setBusy(true);
    try {
      const blob = await fetchBlob('/account/export');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `dominoflow-my-data-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      notify('Your information is downloading', 'success');
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Page title="Your information" sub="See and take a copy of what DominoFlow holds about you.">
      <div className="sec-block stack">
        <h4>Download your information</h4>
        <p className="muted small" style={{ margin: 0 }}>
          One file with your profile, workspaces and roles, tasks you own or are assigned, work you logged, your comments, files you attached (names), assistant chats, notifications, sign-in history and devices.
        </p>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="primary-btn" onClick={download} disabled={busy}>
            {busy ? 'Preparing…' : 'Download my information'}
          </button>
        </div>
      </div>
    </Page>
  );
}

// ---------------------------------------------------------------- Deactivate or delete
export function OwnershipPage({ onSignedOut, notify }) {
  const [mode, setMode] = useState(null); // 'deactivate' | 'delete'
  const [pw, setPw] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api(`/account/${mode}`, { method: 'POST', body: { password: pw, ...(mode === 'delete' ? { confirm } : {}) } });
      try {
        sessionStorage.setItem('df.signedOut', r.message);
      } catch {
        /* storage unavailable */
      }
      onSignedOut();
    } catch (err) {
      notify(err.message, 'error');
      setBusy(false);
    }
  };
  return (
    <Page title="Deactivate or delete account" sub="Take a break, or leave for good.">
      <div className={`sec-block stack ${mode === 'deactivate' ? 'sel' : ''}`}>
        <h4>Deactivate</h4>
        <p className="muted small" style={{ margin: 0 }}>
          You're signed out everywhere and get no notifications. Your work stays as it is. Come back any time by signing in.
        </p>
        {mode !== 'deactivate' && (
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="chip-btn" onClick={() => (setMode('deactivate'), setPw(''))}>
              Deactivate my account
            </button>
          </div>
        )}
      </div>
      <div className={`sec-block stack danger-block ${mode === 'delete' ? 'sel' : ''}`}>
        <h4>Delete account</h4>
        <p className="muted small" style={{ margin: 0 }}>
          Your account is deleted after 30 days; sign in before then to cancel. Your personal workspace and personal data are removed. Tasks and comments you made in team workspaces stay with your team under "Former member". If you're the only admin of a team, make someone else admin first.
        </p>
        {mode !== 'delete' && (
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="chip-btn danger" onClick={() => (setMode('delete'), setPw(''), setConfirm(''))}>
              Delete my account
            </button>
          </div>
        )}
      </div>
      {mode && (
        <form className="sec-block stack" onSubmit={go}>
          <h4>{mode === 'delete' ? 'Confirm deletion' : 'Confirm deactivation'}</h4>
          <PasswordInput placeholder="Your password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" required autoFocus />
          {mode === 'delete' && <input placeholder='Type DELETE to confirm' value={confirm} onChange={(e) => setConfirm(e.target.value)} required />}
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="chip-btn" onClick={() => setMode(null)}>
              Cancel
            </button>
            <button className={mode === 'delete' ? 'danger-btn' : 'primary-btn'} disabled={busy || !pw || (mode === 'delete' && confirm.trim().toUpperCase() !== 'DELETE')}>
              {mode === 'delete' ? 'Delete in 30 days' : 'Deactivate'}
            </button>
          </div>
        </form>
      )}
    </Page>
  );
}

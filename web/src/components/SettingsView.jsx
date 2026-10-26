import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import Avatar from './Avatar.jsx';
import { ChangePassword, Sessions, SignInCodes } from './SecurityModal.jsx';

// Settings, by level. Everyone: My account. Workspace admins: Workspace. Super admins: System (users, workspaces,
// security policy, email & AI, desktop app, audit log). Each person only sees the levels they hold.

const when = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const day = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '—');

export default function SettingsView({ user, personal, onProfile, onNotifications, onSaved, onOpened, onTeam, notify }) {
  const isAdmin = !personal && user.role === 'admin';
  const isSuper = Boolean(user.isSuperAdmin);
  const groups = [
    { title: 'My account', items: [['account', 'Profile'], ['security', 'Password & security'], ['notifications', 'Notifications']] },
    ...(isAdmin ? [{ title: 'Workspace', items: [['workspace', user.workspace?.name ?? 'This workspace']] }] : []),
    ...(isSuper
      ? [
          {
            title: 'System',
            badge: 'Super admin',
            items: [
              ['sys-overview', 'Overview'],
              ['sys-users', 'Users'],
              ['sys-workspaces', 'Workspaces'],
              ['sys-security', 'Security policy'],
              ['sys-email', 'Email & AI'],
              ['sys-desktop', 'Desktop app'],
              ['sys-audit', 'Audit log'],
            ],
          },
        ]
      : []),
  ];
  const [tab, setTab] = useState('security');

  return (
    <div className="settings">
      <nav className="settings-nav">
        {groups.map((g) => (
          <div key={g.title} className="settings-group">
            <div className="settings-group-title">
              {g.title} {g.badge && <span className="super-badge">{g.badge}</span>}
            </div>
            {g.items.map(([k, label]) => (
              <button key={k} className={`settings-tab ${tab === k ? 'on' : ''}`} onClick={() => (k === 'account' ? onProfile() : k === 'notifications' ? onNotifications() : setTab(k))}>
                {label}
              </button>
            ))}
          </div>
        ))}
      </nav>
      <section className="settings-body">
        {tab === 'security' && (
          <Page title="Password & security" sub="Your own account. Only you see this.">
            <ChangePassword user={user} onSaved={onSaved} notify={notify} />
            <SignInCodes user={user} onSaved={onSaved} notify={notify} />
            <Sessions notify={notify} />
          </Page>
        )}
        {tab === 'workspace' && isAdmin && <WorkspaceSettings user={user} onOpened={onOpened} onTeam={onTeam} notify={notify} />}
        {isSuper && tab === 'sys-overview' && <SysOverview onGo={setTab} />}
        {isSuper && tab === 'sys-users' && <SysUsers me={user} notify={notify} />}
        {isSuper && tab === 'sys-workspaces' && <SysWorkspaces onOpened={onOpened} notify={notify} />}
        {isSuper && tab === 'sys-security' && <SysPolicy group="security" notify={notify} />}
        {isSuper && tab === 'sys-email' && <SysEmailAi notify={notify} />}
        {isSuper && tab === 'sys-desktop' && <SysDesktop />}
        {isSuper && tab === 'sys-audit' && <SysAudit />}
      </section>
    </div>
  );
}

function Page({ title, sub, actions, children }) {
  return (
    <div className="settings-page stack">
      <div className="settings-head">
        <div>
          <h2>{title}</h2>
          {sub && <p className="muted small">{sub}</p>}
        </div>
        {actions}
      </div>
      {children}
    </div>
  );
}

/** Load once (and on demand). */
function useLoad(path) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    setError('');
    return api(path)
      .then(setData)
      .catch((e) => setError(e.message));
  }, [path]);
  useEffect(() => {
    load();
  }, [load]);
  return { data, error, load };
}

// ---------------------------------------------------------------- workspace (workspace admins)
function WorkspaceSettings({ user, onOpened, onTeam, notify }) {
  const [name, setName] = useState(user.workspace?.name ?? '');
  const save = async (e) => {
    e.preventDefault();
    try {
      await api(`/workspaces/${user.orgId}`, { method: 'PATCH', body: { name: name.trim() } });
      const r = await api(`/workspaces/${user.orgId}/switch`, { method: 'POST' });
      onOpened(r);
      notify('Workspace renamed', 'success');
    } catch (err) {
      notify(err.message, 'error');
    }
  };
  return (
    <Page title="Workspace settings" sub="For admins of this workspace.">
      <form className="sec-block stack" onSubmit={save}>
        <h4>Name</h4>
        <div className="row">
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />
          <button className="primary-btn" disabled={!name.trim() || name.trim() === user.workspace?.name}>
            Save
          </button>
        </div>
      </form>
      <div className="sec-block stack">
        <h4>People, roles, invites and teams</h4>
        <p className="muted small" style={{ margin: 0 }}>
          Roles here: <b>Admin</b> manages the workspace · <b>Lead</b> assigns work and signs off · <b>Member</b> does the work · <b>Viewer</b> reads only.
        </p>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="primary-btn" onClick={onTeam}>
            Open Team
          </button>
        </div>
      </div>
      <div className="sec-block stack">
        <h4>Sign-in security</h4>
        <p className="muted small" style={{ margin: 0 }}>Password rules and sign-in codes are set for the whole system by the super admin.</p>
      </div>
    </Page>
  );
}

// ---------------------------------------------------------------- system: overview
function SysOverview({ onGo }) {
  const { data, error } = useLoad('/system/overview');
  if (error) return <p className="error">{error}</p>;
  if (!data) return <p className="muted">Loading…</p>;
  const c = data.counts;
  const tiles = [
    ['Users', c.users, c.disabled ? `${c.disabled} disabled` : 'all active', 'sys-users'],
    ['Team workspaces', c.team_workspaces, `${c.tasks} tasks · ${c.open_tasks} open`, 'sys-workspaces'],
    ['Signed in today', c.signed_in_today, `${c.failed_today} failed sign-ins today`, 'sys-audit'],
    ['Sign-in codes on', c.otp_users, `of ${c.users} people`, 'sys-security'],
  ];
  return (
    <Page title="System overview" sub="This DominoFlow server. Only super admins see the System section.">
      <div className="sys-tiles">
        {tiles.map(([k, v, s, go]) => (
          <button key={k} className={`sys-tile ${k === 'Signed in today' && c.failed_today > 10 ? 'warn' : ''}`} onClick={() => onGo(go)}>
            <span className="muted small">{k}</span>
            <b>{v}</b>
            <span className="muted small">{s}</span>
          </button>
        ))}
      </div>
      <div className="sec-block stack">
        <h4>Server</h4>
        <dl className="sys-facts">
          <dt>Public address</dt>
          <dd>{data.server.publicUrl}</dd>
          <dt>Database</dt>
          <dd>{data.db.ok ? `OK · ${data.db.latestMigration ?? ''}` : 'Down'}</dd>
          <dt>Email</dt>
          <dd>{data.email.ready ? `${data.email.host} · ${data.email.sent} sent, ${data.email.failed} failed since start` : 'Not set up'}</dd>
          <dt>Desktop app</dt>
          <dd>{data.desktop ? `${data.desktop.version}${data.desktop.mac ? ' (Windows + Mac)' : ''}` : 'Not published'}</dd>
          <dt>Running for</dt>
          <dd>{Math.round(data.server.uptimeSec / 360) / 10} hours · {data.server.live} live connection(s)</dd>
          <dt>Super admins in .env</dt>
          <dd>{data.superAdmins.join(', ') || '—'}</dd>
        </dl>
      </div>
    </Page>
  );
}

// ---------------------------------------------------------------- system: users
function SysUsers({ me, notify }) {
  const [q, setQ] = useState('');
  const { data, error, load } = useLoad(`/system/users?q=${encodeURIComponent(q)}`);
  const act = async (u, path, body, ok, confirmText) => {
    if (confirmText && !window.confirm(confirmText)) return;
    try {
      const r = await api(`/system/users/${u.id}/${path}`, { method: 'POST', body });
      if (r.link) window.prompt('Email is not working; pass this one-time reset link on yourself:', r.link);
      notify(ok, 'success');
      load();
    } catch (err) {
      notify(err.message, 'error');
    }
  };
  return (
    <Page title="Users" sub="Every account on this server." actions={<input className="sys-search" placeholder="Search name or email" value={q} onChange={(e) => setQ(e.target.value)} />}>
      {error && <p className="error">{error}</p>}
      {!data ? (
        <p className="muted">Loading…</p>
      ) : (
        <div className="sys-table-wrap">
          <table className="sys-table">
            <thead>
              <tr>
                <th>Person</th>
                <th>Workspaces</th>
                <th>Last sign-in</th>
                <th>Security</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.users.map((u) => (
                <tr key={u.id} className={u.disabled_at ? 'is-disabled' : ''}>
                  <td>
                    <div className="row" style={{ gap: 8 }}>
                      <Avatar name={u.name} size={26} />
                      <div>
                        <b>{u.name}</b> {u.is_super_admin && <span className="super-badge">Super admin</span>} {u.disabled_at && <span className="badge-off">Disabled</span>}
                        <div className="muted small">{u.email}</div>
                      </div>
                    </div>
                  </td>
                  <td className="small">{u.workspaces.length ? u.workspaces.map((w) => `${w.name} (${w.role})`).join(', ') : <span className="muted">Personal only</span>}</td>
                  <td className="small">
                    {when(u.last_sign_in)}
                    {u.failed_7d > 0 && <div className="warn-text">{u.failed_7d} failed in 7 days</div>}
                  </td>
                  <td className="small">{u.otp_enabled ? <span className="badge-on">Codes on</span> : <span className="badge-off">Codes off</span>}</td>
                  <td className="sys-actions">
                    <UserMenu
                      items={[
                        u.disabled_at
                          ? ['Enable', () => act(u, 'enable', null, `${u.name} can sign in again`)]
                          : u.id !== me.id && !u.is_super_admin && ['Disable', () => act(u, 'disable', null, `${u.name} is disabled and signed out`, `Disable ${u.name}? They are signed out everywhere and can't sign in until you enable them.`), 'danger'],
                        ['Sign out everywhere', () => act(u, 'signout', null, `${u.name} was signed out everywhere`)],
                        ['Send password reset', () => act(u, 'reset-password', null, `Password reset link sent to ${u.email}`)],
                        !u.is_super_admin && !u.disabled_at && ['Make super admin', () => act(u, 'super', { on: true }, `${u.name} is now a super admin`, `Make ${u.name} a super admin? They will see and change everything on this server.`)],
                        u.is_super_admin && !u.super_from_env && u.id !== me.id && ['Remove super admin', () => act(u, 'super', { on: false }, `${u.name} is no longer a super admin`)],
                      ].filter(Boolean)}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Page>
  );
}

function UserMenu({ items }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="um">
      <button className="chip-btn" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        Manage ▾
      </button>
      {open && (
        <>
          <div className="menu-backdrop" onClick={() => setOpen(false)} />
          <div className="um-menu" role="menu">
            {items.map(([label, fn, tone]) => (
              <button key={label} role="menuitem" className={tone === 'danger' ? 'danger' : ''} onClick={() => (setOpen(false), fn())}>
                {label}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- system: workspaces
function SysWorkspaces({ onOpened, notify }) {
  const { data, error } = useLoad('/system/workspaces');
  const open = async (w) => {
    try {
      onOpened(await api(`/system/workspaces/${w.id}/open`, { method: 'POST' }));
      notify(`Opened ${w.name} (recorded in the audit log)`, 'info');
    } catch (err) {
      notify(err.message, 'error');
    }
  };
  return (
    <Page title="Workspaces" sub="Every workspace on this server. Opening one gives you full admin access and is recorded in the audit log.">
      {error && <p className="error">{error}</p>}
      {!data ? (
        <p className="muted">Loading…</p>
      ) : (
        <div className="sys-table-wrap">
          <table className="sys-table">
            <thead>
              <tr>
                <th>Workspace</th>
                <th>Admins</th>
                <th>People</th>
                <th>Tasks</th>
                <th>Last activity</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.workspaces.map((w) => (
                <tr key={w.id}>
                  <td>
                    <b>{w.name}</b> <span className="muted small">{w.kind === 'personal' ? `· personal (${w.owner_name ?? '—'})` : '· team'}</span>
                  </td>
                  <td className="small">{w.admins.join(', ') || '—'}</td>
                  <td>{w.members}</td>
                  <td>
                    {w.tasks} <span className="muted small">({w.open_tasks} open)</span>
                  </td>
                  <td className="small">{day(w.last_activity)}</td>
                  <td>
                    <button className="chip-btn" onClick={() => open(w)}>
                      Open
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Page>
  );
}

// ---------------------------------------------------------------- system: security policy
function SysPolicy({ notify }) {
  const { data, error, load } = useLoad('/system/settings');
  const [draft, setDraft] = useState({});
  const save = async (key, value) => {
    try {
      await api(`/system/settings/${key}`, { method: 'PUT', body: { value } });
      setDraft((d) => ({ ...d, [key]: undefined }));
      notify('Saved. It applies right away.', 'success');
      load();
    } catch (err) {
      notify(err.details?.[0]?.message ?? err.message, 'error');
    }
  };
  if (error) return <p className="error">{error}</p>;
  if (!data) return <p className="muted">Loading…</p>;
  const all = data.settings;
  const S = Object.fromEntries(all.map((s) => [s.key, s]));
  const src = (s) => <span className="muted small">{s.source === 'app' ? `set here · ${day(s.updatedAt)}` : s.source === 'env' ? `from server/.env (${s.env})` : 'default'}</span>;
  const reset = (s) =>
    s.source === 'app' && (
      <button className="link-btn" onClick={() => save(s.key, null)}>
        Use {s.env} / default
      </button>
    );
  const numberRow = (key, suffix) => {
    const s = S[key];
    const v = draft[key] ?? s.value;
    return (
      <div className="policy-row" key={key}>
        <div>
          <b>{s.label}</b>
          <div>
            {src(s)} {reset(s)}
          </div>
        </div>
        <div className="row" style={{ gap: 6 }}>
          <input type="number" className="policy-num" value={v} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} />
          <span className="muted small">{suffix}</span>
          {draft[key] !== undefined && Number(draft[key]) !== s.value && (
            <button className="primary-btn" onClick={() => save(key, Number(draft[key]))}>
              Save
            </button>
          )}
        </div>
      </div>
    );
  };
  return (
    <Page title="Security policy" sub="Applies to everyone on this server, at once. Secrets (email password, keys) stay in server/.env and are never shown here.">
      <div className="sec-block stack">
        <div className="policy-row">
          <div>
            <b>{S.registration.label}</b>
            <div>
              {src(S.registration)} {reset(S.registration)}
            </div>
          </div>
          <div className="seg">
            {[
              ['invite', 'Invited only'],
              ['open', 'Anyone'],
            ].map(([v, l]) => (
              <button key={v} className={S.registration.value === v ? 'on' : ''} onClick={() => S.registration.value !== v && save('registration', v)}>
                {l}
              </button>
            ))}
          </div>
        </div>
        <div className="policy-row">
          <div>
            <b>{S.require_otp.label}</b>
            <div className="muted small">Everyone enters an emailed 6-digit code after their password.</div>
            <div>
              {src(S.require_otp)} {reset(S.require_otp)}
            </div>
          </div>
          <div className="seg">
            {[
              [true, 'Required'],
              [false, 'Each person chooses'],
            ].map(([v, l]) => (
              <button key={String(v)} className={S.require_otp.value === v ? 'on' : ''} onClick={() => S.require_otp.value !== v && save('require_otp', v)}>
                {l}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="sec-block stack">
        {numberRow('password_min_length', 'characters')}
        {numberRow('lockout_attempts', 'wrong passwords')}
        {numberRow('lockout_minutes', 'minutes')}
        {numberRow('session_days', 'days')}
      </div>
      <div className="sec-block stack">
        <div className="policy-row">
          <div>
            <b>{S.public_url.label}</b>
            <div>
              {src(S.public_url)} {reset(S.public_url)}
            </div>
          </div>
          <div className="row" style={{ gap: 6, flex: 1, maxWidth: 420 }}>
            <input value={draft.public_url ?? S.public_url.value} onChange={(e) => setDraft({ ...draft, public_url: e.target.value })} placeholder="https://team.example.com" />
            {draft.public_url !== undefined && draft.public_url !== S.public_url.value && (
              <button className="primary-btn" onClick={() => save('public_url', draft.public_url)}>
                Save
              </button>
            )}
          </div>
        </div>
      </div>
    </Page>
  );
}

// ---------------------------------------------------------------- system: email & AI
function SysEmailAi({ notify }) {
  const email = useLoad('/system/email');
  const ai = useLoad('/system/ai');
  const [busy, setBusy] = useState(false);
  const test = async () => {
    setBusy(true);
    try {
      const r = await api('/system/email/test', { method: 'POST' });
      notify(`Test email sent to ${r.to}`, 'success');
      email.load();
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const e = email.data;
  const a = ai.data?.ai;
  return (
    <Page title="Email & AI" sub="Connection settings live in server/.env; here you can check they work.">
      <div className="sec-block stack">
        <h4>
          Email {e && (e.check?.ok ? <span className="badge-on">Working</span> : <span className="badge-off">{e.ready ? 'Login failed' : 'Not set up'}</span>)}
        </h4>
        {!e ? (
          <p className="muted small">Checking…</p>
        ) : (
          <dl className="sys-facts">
            <dt>Mail server</dt>
            <dd>{e.host ? `${e.host}:${e.port}` : '—'}</dd>
            <dt>Sent from</dt>
            <dd>{e.from ?? '—'}</dd>
            <dt>Login / password</dt>
            <dd>
              {e.userSet ? 'set' : 'not set'} / {e.passwordSet ? 'set (hidden)' : 'not set'}
            </dd>
            <dt>Since start</dt>
            <dd>
              {e.sent} sent · {e.failed} failed{e.lastError ? ` · last error: ${e.lastError}` : ''}
            </dd>
            {e.check?.error && (
              <>
                <dt>Problem</dt>
                <dd className="warn-text">{e.check.error}</dd>
              </>
            )}
          </dl>
        )}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="primary-btn" onClick={test} disabled={busy || !e?.ready}>
            {busy ? 'Sending…' : 'Send me a test email'}
          </button>
        </div>
      </div>
      <div className="sec-block stack">
        <h4>AI model {a && (a.ok ? <span className="badge-on">Working</span> : <span className="badge-off">Not available</span>)}</h4>
        {!a ? <p className="muted small">Checking…</p> : <pre className="sys-pre">{JSON.stringify(a, null, 2)}</pre>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="chip-btn" onClick={ai.load}>
            Check again
          </button>
        </div>
      </div>
    </Page>
  );
}

// ---------------------------------------------------------------- system: desktop app
function SysDesktop() {
  const { data } = useLoad('/system/overview');
  const d = data?.desktop;
  return (
    <Page title="Desktop app" sub="The version your server offers to desktop apps. Apps update themselves within a few hours.">
      <div className="sec-block stack">
        {!data ? (
          <p className="muted small">Loading…</p>
        ) : !d ? (
          <p className="muted">Nothing published yet. Build it and run: npm run release (in the desktop folder).</p>
        ) : (
          <dl className="sys-facts">
            <dt>Version</dt>
            <dd>{d.version}</dd>
            <dt>Published</dt>
            <dd>{when(d.date)}</dd>
            <dt>Platforms</dt>
            <dd>Windows{d.mac ? ', Mac (Apple chip and Intel)' : ''}</dd>
            <dt>Notes</dt>
            <dd>{d.notes || '—'}</dd>
            <dt>Download links</dt>
            <dd>
              <a href="/desktop/latest.json" target="_blank" rel="noreferrer">
                latest.json
              </a>
            </dd>
          </dl>
        )}
      </div>
    </Page>
  );
}

// ---------------------------------------------------------------- system: audit log
const KIND = {
  login_ok: 'Signed in',
  login_failed: 'Wrong password',
  login_locked: 'Account locked',
  login_disabled: 'Disabled account tried to sign in',
  otp_sent: 'Sign-in code sent',
  otp_failed: 'Wrong sign-in code',
  password_changed: 'Changed password',
  password_reset: 'Reset password',
  signed_out_everywhere: 'Signed out everywhere',
  otp_on: 'Turned codes on',
  otp_off: 'Turned codes off',
  'user.disable': 'Disabled user',
  'user.enable': 'Enabled user',
  'user.signout': 'Signed a user out',
  'user.reset_password': 'Sent a password reset',
  'user.super_on': 'Made super admin',
  'user.super_off': 'Removed super admin',
  'workspace.open': 'Opened workspace',
  'setting.change': 'Changed a setting',
  'email.test': 'Sent test email',
};
const BAD = new Set(['login_failed', 'login_locked', 'login_disabled', 'otp_failed']);

function SysAudit() {
  const [kind, setKind] = useState('all');
  const { data, error } = useLoad(`/system/audit?kind=${kind}&limit=200`);
  return (
    <Page
      title="Audit log"
      sub="Every sign-in and every super admin action on this server."
      actions={
        <div className="seg">
          {[
            ['all', 'All'],
            ['admin', 'Admin actions'],
            ['signins', 'Sign-ins'],
          ].map(([v, l]) => (
            <button key={v} className={kind === v ? 'on' : ''} onClick={() => setKind(v)}>
              {l}
            </button>
          ))}
        </div>
      }
    >
      {error && <p className="error">{error}</p>}
      {!data ? (
        <p className="muted">Loading…</p>
      ) : (
        <div className="sys-table-wrap">
          <table className="sys-table">
            <thead>
              <tr>
                <th>When</th>
                <th>What</th>
                <th>Who</th>
                <th>Details</th>
                <th>Address</th>
              </tr>
            </thead>
            <tbody>
              {data.events.map((e, i) => (
                <tr key={i} className={BAD.has(e.kind) ? 'is-bad' : ''}>
                  <td className="small">{when(e.created_at)}</td>
                  <td>
                    {e.source === 'admin' && <span className="super-badge">Admin</span>} {KIND[e.kind] ?? e.kind}
                  </td>
                  <td className="small">{e.who ?? '—'}</td>
                  <td className="small">
                    {e.target ?? ''}
                    {e.kind === 'setting.change' && e.detail ? ` : ${JSON.stringify(e.detail.before)} → ${JSON.stringify(e.detail.after)}` : ''}
                  </td>
                  <td className="small muted">{(e.ip ?? '').replace(/^::ffff:/, '')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Page>
  );
}

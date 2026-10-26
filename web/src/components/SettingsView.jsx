import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import Avatar from './Avatar.jsx';
import { InfoPage, OwnershipPage, ProfilePage, SecurityPage } from './AccountPages.jsx';
import RulesPage from './RulesPage.jsx';
import FieldsPage from './FieldsPage.jsx';
import { DataHealthSection, TrainingSection } from './ReportView.jsx';

// Settings, by level. Everyone: My account. Workspace admins: Workspace. Super admins: System (users, workspaces,
// security policy, email & AI, desktop app, audit log). Each person only sees the levels they hold.

const when = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const day = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '—');

// Delegated admin roles (must match server/src/engine/system.js).
const ROLE_LABELS = { user_manager: 'User manager', settings_admin: 'Settings admin', auditor: 'Auditor' };
const ROLE_AREAS = { user_manager: ['overview', 'users', 'users:read'], settings_admin: ['overview', 'settings', 'email'], auditor: ['overview', 'audit', 'users:read', 'workspaces:read'] };

export default function SettingsView({ user, personal, onProfile, onNotifications, onSaved, onOpened, onTeam, onSignedOut, notify }) {
  const isAdmin = !personal && user.role === 'admin';
  const canLead = personal || ['admin', 'lead'].includes(user.role);
  const wsItems = [...(isAdmin ? [['workspace', 'General']] : []), ...(isAdmin || personal ? [['fields', 'Fields & stages']] : []), ...(canLead ? [['rules', 'Rules']] : [])];
  const isSuper = Boolean(user.isSuperAdmin);
  const areas = new Set((user.adminRoles ?? []).flatMap((r) => ROLE_AREAS[r] ?? []));
  const can = (area) => isSuper || (area && areas.has(area));
  const sysItems = [
    ['sys-overview', 'Overview', 'overview'],
    ['sys-users', 'Users', 'users:read'],
    ['sys-workspaces', 'Workspaces', 'workspaces:read'],
    ['sys-security', 'Sign-up & sign-in', 'settings'],
    ['sys-server', 'Server & maintenance', 'settings'],
    ['sys-email', 'Email & AI', 'email'],
    ['sys-training', 'AI training data', null],
    ['sys-desktop', 'Desktop app', 'overview'],
    ['sys-audit', 'Audit log', 'audit'],
  ].filter(([, , area]) => can(area));
  const groups = [
    {
      title: 'My account',
      items: [
        ['profile', 'Profile'],
        ['security', 'Password & security'],
        ['notifications', 'Notifications'],
        ['info', 'Your information'],
        ['ownership', 'Deactivate or delete'],
      ],
    },
    ...(wsItems.length ? [{ title: personal ? 'My workspace' : `Workspace · ${user.workspace?.name ?? ''}`, items: wsItems }] : []),
    ...(sysItems.length
      ? [
          {
            title: 'System',
            badge: isSuper ? 'Super admin' : (user.adminRoles ?? []).map((r) => ROLE_LABELS[r] ?? r).join(' · '),
            items: sysItems.map(([k, label]) => [k, label]),
          },
        ]
      : []),
  ];
  const [tab, setTab] = useState('profile');

  return (
    <div className="settings">
      <nav className="settings-nav">
        {groups.map((g) => (
          <div key={g.title} className="settings-group">
            <div className="settings-group-title">
              {g.title} {g.badge && <span className="super-badge">{g.badge}</span>}
            </div>
            {g.items.map(([k, label]) => (
              <button key={k} className={`settings-tab ${tab === k ? 'on' : ''}`} onClick={() => (k === 'notifications' ? onNotifications() : setTab(k))}>
                {label}
              </button>
            ))}
          </div>
        ))}
      </nav>
      <section className="settings-body">
        {tab === 'profile' && <ProfilePage user={user} onEditPhoto={onProfile} onSaved={onSaved} notify={notify} />}
        {tab === 'security' && <SecurityPage user={user} onSaved={onSaved} notify={notify} />}
        {tab === 'info' && <InfoPage notify={notify} />}
        {tab === 'ownership' && <OwnershipPage onSignedOut={onSignedOut} notify={notify} />}
        {tab === 'rules' && canLead && <RulesPage notify={notify} />}
        {tab === 'fields' && (isAdmin || personal) && <FieldsPage notify={notify} />}
        {tab === 'workspace' && isAdmin && <WorkspaceSettings user={user} onOpened={onOpened} onTeam={onTeam} notify={notify} />}
        {can('overview') && tab === 'sys-overview' && <SysOverview onGo={(t) => sysItems.some(([k]) => k === t) && setTab(t)} />}
        {can('users:read') && tab === 'sys-users' && <SysUsers me={user} isSuper={isSuper} canManage={can('users')} notify={notify} />}
        {can('workspaces:read') && tab === 'sys-workspaces' && <SysWorkspaces isSuper={isSuper} onOpened={onOpened} notify={notify} />}
        {can('settings') && tab === 'sys-security' && (
          <SysPolicy title="Sign-up & sign-in" sub="Applies to everyone on this server, right away. Secrets (email password, keys) stay in server/.env and are never shown here." groups={['signup', 'signin']} notify={notify} />
        )}
        {can('settings') && tab === 'sys-server' && <SysPolicy title="Server & maintenance" sub="Applies right away." groups={['server']} notify={notify} />}
        {isSuper && tab === 'sys-training' && <SysTraining notify={notify} />}
        {can('email') && tab === 'sys-email' && <SysEmailAi notify={notify} />}
        {can('overview') && tab === 'sys-desktop' && <SysDesktop />}
        {can('audit') && tab === 'sys-audit' && <SysAudit />}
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
      <Ownership user={user} onOpened={onOpened} notify={notify} />
      <div className="sec-block stack">
        <h4>Sign-in security</h4>
        <p className="muted small" style={{ margin: 0 }}>Password rules, sign-in codes and email verification are set for the whole system by the super admin.</p>
      </div>
    </Page>
  );
}

/** The workspace owner (one per team workspace): only they transfer or delete it. */
function Ownership({ user, onOpened, notify }) {
  const [people, setPeople] = useState([]);
  const [to, setTo] = useState('');
  const [confirm, setConfirm] = useState('');
  const [mode, setMode] = useState(null);
  useEffect(() => {
    api('/users').then((r) => setPeople(r.users)).catch(() => {});
  }, []);
  const ownerId = user.workspace?.ownerId;
  const owner = people.find((p) => p.id === ownerId);
  const isOwner = ownerId === user.id || user.isSuperAdmin;
  const transfer = async () => {
    const p = people.find((x) => x.id === to);
    if (!p || !window.confirm(`Make ${p.name} the owner of ${user.workspace?.name}? They become admin and only they can delete or transfer it after this.`)) return;
    try {
      onOpened(await api(`/workspaces/${user.orgId}/transfer`, { method: 'POST', body: { userId: to } }));
      notify(`${p.name} now owns this workspace`, 'success');
      setMode(null);
    } catch (err) {
      notify(err.message, 'error');
    }
  };
  const remove = async (e) => {
    e.preventDefault();
    try {
      onOpened(await api(`/workspaces/${user.orgId}`, { method: 'DELETE', body: { confirmName: confirm } }));
      notify('Workspace deleted', 'success');
    } catch (err) {
      notify(err.message, 'error');
    }
  };
  return (
    <div className="sec-block stack">
      <h4>Owner</h4>
      <p className="muted small" style={{ margin: 0 }}>
        {owner ? (
          <>
            <b>{owner.name}</b> owns this workspace.
          </>
        ) : (
          'No owner recorded.'
        )}{' '}
        Only the owner can transfer or delete it, and the owner can't be removed by other admins.
      </p>
      {isOwner && (
        <>
          {mode === 'transfer' ? (
            <div className="row">
              <select value={to} onChange={(e) => setTo(e.target.value)}>
                <option value="">Choose the new owner…</option>
                {people
                  .filter((p) => p.id !== ownerId && p.role !== 'guest')
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.role})
                    </option>
                  ))}
              </select>
              <button className="primary-btn" disabled={!to} onClick={transfer}>
                Transfer
              </button>
              <button className="chip-btn" onClick={() => setMode(null)}>
                Cancel
              </button>
            </div>
          ) : mode === 'delete' ? (
            <form className="stack" onSubmit={remove}>
              <p className="warn-text small" style={{ margin: 0 }}>
                This deletes every plan, task, comment and file in {user.workspace?.name} for everyone. There is no undo.
              </p>
              <input placeholder={`Type ${user.workspace?.name} to confirm`} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button type="button" className="chip-btn" onClick={() => setMode(null)}>
                  Cancel
                </button>
                <button className="danger-btn" disabled={confirm.trim() !== user.workspace?.name}>
                  Delete workspace
                </button>
              </div>
            </form>
          ) : (
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="chip-btn" onClick={() => setMode('transfer')}>
                Transfer ownership
              </button>
              <button className="chip-btn danger" onClick={() => setMode('delete')}>
                Delete workspace
              </button>
            </div>
          )}
        </>
      )}
    </div>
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
    ...(c.unverified ? [['Email not confirmed', c.unverified, 'accounts waiting for their code', 'sys-users']] : []),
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
function SysUsers({ me, isSuper, canManage, notify }) {
  const [q, setQ] = useState('');
  const [rolesFor, setRolesFor] = useState(null);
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
                        <b>{u.name}</b> {u.is_super_admin && <span className="super-badge">Super admin</span>} {u.disabled_at && <span className="badge-off">Disabled</span>} {!u.email_verified_at && <span className="badge-off">Email not confirmed</span>}{' '}
                        {(u.admin_roles ?? []).map((r) => (
                          <span key={r} className="role-badge">
                            {ROLE_LABELS[r] ?? r}
                          </span>
                        ))}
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
                    {(canManage || isSuper) && (
                    <UserMenu
                      items={[
                        u.disabled_at
                          ? ['Enable', () => act(u, 'enable', null, `${u.name} can sign in again`)]
                          : u.id !== me.id && !u.is_super_admin && ['Disable', () => act(u, 'disable', null, `${u.name} is disabled and signed out`, `Disable ${u.name}? They are signed out everywhere and can't sign in until you enable them.`), 'danger'],
                        !u.email_verified_at && ['Confirm email', () => act(u, 'verify', null, `${u.email} marked as confirmed`)],
                        (isSuper || !u.is_super_admin) && ['Sign out everywhere', () => act(u, 'signout', null, `${u.name} was signed out everywhere`)],
                        (isSuper || !u.is_super_admin) && ['Send password reset', () => act(u, 'reset-password', null, `Password reset link sent to ${u.email}`)],
                        isSuper && !u.is_super_admin && !u.disabled_at && ['Make super admin', () => act(u, 'super', { on: true }, `${u.name} is now a super admin`, `Make ${u.name} a super admin? They will see and change everything on this server.`)],
                        isSuper && u.is_super_admin && !u.super_from_env && u.id !== me.id && ['Remove super admin', () => act(u, 'super', { on: false }, `${u.name} is no longer a super admin`)],
                        isSuper && !u.is_super_admin && !u.disabled_at && ['Admin roles…', () => setRolesFor(u)],
                      ].filter(Boolean)}
                    />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rolesFor && <RolesDialog u={rolesFor} onClose={() => setRolesFor(null)} onSaved={() => (setRolesFor(null), load())} notify={notify} />}
    </Page>
  );
}

function RolesDialog({ u, onClose, onSaved, notify }) {
  const { data } = useLoad('/system/roles');
  const [pick, setPick] = useState(u.admin_roles ?? []);
  const save = async () => {
    try {
      await api(`/system/users/${u.id}/roles`, { method: 'PUT', body: { roles: pick } });
      notify(pick.length ? `${u.name}: ${pick.map((r) => ROLE_LABELS[r]).join(', ')}` : `${u.name} has no admin role now`, 'success');
      onSaved();
    } catch (err) {
      notify(err.message, 'error');
    }
  };
  return (
    <div className="modal-overlay" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="panel stack">
          <h2>Admin roles · {u.name}</h2>
          <p className="muted small" style={{ margin: 0 }}>
            Each role opens one part of System settings, without making them super admin. They never act on super admins, and everything they do is in the audit log.
          </p>
          {!data ? (
            <p className="muted">Loading…</p>
          ) : (
            data.roles.map((r) => (
              <label key={r.key} className="check-row">
                <input type="checkbox" style={{ width: 'auto' }} checked={pick.includes(r.key)} onChange={(e) => setPick(e.target.checked ? [...pick, r.key] : pick.filter((x) => x !== r.key))} />
                <span>
                  <b>{r.label}</b>
                  <div className="muted small">{r.about}</div>
                </span>
              </label>
            ))
          )}
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="chip-btn" onClick={onClose}>
              Cancel
            </button>
            <button className="primary-btn" onClick={save}>
              Save
            </button>
          </div>
        </div>
      </div>
    </div>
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
function SysWorkspaces({ isSuper, onOpened, notify }) {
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
                    {isSuper && (
                      <button className="chip-btn" onClick={() => open(w)}>
                        Open
                      </button>
                    )}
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

// ---------------------------------------------------------------- system: policy settings (generic form)
const GROUPS = {
  signup: { title: 'Sign-up', sub: 'How new people get an account.' },
  signin: { title: 'Sign-in', sub: 'Passwords, sign-in codes and sessions.' },
  server: { title: 'Server', sub: 'Links, maintenance and limits.' },
};

function SysPolicy({ title, sub, groups, notify }) {
  const { data, error, load } = useLoad('/system/settings');
  const [draft, setDraft] = useState({});
  const save = async (key, value) => {
    try {
      await api(`/system/settings/${key}`, { method: 'PUT', body: { value } });
      setDraft((d) => {
        const n = { ...d };
        delete n[key];
        return n;
      });
      notify('Saved. It applies right away.', 'success');
      load();
    } catch (err) {
      notify(err.details?.[0]?.message ?? err.message, 'error');
    }
  };
  if (error) return <p className="error">{error}</p>;
  if (!data) return <p className="muted">Loading…</p>;
  const src = (s) => (
    <span className="muted small">
      {s.source === 'app' ? `Set here · ${day(s.updatedAt)}` : s.source === 'env' ? `From server/.env (${s.env})` : 'Default'}
      {s.source === 'app' && (
        <>
          {' · '}
          <button className="link-btn" onClick={() => save(s.key, null)}>
            undo (use {s.env} / default)
          </button>
        </>
      )}
    </span>
  );
  const control = (s) => {
    if (s.type === 'choice') {
      return (
        <div className="seg">
          {s.options.map(([v, l]) => (
            <button key={String(v)} className={s.value === v ? 'on' : ''} onClick={() => s.value !== v && save(s.key, v)}>
              {l}
            </button>
          ))}
        </div>
      );
    }
    const shown = s.type === 'list' ? (Array.isArray(s.value) ? s.value.join(', ') : '') : String(s.value ?? '');
    const v = draft[s.key] ?? shown;
    const changed = draft[s.key] !== undefined && draft[s.key] !== shown;
    const value = s.type === 'int' ? Number(v) : v;
    return (
      <form
        className="row policy-input"
        onSubmit={(e) => {
          e.preventDefault();
          if (changed) save(s.key, value);
        }}
      >
        <input
          className={s.type === 'int' ? 'policy-num' : ''}
          type={s.type === 'int' ? 'number' : 'text'}
          value={v}
          placeholder={s.type === 'list' ? 'company.com, other.org' : s.key === 'public_url' ? 'https://team.example.com' : ''}
          onChange={(e) => setDraft({ ...draft, [s.key]: e.target.value })}
        />
        {s.unit && <span className="muted small">{s.unit}</span>}
        {changed && <button className="primary-btn">Save</button>}
      </form>
    );
  };
  return (
    <Page title={title} sub={sub}>
      {groups.map((g) => (
        <div key={g} className="sec-block stack">
          <h4>{GROUPS[g].title}</h4>
          <p className="muted small" style={{ margin: '-4px 0 4px' }}>
            {GROUPS[g].sub}
          </p>
          {data.settings
            .filter((s) => s.group === g)
            .map((s) => (
              <div key={s.key} className={`policy-row ${s.key === 'maintenance' && s.value ? 'is-warn' : ''}`}>
                <div className="policy-text">
                  <b>{s.label}</b>
                  {s.help && <div className="muted small">{s.help}</div>}
                  <div>{src(s)}</div>
                </div>
                {control(s)}
              </div>
            ))}
        </div>
      ))}
    </Page>
  );
}

// ---------------------------------------------------------------- system: AI training data
function SysTraining({ notify }) {
  const [orgId, setOrgId] = useState('');
  const { data, error } = useLoad(`/system/training${orgId ? `?orgId=${orgId}` : ''}`);
  return (
    <Page
      title="AI training data"
      sub="Examples collected for fine-tuning your own model, and how complete each workspace's work data is. Super admins only: it contains task titles and chat text."
      actions={
        data && (
          <select value={data.orgId ?? ''} onChange={(e) => setOrgId(e.target.value)}>
            {data.workspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name} {w.kind === 'personal' ? '(personal)' : ''} · {w.tasks} tasks
              </option>
            ))}
          </select>
        )
      }
    >
      {error && <p className="error">{error}</p>}
      {!data ? (
        <p className="muted">Loading…</p>
      ) : !data.orgId ? (
        <p className="muted">No workspaces yet.</p>
      ) : (
        <div className="report report-embed">
          {data.dataHealth && <DataHealthSection n="1" d={data.dataHealth} />}
          <TrainingSection n="2" rows={data.readiness} notify={notify} base={`/system/training/${data.orgId}`} />
        </div>
      )}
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
      {e?.oauth && (
        <div className="sec-block stack">
          <h4>Sign in with Google / Microsoft</h4>
          <p className="muted small" style={{ margin: 0 }}>
            Turn on by adding GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET or MICROSOFT_CLIENT_ID / MICROSOFT_CLIENT_SECRET to server/.env and restarting. Register these redirect URLs with the provider:
          </p>
          <dl className="sys-facts">
            {e.oauth.map((o) => [
              <dt key={`${o.id}t`}>
                {o.id === 'google' ? 'Google' : 'Microsoft'} {o.on ? <span className="badge-on">On</span> : <span className="badge-off">Off</span>}
              </dt>,
              <dd key={`${o.id}d`}>
                <code>{o.callback}</code>
              </dd>,
            ])}
          </dl>
        </div>
      )}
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
  'user.verify_email': 'Confirmed an email',
  'training.export': 'Downloaded training data',
  account_created: 'Created an account',
  email_verified: 'Confirmed email',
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

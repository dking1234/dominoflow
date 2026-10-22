import { useEffect, useState } from 'react';
import { api } from '../api.js';
import Avatar from './Avatar.jsx';
import { Plus, Close, Users, Link, Flag } from './Icons.jsx';

const ROLES = ['admin', 'lead', 'member', 'viewer'];

/** People, teams, invites and workload in one place (Phase 3). */
export default function TeamView({ me, users, teams, warnings, onChanged, notify }) {
  const myRole = users.find((u) => u.id === me.id)?.role ?? me.role;
  const canManage = myRole === 'admin' || myRole === 'lead';
  const isAdmin = myRole === 'admin';
  const [calib, setCalib] = useState({});
  useEffect(() => {
    api('/calibration')
      .then((r) => setCalib(r.calibration))
      .catch(() => {});
  }, [users]);

  const run = async (fn, ok) => {
    try {
      const r = await fn();
      if (ok) notify(ok, 'success');
      await onChanged();
      return r;
    } catch (err) {
      notify(err.message, 'error');
      throw err;
    }
  };

  return (
    <div className="team-view">
      {warnings.length > 0 && (
        <section className="workload-warnings">
          {warnings.map((w, i) => (
            <div key={i} className={`warn-row k-${w.kind}`}>
              <Flag size={14} /> {w.message}
            </div>
          ))}
        </section>
      )}

      <section className="panel">
        <div className="sec-head">
          <h2>People</h2>
          <span className="muted small">{users.length} in this workspace</span>
        </div>
        <div className="people">
          {users.map((u) => (
            <Person key={u.id} u={u} me={me} isAdmin={isAdmin} run={run} calib={calib[u.id]} />
          ))}
        </div>
      </section>

      <div className="team-grid">
        <Teams teams={teams} users={users} me={me} myRole={myRole} canManage={canManage} isAdmin={isAdmin} run={run} />
        {canManage && <Invites teams={teams} isAdmin={isAdmin} run={run} notify={notify} />}
      </div>
    </div>
  );
}

function Person({ u, me, isAdmin, run, calib }) {
  const self = u.id === me.id;
  const canEdit = self || isAdmin;
  const [skillText, setSkillText] = useState('');
  const pct = Math.min(100, Math.round((u.openHours / Math.max(1, u.capacity_hours_week)) * 100));
  const over = u.openHours > u.capacity_hours_week;

  const patch = (body, ok) => run(() => api(`/users/${u.id}`, { method: 'PATCH', body }), ok);
  const addSkill = (e) => {
    e.preventDefault();
    const s = skillText.trim();
    if (!s) return;
    patch({ skills: [...(u.skills ?? []), s] }).then(() => setSkillText(''));
  };

  return (
    <div className="person">
      <Avatar name={u.name} src={u.avatar} size={36} />
      <div className="person-main">
        <div className="person-name">
          <b>{u.name}</b>
          {self && <span className="muted small"> (you)</span>}
          {isAdmin && !self ? (
            <select className="role-select" value={u.role} onChange={(e) => patch({ role: e.target.value }, 'Role updated')}>
              {ROLES.map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
          ) : (
            <span className={`role-tag r-${u.role}`}>{u.role}</span>
          )}
        </div>
        <div className="muted small">
          {u.email}
          {u.teams.length > 0 && <> · {u.teams.map((t) => `${t.name}${t.role === 'lead' ? ' (lead)' : ''}`).join(', ')}</>}
        </div>
        <div className="muted small calib" title="From finished dominoes with an estimate and logged minutes; used by forecasts">
          {calib?.calibrated
            ? `Usually takes ${calib.bias}× the estimate (${calib.samples} finished)`
            : 'No estimate history yet: forecasts assume estimates are right, ±35%'}
        </div>
        <div className="skills">
          {(u.skills ?? []).map((s) => (
            <span key={s} className="skill">
              {s}
              {canEdit && (
                <button title="Remove skill" onClick={() => patch({ skills: u.skills.filter((x) => x !== s) })}>
                  <Close size={10} />
                </button>
              )}
            </span>
          ))}
          {canEdit && (
            <form onSubmit={addSkill} className="skill-add">
              <input placeholder="+ skill" value={skillText} onChange={(e) => setSkillText(e.target.value)} maxLength={40} />
            </form>
          )}
        </div>
      </div>
      <div className="person-load" title={`${u.openHours}h of open work, ${u.openCount} open dominoes`}>
        <div className="load-bar">
          <span className={over ? 'over' : ''} style={{ width: `${pct}%` }} />
        </div>
        <span className={`small ${over ? 'overdue' : 'muted'}`}>
          {u.openHours}h /{' '}
          {canEdit ? (
            <input
              className="cap-input"
              type="number"
              min="1"
              max="100"
              defaultValue={u.capacity_hours_week}
              onBlur={(e) => {
                const v = Number(e.target.value);
                if (v && v !== u.capacity_hours_week) patch({ capacityHoursWeek: v }, 'Capacity updated');
              }}
            />
          ) : (
            u.capacity_hours_week
          )}
          h/week
        </span>
      </div>
    </div>
  );
}

function Teams({ teams, users, me, myRole, canManage, isAdmin, run }) {
  const [name, setName] = useState('');
  const [boards, setBoards] = useState({});

  useEffect(() => {
    teams.forEach((t) =>
      api(`/rewards/leaderboard?teamId=${t.id}`)
        .then((r) => setBoards((b) => ({ ...b, [t.id]: r.leaderboard })))
        .catch(() => {}),
    );
  }, [teams]);

  const create = (e) => {
    e.preventDefault();
    run(() => api('/teams', { method: 'POST', body: { name } }), `Team “${name}” created`).then(() => setName(''));
  };

  return (
    <section className="panel stack">
      <div className="sec-head">
        <h2>
          <Users size={13} /> Teams
        </h2>
      </div>
      {teams.length === 0 && <p className="muted small">No teams yet.{canManage ? ' Create one to share chains and work.' : ''}</p>}
      {teams.map((t) => {
        const iLead = myRole === 'admin' || myRole === 'lead' || t.members.some((m) => m.id === me.id && m.role === 'lead');
        const outside = users.filter((u) => !t.members.some((m) => m.id === u.id));
        return (
          <div key={t.id} className="team-card">
            <div className="team-head">
              <b>{t.name}</b>
              <span className="muted small">
                {t.open_dominoes} open · {t.fallen_dominoes} fallen
              </span>
              {isAdmin && (
                <button
                  className="icon-btn sm"
                  title="Delete team (dominoes stay)"
                  onClick={() => run(() => api(`/teams/${t.id}`, { method: 'DELETE' }), 'Team deleted')}
                >
                  <Close size={13} />
                </button>
              )}
            </div>
            <ul className="members">
              {t.members.map((m) => {
                const pts = boards[t.id]?.find((x) => x.id === m.id)?.points ?? 0;
                return (
                  <li key={m.id}>
                    <Avatar name={m.name} src={users.find((x) => x.id === m.id)?.avatar} size={24} />
                    <span className="grow">{m.name}</span>
                    <span className="muted small">{pts} pts</span>
                    {iLead ? (
                      <select
                        className="role-select"
                        value={m.role}
                        onChange={(e) =>
                          run(() => api(`/teams/${t.id}/members/${m.id}`, { method: 'PUT', body: { role: e.target.value } }))
                        }
                      >
                        <option value="lead">lead</option>
                        <option value="member">member</option>
                        <option value="viewer">viewer</option>
                      </select>
                    ) : (
                      <span className={`role-tag r-${m.role}`}>{m.role}</span>
                    )}
                    {iLead && (
                      <button
                        className="icon-btn sm"
                        title="Remove from team"
                        onClick={() => run(() => api(`/teams/${t.id}/members/${m.id}`, { method: 'DELETE' }))}
                      >
                        <Close size={12} />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
            {iLead && outside.length > 0 && (
              <select
                className="add-member"
                value=""
                onChange={(e) =>
                  e.target.value &&
                  run(() => api(`/teams/${t.id}/members/${e.target.value}`, { method: 'PUT', body: { role: 'member' } }), 'Added to team')
                }
              >
                <option value="">+ Add someone…</option>
                {outside.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        );
      })}
      {canManage && (
        <form className="row" onSubmit={create}>
          <input placeholder="New team name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} />
          <button className="chip-btn primary" disabled={!name.trim()}>
            <Plus size={13} /> Create
          </button>
        </form>
      )}
    </section>
  );
}

function Invites({ teams, isAdmin, run, notify }) {
  const [list, setList] = useState([]);
  const [form, setForm] = useState({ email: '', role: 'member', teamId: '' });
  const load = () => api('/invites').then((r) => setList(r.invites)).catch(() => {});
  useEffect(() => {
    load();
  }, []);

  const copy = async (link) => {
    try {
      await navigator.clipboard.writeText(link);
      notify('Invite link copied', 'success');
    } catch {
      window.prompt('Copy this invite link', link);
    }
  };

  const send = async (e) => {
    e.preventDefault();
    const r = await run(
      () => api('/invites', { method: 'POST', body: { email: form.email, role: form.role, teamId: form.teamId || undefined } }),
      'Invite created',
    ).catch(() => null);
    if (r) {
      setForm({ ...form, email: '' });
      await load();
      copy(r.invite.link);
    }
  };

  return (
    <section className="panel stack">
      <div className="sec-head">
        <h2>
          <Link size={13} /> Invite people
        </h2>
      </div>
      <form className="stack" onSubmit={send}>
        <input type="email" placeholder="name@example.com" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required />
        <div className="row">
          <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
            {(isAdmin ? ROLES : ROLES.filter((r) => r !== 'admin')).map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
          <select value={form.teamId} onChange={(e) => setForm({ ...form, teamId: e.target.value })}>
            <option value="">No team</option>
            {teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </div>
        <button className="primary">Create invite link</button>
        <p className="muted small">The link is copied for you to send by email or WhatsApp. It works once and expires in 14 days.</p>
      </form>
      {list.length > 0 && (
        <ul className="invites">
          {list.map((i) => (
            <li key={i.id}>
              <span className="grow clip">
                {i.email} <span className="muted small">· {i.role}{i.team_name ? ` · ${i.team_name}` : ''}</span>
              </span>
              <button className="chip-btn" onClick={() => copy(i.link)}>
                Copy link
              </button>
              <button
                className="icon-btn sm"
                title="Cancel invite"
                onClick={() => run(() => api(`/invites/${i.id}`, { method: 'DELETE' })).then(load)}
              >
                <Close size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

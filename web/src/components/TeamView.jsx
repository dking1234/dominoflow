import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import Avatar from './Avatar.jsx';
import { Plus, Close, Users, Link, Flag } from './Icons.jsx';

const ROLES = ['admin', 'lead', 'member', 'viewer', 'guest'];

/** People, teams, invites and workload in one place (Phase 3). */
export default function TeamView({ me, users, teams, warnings, dominoes = [], hasKids, onOpen, onChanged, notify }) {
  const myRole = users.find((u) => u.id === me.id)?.role ?? me.role;
  const canManage = myRole === 'admin' || myRole === 'lead';
  const isAdmin = myRole === 'admin';
  const [calib, setCalib] = useState({});
  useEffect(() => {
    api('/calibration')
      .then((r) => setCalib(r.calibration))
      .catch(() => {});
  }, [users]);

  // Who is on what: tasks assigned to each person, or owned by them when nobody is assigned.
  const work = useMemo(() => {
    const m = new Map();
    const add = (id, d) => (m.get(id) ?? m.set(id, []).get(id)).push(d);
    for (const d of dominoes) {
      if (hasKids?.has(d.id)) continue; // plans roll up from their steps; list the actual work
      if (d.assignees?.length) for (const a of d.assignees) add(a.id, d);
      else if (d.owner_id) add(d.owner_id, d);
    }
    return m;
  }, [dominoes, hasKids]);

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
            <Person key={u.id} u={u} me={me} isAdmin={isAdmin} run={run} calib={calib[u.id]} tasks={work.get(u.id) ?? []} onOpen={onOpen} />
          ))}
        </div>
      </section>

      <div className="team-grid">
        <Teams teams={teams} users={users} me={me} myRole={myRole} canManage={canManage} isAdmin={isAdmin} run={run} />
        {canManage && <Invites teams={teams} plans={dominoes.filter((d) => !d.parent_id && d.state !== 'fallen')} isAdmin={isAdmin} run={run} notify={notify} />}
        {canManage && <Guests run={run} onOpen={onOpen} />}
      </div>
    </div>
  );
}

function Person({ u, me, isAdmin, run, calib, tasks, onOpen }) {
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
        <PersonTasks tasks={tasks} onOpen={onOpen} />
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

function Invites({ teams, plans = [], isAdmin, run, notify }) {
  const [list, setList] = useState([]);
  const [form, setForm] = useState({ email: '', role: 'member', teamId: '', plans: [] });
  const guest = form.role === 'guest';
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
      () =>
        api('/invites', {
          method: 'POST',
          body: { email: form.email, role: form.role, ...(guest ? { dominoIds: form.plans } : { teamId: form.teamId || undefined }) },
        }),
      null,
    ).catch(() => null);
    if (r?.shared) {
      notify(`Shared with ${form.email} (already a guest here)`, 'success');
      setForm({ ...form, email: '', plans: [] });
      return;
    }
    if (r) {
      setForm({ ...form, email: '', plans: [] });
      await load();
      if (r.emailed) notify(`Invite emailed to ${r.invite.email}`, 'success');
      else {
        notify(`Invite created. ${r.emailNote ?? 'Email is not set up'}, so the link was copied for you to send.`, 'info');
        copy(r.invite.link);
      }
    }
  };

  const resend = async (i) => {
    const r = await run(() => api(`/invites/${i.id}/email`, { method: 'POST' }), null).catch(() => null);
    if (r) notify(r.emailed ? `Invite emailed again to ${i.email}` : r.emailNote ?? 'Email is not set up', r.emailed ? 'success' : 'info');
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
          {!guest && (
            <select value={form.teamId} onChange={(e) => setForm({ ...form, teamId: e.target.value })}>
              <option value="">No team</option>
              {teams.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          )}
        </div>
        {guest && (
          <div className="stack" style={{ gap: 6 }}>
            <span className="small">
              Guests see only these plans (and everything inside them), work only on tasks given to them, and can comment.
            </span>
            <div className="guest-plans">
              {plans.length === 0 && <span className="muted small">No open plans yet.</span>}
              {plans.map((p) => (
                <label key={p.id} className="check-row small">
                  <input
                    type="checkbox"
                    checked={form.plans.includes(p.id)}
                    onChange={(e) => setForm({ ...form, plans: e.target.checked ? [...form.plans, p.id] : form.plans.filter((x) => x !== p.id) })}
                  />
                  {p.title}
                </label>
              ))}
            </div>
          </div>
        )}
        <button className="primary" disabled={guest && !form.plans.length}>
          {guest ? 'Invite guest' : 'Send invite'}
        </button>
        <p className="muted small">We email the invite when email is set up; otherwise the link is copied for you to send by WhatsApp. It works once and expires in 14 days.</p>
      </form>
      {list.length > 0 && (
        <ul className="invites">
          {list.map((i) => (
            <li key={i.id}>
              <span className="grow clip">
                {i.email} <span className="muted small">· {i.role}{i.team_name ? ` · ${i.team_name}` : ''}</span>
              </span>
              <button className="chip-btn" onClick={() => resend(i)}>
                Email again
              </button>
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

/** Guests and the plans shared with each (remove access per plan). */
function Guests({ run, onOpen }) {
  const [list, setList] = useState(null);
  const load = () => api('/guests').then((r) => setList(r.guests)).catch(() => setList([]));
  useEffect(() => {
    load();
  }, []);
  if (!list?.length) return null;
  return (
    <section className="panel stack">
      <div className="sec-head">
        <h2>Guests</h2>
      </div>
      <p className="muted small" style={{ margin: 0 }}>People outside the team. They see only what is shared with them.</p>
      <ul className="invites">
        {list.map((g) => (
          <li key={g.id} style={{ alignItems: 'flex-start' }}>
            <div className="grow">
              <b>{g.name}</b> <span className="muted small">{g.email}</span>
              <div className="row" style={{ gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
                {g.plans.length === 0 && <span className="muted small">Nothing shared any more</span>}
                {g.plans.map((p) => (
                  <span key={p.id} className="team-chip">
                    <button className="link-btn" onClick={() => onOpen?.(p.id)}>
                      {p.title}
                    </button>
                    <button className="icon-btn sm" title="Stop sharing this plan" onClick={() => run(() => api(`/guests/${g.id}/plans/${p.id}`, { method: 'DELETE' })).then(load)}>
                      <Close size={10} />
                    </button>
                  </span>
                ))}
              </div>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

const STATE = { locked: 'Waiting', standing: 'To do', tipping: 'In progress', stalled: 'Stalled', blocked: 'Blocked', fallen: 'Done' };
const stateOf = (d) => (d.approval_requested_at ? { key: 'review', label: 'Sign-off' } : { key: d.state, label: STATE[d.state] ?? d.state });

/** The tasks on one person: open ones first (soonest due), then how many are done. */
function PersonTasks({ tasks, onOpen }) {
  const [all, setAll] = useState(false);
  const open = tasks
    .filter((d) => d.state !== 'fallen')
    .sort((a, b) => (a.due_at ? new Date(a.due_at) : Infinity) - (b.due_at ? new Date(b.due_at) : Infinity));
  const done = tasks.length - open.length;
  if (!tasks.length) return <div className="ptasks muted small">No tasks assigned</div>;
  const shown = all ? open : open.slice(0, 4);
  return (
    <div className="ptasks">
      <div className="ptasks-head small">
        <b>{open.length}</b> open{done > 0 && <span className="muted"> · {done} done</span>}
      </div>
      {shown.map((d) => {
        const st = stateOf(d);
        const overdue = d.due_at && new Date(d.due_at) < new Date();
        return (
          <button key={d.id} className="ptask" onClick={() => onOpen?.(d.id)} title="Open details">
            <span className={`ptask-state s-${st.key}`}>{st.label}</span>
            <span className="ptask-title">{d.title}</span>
            {d.due_at && (
              <span className={`small ${overdue ? 'overdue' : 'muted'}`}>
                {new Date(d.due_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
              </span>
            )}
          </button>
        );
      })}
      {open.length > 4 && (
        <button className="link-btn small" onClick={() => setAll((v) => !v)}>
          {all ? 'Show fewer' : `Show all ${open.length}`}
        </button>
      )}
    </div>
  );
}

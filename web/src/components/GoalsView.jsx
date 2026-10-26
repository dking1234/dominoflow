import { useEffect, useState } from 'react';
import { api } from '../api.js';

// Goals (outcomes measured by their plans) and the portfolio (every plan on one page).

const HEALTH = { on_track: 'On track', at_risk: 'At risk', off_track: 'Off track', done: 'Done', no_plans: 'No plans linked' };
const day = (d) => (d ? new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const pct = (x) => `${Math.round((x ?? 0) * 100)}%`;

export default function GoalsView({ me, onOpen, notify }) {
  const [tab, setTab] = useState('goals');
  const canEdit = ['admin', 'lead'].includes(me.role) || me.workspace?.kind === 'personal';
  return (
    <div className="goals-view stack">
      <div className="seg" style={{ alignSelf: 'flex-start' }}>
        <button className={tab === 'goals' ? 'on' : ''} onClick={() => setTab('goals')}>
          Goals
        </button>
        <button className={tab === 'portfolio' ? 'on' : ''} onClick={() => setTab('portfolio')}>
          Portfolio
        </button>
      </div>
      {tab === 'goals' ? <Goals canEdit={canEdit} onOpen={onOpen} notify={notify} /> : <Portfolio onOpen={onOpen} />}
    </div>
  );
}

function Bar({ value, health }) {
  return (
    <div className={`g-bar h-${health}`}>
      <span style={{ width: pct(value) }} />
    </div>
  );
}

function Goals({ canEdit, onOpen, notify }) {
  const [goals, setGoals] = useState(null);
  const [plans, setPlans] = useState([]);
  const [people, setPeople] = useState([]);
  const [form, setForm] = useState(null);
  const load = () => api('/goals').then((r) => setGoals(r.goals)).catch((e) => notify(e.message, 'error'));
  useEffect(() => {
    load();
    api('/dominoes').then((r) => setPlans(r.dominoes.filter((d) => !d.parent_id))).catch(() => {});
    api('/users').then((r) => setPeople(r.users)).catch(() => {});
  }, []);
  const save = async (e) => {
    e.preventDefault();
    const body = { title: form.title, description: form.description || null, dueAt: form.dueAt || null, ownerId: form.ownerId || null, planIds: form.planIds };
    try {
      await api(form.id ? `/goals/${form.id}` : '/goals', { method: form.id ? 'PATCH' : 'POST', body });
      setForm(null);
      load();
    } catch (err) {
      notify(err.message, 'error');
    }
  };
  const remove = async (g) => {
    if (!window.confirm(`Remove the goal "${g.title}"? Its plans stay.`)) return;
    await api(`/goals/${g.id}`, { method: 'DELETE' }).catch((e) => notify(e.message, 'error'));
    load();
  };
  if (!goals) return <p className="muted">Loading…</p>;
  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <p className="muted small" style={{ margin: 0 }}>
          A goal is an outcome with a date. Link the plans that deliver it; progress and the chance of making the date come from those plans.
        </p>
        {canEdit && !form && (
          <button className="primary-btn" onClick={() => setForm({ title: '', description: '', dueAt: '', ownerId: '', planIds: [] })}>
            New goal
          </button>
        )}
      </div>
      {form && (
        <form className="sec-block stack" onSubmit={save}>
          <h4>{form.id ? 'Edit goal' : 'New goal'}</h4>
          <input placeholder="Goal, e.g. 300 farmers registered in Dodoma by March" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required />
          <textarea rows={2} placeholder="Why it matters (optional)" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          <div className="rule-row">
            <label className="grow">
              <span className="small muted">Target date</span>
              <input type="date" value={form.dueAt} onChange={(e) => setForm({ ...form, dueAt: e.target.value })} />
            </label>
            <label className="grow">
              <span className="small muted">Owner</span>
              <select value={form.ownerId} onChange={(e) => setForm({ ...form, ownerId: e.target.value })}>
                <option value="">me</option>
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <span className="small muted">Plans that deliver it</span>
          <div className="guest-plans">
            {plans.map((p) => (
              <label key={p.id} className="check-row small">
                <input type="checkbox" checked={form.planIds.includes(p.id)} onChange={(e) => setForm({ ...form, planIds: e.target.checked ? [...form.planIds, p.id] : form.planIds.filter((x) => x !== p.id) })} />
                {p.title}
              </label>
            ))}
          </div>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="chip-btn" onClick={() => setForm(null)}>
              Cancel
            </button>
            <button className="primary-btn">{form.id ? 'Save' : 'Add goal'}</button>
          </div>
        </form>
      )}
      {goals.length === 0 && !form && <div className="empty">No goals yet.</div>}
      <div className="goal-grid">
        {goals.map((g) => (
          <article key={g.id} className={`goal-card h-${g.status}`}>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <b className="goal-title">{g.title}</b>
              <span className={`health-pill h-${g.status}`}>{HEALTH[g.status]}</span>
            </div>
            {g.description && <p className="muted small" style={{ margin: 0 }}>{g.description}</p>}
            <Bar value={g.progress} health={g.status} />
            <div className="muted small">
              {pct(g.progress)} done · {g.dueAt ? `target ${day(g.dueAt)}` : 'no date'}
              {g.chance != null && ` · ${pct(g.chance)} chance by then`}
              {g.ownerName && ` · ${g.ownerName}`}
            </div>
            <ul className="goal-plans">
              {g.plans.map((p) => (
                <li key={p.id}>
                  <button className="link-btn" onClick={() => onOpen(p.id)}>
                    {p.title}
                  </button>
                  <span className={`health-dot h-${p.health}`} title={HEALTH[p.health]} />
                  <span className="muted small">{pct(p.progress)}</span>
                </li>
              ))}
            </ul>
            {canEdit && (
              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button className="chip-btn" onClick={() => setForm({ id: g.id, title: g.title, description: g.description ?? '', dueAt: g.dueAt ? String(g.dueAt).slice(0, 10) : '', ownerId: g.ownerId ?? '', planIds: g.plans.map((p) => p.id) })}>
                  Edit
                </button>
                <button className="chip-btn" onClick={() => remove(g)}>
                  Remove
                </button>
              </div>
            )}
          </article>
        ))}
      </div>
    </>
  );
}

function Portfolio({ onOpen }) {
  const [data, setData] = useState(null);
  useEffect(() => {
    api('/portfolio').then(setData).catch(() => setData({ plans: [], summary: {} }));
  }, []);
  if (!data) return <p className="muted">Loading…</p>;
  const s = data.summary;
  return (
    <>
      <div className="sys-tiles">
        {[
          ['Plans', s.total],
          ['On track', s.onTrack, 'on_track'],
          ['At risk', s.atRisk, 'at_risk'],
          ['Off track', s.offTrack, 'off_track'],
          ['Done', s.done, 'done'],
        ].map(([k, v, h]) => (
          <div key={k} className={`sys-tile ${h ? `h-${h}` : ''}`}>
            <span className="muted small">{k}</span>
            <b>{v ?? 0}</b>
          </div>
        ))}
      </div>
      <div className="sys-table-wrap">
        <table className="sys-table">
          <thead>
            <tr>
              <th>Plan</th>
              <th>Health</th>
              <th>Progress</th>
              <th>Likely finish</th>
              <th>Deadline</th>
              <th>Risks</th>
              <th>Owner</th>
            </tr>
          </thead>
          <tbody>
            {data.plans.map((p) => (
              <tr key={p.id}>
                <td>
                  <button className="link-btn" style={{ fontSize: 14, textDecoration: 'none', color: 'inherit', fontWeight: 600 }} onClick={() => onOpen(p.id)}>
                    {p.title}
                  </button>
                  {p.goals?.length > 0 && <div className="muted small">Goal: {p.goals.join(', ')}</div>}
                </td>
                <td>
                  <span className={`health-pill h-${p.health}`}>{HEALTH[p.health]}</span>
                </td>
                <td style={{ minWidth: 140 }}>
                  <Bar value={p.progress} health={p.health} />
                  <span className="muted small">
                    {p.done}/{p.tasks} tasks
                  </span>
                </td>
                <td className="small">{p.state === 'fallen' ? `Done ${day(p.fell_at)}` : p.p50 ? `${day(p.p50)} (latest ${day(p.p90)})` : '—'}</td>
                <td className="small">
                  {day(p.due_at)}
                  {p.onTime != null && <div className="muted">{pct(p.onTime)} on time</div>}
                </td>
                <td className="small">{p.risks + p.stuck > 0 ? <span className="warn-text">{p.risks} risks · {p.stuck} stuck</span> : '—'}</td>
                <td className="small">{p.owner_name ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

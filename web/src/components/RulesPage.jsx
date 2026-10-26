import { useEffect, useState } from 'react';
import { api } from '../api.js';

// "When … then …" rules for a workspace (admins and leads).

const ACTIONS = {
  assign: 'Assign to',
  set_priority: 'Set priority',
  set_due: 'Set due date',
  set_stage: 'Move to stage',
  notify: 'Notify',
  comment: 'Add a comment',
  add_task: 'Add a follow-up task',
};
const PRIOS = ['urgent', 'high', 'normal', 'low'];
const LEVELS = ['objective', 'project', 'task', 'action'];
const blankAction = (type) =>
  ({ assign: { type, userIds: [] }, set_priority: { type, priority: 'high' }, set_due: { type, days: 2 }, set_stage: { type, stage: '' }, notify: { type, to: 'assignees', message: '' }, comment: { type, text: '' }, add_task: { type, title: '' } })[type];
const EMPTY = { name: '', trigger: 'fell', planId: '', conditions: { titleContains: '', priorities: [], levels: [] }, actions: [blankAction('notify')] };

function describe(rule, triggers, people) {
  const when = triggers.find((t) => t.key === rule.trigger)?.label ?? rule.trigger;
  const name = (id) => people.find((p) => p.id === id)?.name ?? 'someone';
  const then = rule.actions
    .map((a) =>
      a.type === 'assign'
        ? `assign ${a.userIds.map(name).join(', ')}`
        : a.type === 'set_priority'
          ? `make it ${a.priority}`
          : a.type === 'set_stage'
            ? `move to ${a.stage}`
            : a.type === 'set_due'
            ? `due in ${a.days} day${a.days === 1 ? '' : 's'}`
            : a.type === 'notify'
              ? `notify ${a.to === 'person' ? name(a.userId) : a.to}`
              : a.type === 'comment'
                ? 'add a comment'
                : `add "${a.title}"`,
    )
    .join(', then ');
  const where = rule.planTitle ? ` in ${rule.planTitle}` : '';
  const c = rule.conditions ?? {};
  const only = [c.titleContains && `title has "${c.titleContains}"`, c.priorities?.length && `priority ${c.priorities.join('/')}`, c.levels?.length && c.levels.join('/')].filter(Boolean).join(', ');
  return `${when}${where}${only ? ` (${only})` : ''} → ${then}`;
}

export default function RulesPage({ notify }) {
  const [data, setData] = useState(null);
  const [plans, setPlans] = useState([]);
  const [people, setPeople] = useState([]);
  const [form, setForm] = useState(null);
  const [stages, setStages] = useState([]);
  const load = () => api('/automations').then(setData).catch((e) => setData({ error: e.message }));
  useEffect(() => {
    load();
    api('/dominoes').then((r) => setPlans(r.dominoes.filter((d) => !d.parent_id))).catch(() => {});
    api('/users').then((r) => setPeople(r.users.filter((u) => u.role !== 'viewer'))).catch(() => {});
    api('/fields').then((r) => setStages(r.stages)).catch(() => {});
  }, []);

  const save = async (e) => {
    e.preventDefault();
    const c = form.conditions;
    const body = {
      name: form.name.trim(),
      trigger: form.trigger,
      planId: form.planId || null,
      conditions: { ...(c.titleContains.trim() ? { titleContains: c.titleContains.trim() } : {}), ...(c.priorities.length ? { priorities: c.priorities } : {}), ...(c.levels.length ? { levels: c.levels } : {}) },
      actions: form.actions.map((a) => (a.type === 'notify' && a.to !== 'person' ? { ...a, userId: undefined } : a)),
    };
    try {
      await api(form.id ? `/automations/${form.id}` : '/automations', { method: form.id ? 'PATCH' : 'POST', body });
      notify(form.id ? 'Rule saved' : 'Rule added. It runs from now on.', 'success');
      setForm(null);
      load();
    } catch (err) {
      notify(err.details?.[0] ? `${err.details[0].path?.join('.')}: ${err.details[0].message}` : err.message, 'error');
    }
  };
  const toggle = async (r) => {
    await api(`/automations/${r.id}`, { method: 'PATCH', body: { enabled: !r.enabled } }).catch((e) => notify(e.message, 'error'));
    load();
  };
  const remove = async (r) => {
    if (!window.confirm(`Delete the rule "${r.name}"?`)) return;
    await api(`/automations/${r.id}`, { method: 'DELETE' }).catch((e) => notify(e.message, 'error'));
    load();
  };
  const edit = (r) =>
    setForm({
      id: r.id,
      name: r.name,
      trigger: r.trigger,
      planId: r.planId ?? '',
      conditions: { titleContains: r.conditions?.titleContains ?? '', priorities: r.conditions?.priorities ?? [], levels: r.conditions?.levels ?? [] },
      actions: r.actions,
    });
  const setAction = (i, patch) => setForm({ ...form, actions: form.actions.map((a, j) => (j === i ? { ...a, ...patch } : a)) });
  const toggleIn = (list, v) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  if (data?.error) return <p className="error">{data.error}</p>;
  if (!data) return <p className="muted">Loading…</p>;
  return (
    <div className="settings-page stack">
      <div className="settings-head">
        <div>
          <h2>Rules</h2>
          <p className="muted small">Let DominoFlow do the routine steps: "when a task is finished, add the follow-up and tell the lead".</p>
        </div>
        {!form && (
          <button className="primary-btn" onClick={() => setForm(EMPTY)}>
            New rule
          </button>
        )}
      </div>

      {form && (
        <form className="sec-block stack rule-form" onSubmit={save}>
          <h4>{form.id ? 'Edit rule' : 'New rule'}</h4>
          <input placeholder="Name, e.g. Invoice after delivery" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
          <div className="rule-row">
            <b>When</b>
            <select value={form.trigger} onChange={(e) => setForm({ ...form, trigger: e.target.value })}>
              {data.triggers.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.label}
                </option>
              ))}
            </select>
            <span className="muted">in</span>
            <select value={form.planId} onChange={(e) => setForm({ ...form, planId: e.target.value })}>
              <option value="">any plan</option>
              {plans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
          </div>
          <details className="rule-only" open={Boolean(form.conditions.titleContains || form.conditions.priorities.length || form.conditions.levels.length)}>
            <summary className="small">Only if… (optional)</summary>
            <div className="stack" style={{ gap: 8, marginTop: 8 }}>
              <input placeholder="Title contains, e.g. bug" value={form.conditions.titleContains} onChange={(e) => setForm({ ...form, conditions: { ...form.conditions, titleContains: e.target.value } })} />
              <div className="day-pick">
                {PRIOS.map((p) => (
                  <button type="button" key={p} className={form.conditions.priorities.includes(p) ? 'on' : ''} onClick={() => setForm({ ...form, conditions: { ...form.conditions, priorities: toggleIn(form.conditions.priorities, p) } })}>
                    {p}
                  </button>
                ))}
              </div>
              <div className="day-pick">
                {LEVELS.map((l) => (
                  <button type="button" key={l} className={form.conditions.levels.includes(l) ? 'on' : ''} onClick={() => setForm({ ...form, conditions: { ...form.conditions, levels: toggleIn(form.conditions.levels, l) } })}>
                    {l}
                  </button>
                ))}
              </div>
            </div>
          </details>
          <b>Then</b>
          {form.actions.map((a, i) => (
            <div key={i} className="rule-row">
              <select value={a.type} onChange={(e) => setForm({ ...form, actions: form.actions.map((x, j) => (j === i ? blankAction(e.target.value) : x)) })}>
                {Object.entries(ACTIONS).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </select>
              {a.type === 'assign' && (
                <select value={a.userIds[0] ?? ''} onChange={(e) => setAction(i, { userIds: e.target.value ? [e.target.value] : [] })} required>
                  <option value="">choose a person…</option>
                  {people.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}
              {a.type === 'set_priority' && (
                <select value={a.priority} onChange={(e) => setAction(i, { priority: e.target.value })}>
                  {PRIOS.map((p) => (
                    <option key={p}>{p}</option>
                  ))}
                </select>
              )}
              {a.type === 'set_stage' && (
                <select value={a.stage} onChange={(e) => setAction(i, { stage: e.target.value })} required>
                  <option value="">{stages.length ? 'choose a stage…' : 'no stages yet (Fields & stages)'}</option>
                  {stages.map((st) => (
                    <option key={st}>{st}</option>
                  ))}
                </select>
              )}
              {a.type === 'set_due' && (
                <>
                  <input type="number" min="0" max="365" className="policy-num" value={a.days} onChange={(e) => setAction(i, { days: Number(e.target.value) })} />
                  <span className="muted small">days from then</span>
                </>
              )}
              {a.type === 'notify' && (
                <>
                  <select value={a.to} onChange={(e) => setAction(i, { to: e.target.value })}>
                    <option value="assignees">the people on it</option>
                    <option value="owner">its owner</option>
                    <option value="leads">admins and leads</option>
                    <option value="person">a person…</option>
                  </select>
                  {a.to === 'person' && (
                    <select value={a.userId ?? ''} onChange={(e) => setAction(i, { userId: e.target.value })} required>
                      <option value="">choose…</option>
                      {people.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  )}
                  <input placeholder="Message (optional)" value={a.message ?? ''} onChange={(e) => setAction(i, { message: e.target.value })} />
                </>
              )}
              {a.type === 'comment' && <input placeholder="Comment text" value={a.text} onChange={(e) => setAction(i, { text: e.target.value })} required />}
              {a.type === 'add_task' && <input placeholder="Task title, e.g. Send the invoice" value={a.title} onChange={(e) => setAction(i, { title: e.target.value })} required />}
              {form.actions.length > 1 && (
                <button type="button" className="chip-btn" onClick={() => setForm({ ...form, actions: form.actions.filter((_, j) => j !== i) })}>
                  Remove
                </button>
              )}
            </div>
          ))}
          {form.actions.length < 8 && (
            <button type="button" className="link-btn" onClick={() => setForm({ ...form, actions: [...form.actions, blankAction('notify')] })}>
              + and also…
            </button>
          )}
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="chip-btn" onClick={() => setForm(null)}>
              Cancel
            </button>
            <button className="primary-btn">{form.id ? 'Save rule' : 'Add rule'}</button>
          </div>
        </form>
      )}

      {data.rules.length === 0 && !form ? (
        <div className="sec-block stack">
          <p className="muted" style={{ margin: 0 }}>No rules yet. Ideas:</p>
          <ul className="small" style={{ margin: 0 }}>
            <li>When a task is finished in Website, add "Send the invoice" and notify admins and leads.</li>
            <li>When a task with "bug" is added, make it urgent, due in 2 days, assigned to QA.</li>
            <li>When a task is blocked, notify its owner.</li>
          </ul>
        </div>
      ) : (
        <ul className="dev-list">
          {data.rules.map((r) => (
            <li key={r.id} className={r.enabled ? '' : 'is-off'}>
              <div className="grow">
                <b>{r.name}</b> {!r.enabled && <span className="badge-off">Off</span>}
                <div className="muted small">{describe(r, data.triggers, people)}</div>
                <div className="muted small">
                  Ran {r.runCount} time{r.runCount === 1 ? '' : 's'}
                  {r.lastError ? <span className="warn-text"> · last problem: {r.lastError}</span> : ''}
                </div>
              </div>
              <button className="chip-btn" onClick={() => toggle(r)}>
                {r.enabled ? 'Turn off' : 'Turn on'}
              </button>
              <button className="chip-btn" onClick={() => edit(r)}>
                Edit
              </button>
              <button className="chip-btn danger" onClick={() => remove(r)}>
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

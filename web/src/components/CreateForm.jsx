import { useEffect, useState } from 'react';
import PriorityPicker from './PriorityPicker.jsx';

const EMPTY = { title: '', priority: 'normal', level: '', execRequired: 1, impact: 3, effortEstMin: '', dueAt: '', ownerId: '', teamId: '', skills: '', recurrence: '', remindAt: '', steps: '' };

export default function CreateForm({ dominoes, users, teams = [], parentId, onClearParent, onCreate }) {
  const [f, setF] = useState(EMPTY);
  const [parent, setParent] = useState('');
  useEffect(() => setParent(parentId || ''), [parentId]);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  async function submit(e) {
    e.preventDefault();
    const body = {
      title: f.title.trim(),
      execRequired: Number(f.execRequired) || 1,
      ...(f.steps.trim() ? { execSteps: f.steps.split('\n').map((s) => s.trim()).filter(Boolean) } : {}),
      impact: Number(f.impact),
      priority: f.priority,
      ...(parent ? { parentId: parent } : {}),
      ...(f.level ? { level: f.level } : {}),
      ...(f.effortEstMin ? { effortEstMin: Number(f.effortEstMin) } : {}),
      ...(f.dueAt ? { dueAt: new Date(`${f.dueAt}T17:00:00`).toISOString() } : {}),
      ...(f.ownerId ? { ownerId: f.ownerId } : {}),
      ...(f.teamId ? { teamId: f.teamId } : {}),
      ...(f.skills.trim() ? { skills: f.skills.split(',').map((s) => s.trim()).filter(Boolean) } : {}),
      ...(f.recurrence ? { recurrence: f.recurrence } : {}),
      ...(f.remindAt ? { remindAt: new Date(f.remindAt).toISOString() } : {}),
    };
    try {
      await onCreate(body);
      setF({ ...EMPTY, level: f.level, teamId: f.teamId });
    } catch {
      /* toast already shown */
    }
  }

  const open = dominoes.filter((d) => d.state !== 'fallen');

  return (
    <form className="panel stack" onSubmit={submit}>
      <h2>New domino</h2>
      <input placeholder="What needs to fall?" value={f.title} onChange={set('title')} required />
      <div className="stack" style={{ gap: 6 }}>
        <span className="small muted">Priority</span>
        <PriorityPicker value={f.priority} onChange={(priority) => setF({ ...f, priority })} />
      </div>
      <label>
        Inside
        <select
          value={parent}
          onChange={(e) => {
            setParent(e.target.value);
            if (!e.target.value) onClearParent();
          }}
        >
          <option value="">— top level —</option>
          {open.map((d) => (
            <option key={d.id} value={d.id}>
              {d.level[0].toUpperCase()} · {d.title}
            </option>
          ))}
        </select>
      </label>
      <div className="row">
        <label>
          Level
          <select value={f.level} onChange={set('level')}>
            <option value="">auto</option>
            <option value="objective">Objective</option>
            <option value="project">Project</option>
            <option value="task">Task</option>
            <option value="action">Action</option>
          </select>
        </label>
        <label>
          Executions
          <input type="number" min="1" value={f.execRequired} onChange={set('execRequired')} />
        </label>
      </div>
      {(Number(f.execRequired) > 1 || f.steps) && (
        <label>
          What is each execution? <span className="muted">one per line (optional)</span>
          <textarea
            rows={Math.min(6, Math.max(2, Number(f.execRequired) || 2))}
            placeholder={'Call farmer 1\nCall farmer 2'}
            value={f.steps}
            onChange={(e) => {
              const n = e.target.value.split('\n').filter((s) => s.trim()).length;
              setF({ ...f, steps: e.target.value, execRequired: Math.max(Number(f.execRequired) || 1, n) });
            }}
          />
        </label>
      )}
      <label>
        Impact <span className="muted">{f.impact} / 6 · how much the parent needs it</span>
        <input type="range" min="1" max="6" value={f.impact} onChange={set('impact')} />
      </label>
      <div className="row">
        <label>
          Effort (min)
          <input type="number" min="1" placeholder="30" value={f.effortEstMin} onChange={set('effortEstMin')} />
        </label>
        <label>
          Due
          <input type="date" value={f.dueAt} onChange={set('dueAt')} />
        </label>
      </div>
      {users.length > 1 && (
        <label>
          Owner
          <select value={f.ownerId} onChange={set('ownerId')}>
            <option value="">me</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {teams.length > 0 && !parent && (
        <label>
          Team
          <select value={f.teamId} onChange={set('teamId')}>
            <option value="">No team</option>
            {teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="row">
        <label>
          Repeats
          <select value={f.recurrence} onChange={set('recurrence')} title="A repeating domino is a habit: it stands back up each day or week">
            <option value="">No</option>
            <option value="daily">Every day</option>
            <option value="weekdays">Weekdays</option>
            <option value="weekly">Every week</option>
          </select>
        </label>
        <label>
          Remind me
          <input type="datetime-local" value={f.remindAt} onChange={set('remindAt')} />
        </label>
      </div>
      <label>
        Skills needed <span className="muted">(optional, comma separated)</span>
        <input placeholder="e.g. gis, reporting" value={f.skills} onChange={set('skills')} />
      </label>
      <button className="primary">Place domino</button>
    </form>
  );
}

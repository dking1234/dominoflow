import { useEffect, useState } from 'react';
import { api } from '../api.js';

// Custom fields and stages for a workspace (admins).

const TYPES = { text: 'Text', number: 'Number', choice: 'Choice (list)', date: 'Date', person: 'Person', checkbox: 'Yes / no' };

export default function FieldsPage({ notify }) {
  const [data, setData] = useState(null);
  const [f, setF] = useState({ name: '', type: 'text', options: '' });
  const [stages, setStages] = useState('');
  const load = () =>
    api('/fields')
      .then((r) => {
        setData(r);
        setStages(r.stages.join(', '));
      })
      .catch((e) => notify(e.message, 'error'));
  useEffect(() => {
    load();
  }, []);

  const add = async (e) => {
    e.preventDefault();
    try {
      await api('/fields', {
        method: 'POST',
        body: { name: f.name, type: f.type, ...(f.type === 'choice' ? { options: f.options.split(',').map((x) => x.trim()).filter(Boolean) } : {}) },
      });
      setF({ name: '', type: 'text', options: '' });
      notify('Field added', 'success');
      load();
    } catch (err) {
      notify(err.message, 'error');
    }
  };
  const remove = async (field) => {
    if (!window.confirm(`Delete the field "${field.name}" and its values on every task?`)) return;
    await api(`/fields/${field.id}`, { method: 'DELETE' }).catch((e) => notify(e.message, 'error'));
    load();
  };
  const saveStages = async (e) => {
    e.preventDefault();
    try {
      const r = await api('/stages', { method: 'PUT', body: { stages: stages.split(',').map((x) => x.trim()).filter(Boolean) } });
      setStages(r.stages.join(', '));
      notify('Stages saved', 'success');
    } catch (err) {
      notify(err.message, 'error');
    }
  };
  if (!data) return <p className="muted">Loading…</p>;
  return (
    <div className="settings-page stack">
      <div className="settings-head">
        <div>
          <h2>Fields & stages</h2>
          <p className="muted small">Add the details your team tracks on every task, and the steps work moves through before it's done.</p>
        </div>
      </div>
      <form className="sec-block stack" onSubmit={saveStages}>
        <h4>Stages</h4>
        <p className="muted small" style={{ margin: 0 }}>
          The steps a task moves through while it's being worked on, in order, separated by commas (up to 8). "Done" is automatic when the task is finished.
        </p>
        <div className="row">
          <input placeholder="e.g. Design, In review, QA" value={stages} onChange={(e) => setStages(e.target.value)} />
          <button className="primary-btn">Save stages</button>
        </div>
        {data.stages.length > 0 && (
          <div className="stage-flow">
            {data.stages.map((s) => (
              <span key={s} className="stage-chip">
                {s}
              </span>
            ))}
            <span className="stage-chip done">Done</span>
          </div>
        )}
      </form>
      <div className="sec-block stack">
        <h4>Custom fields</h4>
        {data.fields.length === 0 ? (
          <p className="muted small" style={{ margin: 0 }}>None yet. Examples: Region (choice), Cost in TZS (number), Client (text), Checked by (person).</p>
        ) : (
          <ul className="dev-list">
            {data.fields.map((x) => (
              <li key={x.id}>
                <div className="grow">
                  <b>{x.name}</b> <span className="muted small">· {TYPES[x.type]}</span>
                  {x.type === 'choice' && <div className="muted small">{x.options.join(' · ')}</div>}
                </div>
                <button className="chip-btn danger" onClick={() => remove(x)}>
                  Delete
                </button>
              </li>
            ))}
          </ul>
        )}
        <form className="rule-row" onSubmit={add}>
          <input placeholder="Field name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required maxLength={40} />
          <select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>
            {Object.entries(TYPES).map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
          {f.type === 'choice' && <input placeholder="Options, comma separated" value={f.options} onChange={(e) => setF({ ...f, options: e.target.value })} required />}
          <button className="primary-btn">Add field</button>
        </form>
      </div>
    </div>
  );
}

/** Stage picker and field editors inside the task viewer. */
export function TaskFields({ d, users = [], onChanged, notify }) {
  const [defs, setDefs] = useState(null);
  useEffect(() => {
    api('/fields').then(setDefs).catch(() => setDefs({ fields: [], stages: [] }));
  }, []);
  if (!defs || (!defs.fields.length && !defs.stages.length)) return null;
  const values = d.fields ?? {};
  const setValue = async (fid, v) => {
    try {
      await api(`/dominoes/${d.id}/fields`, { method: 'PUT', body: { values: { [fid]: v === '' ? null : v } } });
      onChanged();
    } catch (err) {
      notify(err.message, 'error');
    }
  };
  const setStage = async (s) => {
    try {
      await api(`/dominoes/${d.id}/stage`, { method: 'PUT', body: { stage: s || null } });
      onChanged();
    } catch (err) {
      notify(err.message, 'error');
    }
  };
  return (
    <section className="task-fields">
      {defs.stages.length > 0 && d.state !== 'fallen' && (
        <label>
          <span className="small muted">Stage</span>
          <select value={d.stage ?? ''} onChange={(e) => setStage(e.target.value)}>
            <option value="">—</option>
            {defs.stages.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
      )}
      {defs.fields.map((f) => {
        const v = values[f.id];
        return (
          <label key={f.id}>
            <span className="small muted">{f.name}</span>
            {f.type === 'choice' ? (
              <select value={v ?? ''} onChange={(e) => setValue(f.id, e.target.value)}>
                <option value="">—</option>
                {f.options.map((o) => (
                  <option key={o}>{o}</option>
                ))}
              </select>
            ) : f.type === 'person' ? (
              <select value={v ?? ''} onChange={(e) => setValue(f.id, e.target.value)}>
                <option value="">—</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
            ) : f.type === 'checkbox' ? (
              <input type="checkbox" checked={Boolean(v)} onChange={(e) => setValue(f.id, e.target.checked)} style={{ width: 'auto' }} />
            ) : (
              <input
                type={f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : 'text'}
                defaultValue={v ?? ''}
                key={`${d.id}-${f.id}-${v ?? ''}`}
                onBlur={(e) => e.target.value !== String(v ?? '') && setValue(f.id, f.type === 'number' && e.target.value !== '' ? Number(e.target.value) : e.target.value)}
              />
            )}
          </label>
        );
      })}
    </section>
  );
}

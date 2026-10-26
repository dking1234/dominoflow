import { useEffect, useState } from 'react';
import { api } from '../api.js';
import CreateForm from './CreateForm.jsx';
import { Close } from './Icons.jsx';

export default function CreateModal({ open, onClose, onTemplateUsed, notify, ...formProps }) {
  const [tab, setTab] = useState('blank');
  useEffect(() => {
    if (open) setTab('blank');
  }, [open]);
  if (!open) return null;
  return (
    <div className="modal-overlay" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <button className="icon-btn ghost modal-close" onClick={onClose} title="Close">
          <Close size={16} />
        </button>
        {!formProps.parentId && onTemplateUsed && (
          <div className="seg" style={{ margin: '0 0 10px' }}>
            <button className={tab === 'blank' ? 'on' : ''} onClick={() => setTab('blank')}>
              Blank
            </button>
            <button className={tab === 'template' ? 'on' : ''} onClick={() => setTab('template')}>
              From a template
            </button>
          </div>
        )}
        {tab === 'template' && !formProps.parentId ? <TemplatePicker onUsed={onTemplateUsed} notify={notify} /> : <CreateForm {...formProps} />}
      </div>
    </div>
  );
}

function TemplatePicker({ onUsed, notify }) {
  const [list, setList] = useState(null);
  const [pick, setPick] = useState(null);
  const [title, setTitle] = useState('');
  const [start, setStart] = useState(new Date().toISOString().slice(0, 10));
  const [busy, setBusy] = useState(false);
  const load = () => api('/templates').then((r) => setList(r.templates)).catch(() => setList([]));
  useEffect(() => {
    load();
  }, []);
  const use = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api(`/templates/${pick.id}/use`, { method: 'POST', body: { title: title.trim() || undefined, start } });
      notify?.(`"${title.trim() || pick.name}" created from the template`, 'success');
      onUsed(r.id);
    } catch (err) {
      notify?.(err.message, 'error');
      setBusy(false);
    }
  };
  const remove = async (t) => {
    if (!window.confirm(`Delete the template "${t.name}"? Plans made from it stay.`)) return;
    await api(`/templates/${t.id}`, { method: 'DELETE' }).catch((e) => notify?.(e.message, 'error'));
    load();
  };
  if (!list) return <p className="muted">Loading…</p>;
  if (pick) {
    return (
      <form className="panel stack" onSubmit={use}>
        <h2>{pick.name}</h2>
        <p className="muted small" style={{ margin: 0 }}>
          {pick.description || 'Saved from a plan.'} {pick.taskCount} tasks, with their steps, links and due dates.
        </p>
        <label>
          Name of the new plan
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={pick.name} />
        </label>
        <label>
          Starts on <span className="muted small">(due dates count from this day)</span>
          <input type="date" value={start} onChange={(e) => setStart(e.target.value)} required />
        </label>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <button type="button" className="chip-btn" onClick={() => setPick(null)}>
            ← Templates
          </button>
          <button className="primary" disabled={busy}>
            {busy ? 'Creating…' : 'Create plan'}
          </button>
        </div>
      </form>
    );
  }
  return (
    <div className="panel stack">
      <h2>Start from a template</h2>
      <div className="tpl-grid">
        {list.map((t) => (
          <div key={t.id} className="tpl-card">
            <button className="tpl-main" onClick={() => (setPick(t), setTitle(''))}>
              <b>{t.name}</b>
              <span className="muted small">{t.description || (t.createdBy ? `Saved by ${t.createdBy}` : '')}</span>
              <span className="muted small">
                {t.taskCount} tasks {t.builtin ? '· built in' : ''}
              </span>
            </button>
            {!t.builtin && (
              <button className="icon-btn sm" title="Delete template" onClick={() => remove(t)}>
                <Close size={11} />
              </button>
            )}
          </div>
        ))}
      </div>
      <p className="muted small" style={{ margin: 0 }}>Save your own: open a plan → ⋮ → Save as template.</p>
    </div>
  );
}

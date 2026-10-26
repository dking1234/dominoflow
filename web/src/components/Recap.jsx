import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Close, Sparkle } from './Icons.jsx';

// Daily recap card (Today view) and the meeting notes → tasks dialog.

export function RecapCard({ personal, refreshKey, onOpen, onNotes }) {
  const [scope, setScope] = useState(personal ? 'me' : 'workspace');
  const [hours, setHours] = useState(24);
  const [data, setData] = useState(null);
  const [ai, setAi] = useState(false);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const load = (useAi = ai, fresh = false) => {
    setBusy(true);
    return api(`/recap?scope=${scope}&hours=${hours}${useAi ? '&ai=1' : ''}${fresh ? '&fresh=1' : ''}`)
      .then(setData)
      .catch(() => {})
      .finally(() => setBusy(false));
  };
  useEffect(() => {
    load();
  }, [scope, hours, refreshKey]);
  if (!data) return null;
  const list = (title, xs, cls = '') =>
    xs.length > 0 && (
      <div className="recap-list">
        <span className={`small ${cls || 'muted'}`}>{title}</span>
        {xs.map((x) => (
          <button key={x.id} className="link-btn recap-item" onClick={() => onOpen(x.id)}>
            {x.title}
            {x.plan && <span className="muted small"> · {x.plan}</span>}
          </button>
        ))}
      </div>
    );
  return (
    <section className="recap-card">
      <div className="recap-head">
        <b>{hours === 24 ? 'Last 24 hours' : 'Last 7 days'}</b>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {!personal && (
            <div className="seg sm">
              <button className={scope === 'workspace' ? 'on' : ''} onClick={() => setScope('workspace')}>
                Everyone
              </button>
              <button className={scope === 'me' ? 'on' : ''} onClick={() => setScope('me')}>
                Mine
              </button>
            </div>
          )}
          <div className="seg sm">
            <button className={hours === 24 ? 'on' : ''} onClick={() => setHours(24)}>
              Day
            </button>
            <button className={hours === 168 ? 'on' : ''} onClick={() => setHours(168)}>
              Week
            </button>
          </div>
          {data.aiAvailable && (
            <button
              className={`chip-btn ${ai ? 'on' : ''}`}
              disabled={busy}
              title={ai ? 'Write it again' : 'Let the AI write the recap'}
              onClick={() => {
                setAi(true);
                load(true, ai);
              }}
            >
              <Sparkle size={12} /> {busy && ai ? 'Writing…' : ai ? 'Rewrite' : 'AI recap'}
            </button>
          )}
          <button className="chip-btn" onClick={onNotes} title="Paste meeting notes and turn the action items into tasks">
            Meeting notes → tasks
          </button>
        </div>
      </div>
      <p className="recap-text">{data.text}</p>
      {data.by === 'ai' && <span className="muted small">Written by the AI from the facts below.</span>}
      <button className="link-btn small" onClick={() => setOpen(!open)}>
        {open ? 'Hide details' : 'Show details'}
      </button>
      {open && (
        <div className="recap-grid">
          {list('Finished', data.finished, 'ok-text')}
          {list('Started', data.started)}
          {list('Ready to start', data.ready)}
          {list('Stuck', data.blocked, 'warn-text')}
          {list('Overdue', data.overdue, 'warn-text')}
          {list('Due in 2 days', data.dueSoon)}
        </div>
      )}
    </section>
  );
}

export function NotesModal({ open, parentId, plans, users, me, onClose, onDone, notify }) {
  const [text, setText] = useState('');
  const [items, setItems] = useState(null);
  const [by, setBy] = useState('');
  const [aiAvailable, setAiAvailable] = useState(false);
  const [dest, setDest] = useState(parentId ?? '');
  const [newTitle, setNewTitle] = useState('');
  const [saveNotes, setSaveNotes] = useState(true);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setItems(null);
      setDest(parentId ?? '');
      setNewTitle('');
    }
  }, [open, parentId]);
  if (!open) return null;
  const find = async (useAi) => {
    setBusy(true);
    try {
      const r = await api('/notes/actions', { method: 'POST', body: { text, ai: useAi } });
      setItems(r.items.map((i) => ({ ...i, keep: true })));
      setBy(r.by);
      setAiAvailable(r.aiAvailable);
      if (!r.items.length) notify('No action items found. Try one per line, like "- Asha will send the list by Friday".', 'info');
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const create = async () => {
    const keep = items.filter((i) => i.keep && i.title.trim());
    if (!keep.length) return notify('Tick at least one item', 'error');
    setBusy(true);
    try {
      const r = await api('/notes/tasks', {
        method: 'POST',
        body: {
          parentId: dest || null,
          newPlanTitle: dest ? null : newTitle.trim() || `Meeting follow-ups ${new Date().toLocaleDateString()}`,
          items: keep.map((i) => ({ title: i.title.trim(), ownerId: i.ownerId || null, dueAt: i.dueAt || null })),
          notes: text,
          saveNotes,
        },
      });
      notify(`${r.created} task${r.created === 1 ? '' : 's'} created`, 'success');
      setText('');
      onDone(r.parentId);
    } catch (err) {
      notify(err.message, 'error');
      setBusy(false);
      return;
    }
    setBusy(false);
  };
  const set = (k, patch) => setItems(items.map((x, j) => (j === k ? { ...x, ...patch } : x)));
  return (
    <div className="modal-overlay" onMouseDown={onClose}>
      <div className="modal wide" onMouseDown={(e) => e.stopPropagation()}>
        <button className="icon-btn ghost modal-close" onClick={onClose} title="Close">
          <Close size={16} />
        </button>
        <div className="panel stack">
          <h2>Meeting notes → tasks</h2>
          {!items ? (
            <>
              <p className="muted small" style={{ margin: 0 }}>
                Paste your notes. Lines like "- Asha will send the supplier list by Friday" or "Action: book the venue (John)" become tasks with an owner and a due date. You check everything before anything is created.
              </p>
              <textarea rows={12} value={text} onChange={(e) => setText(e.target.value)} placeholder={'Weekly sync\n- Asha will send the supplier list by Friday\n- John: book the venue tomorrow\nAction: draft the press release by 3 Nov'} autoFocus />
              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button className="chip-btn" disabled={busy || text.trim().length < 3} onClick={() => find(false)}>
                  Find action items
                </button>
                <button className="primary-btn" disabled={busy || text.trim().length < 3} onClick={() => find(true)} title="Uses the AI when one is set up; otherwise the same as Find">
                  <Sparkle size={12} /> {busy ? 'Reading…' : 'Read with AI'}
                </button>
              </div>
            </>
          ) : (
            <>
              <p className="muted small" style={{ margin: 0 }}>
                {items.length} found {by === 'ai' ? 'by the AI' : aiAvailable ? 'by the rules (the AI was not used or did not answer)' : 'by the rules'}. Fix anything, untick what isn't a task.
              </p>
              <div className="notes-items">
                {items.map((i, k) => (
                  <div key={k} className={`notes-item ${i.keep ? '' : 'off'}`}>
                    <input type="checkbox" checked={i.keep} onChange={(e) => set(k, { keep: e.target.checked })} style={{ width: 'auto' }} />
                    <input className="grow" value={i.title} onChange={(e) => set(k, { title: e.target.value })} />
                    <select value={i.ownerId ?? ''} onChange={(e) => set(k, { ownerId: e.target.value || null })}>
                      <option value="">{me?.name ? 'Me' : 'No one'}</option>
                      {users.filter((u) => u.id !== me?.id).map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name}
                        </option>
                      ))}
                    </select>
                    <input type="date" value={i.dueAt ?? ''} onChange={(e) => set(k, { dueAt: e.target.value || null })} />
                  </div>
                ))}
                <button className="link-btn small" onClick={() => setItems([...items, { title: '', ownerId: null, dueAt: null, keep: true }])}>
                  + Add a line
                </button>
              </div>
              <div className="rule-row">
                <label className="grow">
                  <span className="small muted">Put the tasks in</span>
                  <select value={dest} onChange={(e) => setDest(e.target.value)}>
                    <option value="">A new plan…</option>
                    {plans.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.title}
                      </option>
                    ))}
                  </select>
                </label>
                {!dest && (
                  <label className="grow">
                    <span className="small muted">New plan name</span>
                    <input value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="Meeting follow-ups" />
                  </label>
                )}
              </div>
              <label className="check-row small">
                <input type="checkbox" checked={saveNotes} onChange={(e) => setSaveNotes(e.target.checked)} style={{ width: 'auto' }} />
                Keep the notes on the plan's Doc tab
              </label>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <button className="chip-btn" onClick={() => setItems(null)}>
                  ← Edit notes
                </button>
                <button className="primary-btn" disabled={busy} onClick={create}>
                  {busy ? 'Creating…' : `Create ${items.filter((i) => i.keep).length} tasks`}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

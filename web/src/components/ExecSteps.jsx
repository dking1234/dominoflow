import { useState } from 'react';
import { Check, Pencil } from './Icons.jsx';

const shortDate = (t) => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/** The label of execution i: what was logged, else the step's name, else "Execution i". */
export const stepLabel = (d, i) => d.executions?.[i]?.note || d.exec_steps?.[i] || `Execution ${i + 1}`;

/**
 * Each execution of a domino: what it is, who did it when, and the next one to do.
 * Compact by default (last two done + next three); `full` lists every step and adds a note box for logging.
 */
export default function ExecSteps({ d, canWork, onAct, full = false }) {
  const [all, setAll] = useState(full);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const total = d.exec_required;
  const done = Math.min(d.exec_done, total);
  const steps = d.exec_steps ?? [];
  const logs = d.executions ?? [];
  const rows = Array.from({ length: total }, (_, i) => ({ i, done: i < done, label: stepLabel(d, i), log: i < done ? logs[i] : null }));
  const from = all ? 0 : Math.max(0, done - 2);
  const to = all ? total : Math.min(total, done + 3);

  const log = async (withNote) => {
    setBusy(true);
    try {
      await onAct(`/dominoes/${d.id}/executions`, withNote && note.trim() ? { note: note.trim() } : {});
      setNote('');
    } catch {
      /* toast shown */
    } finally {
      setBusy(false);
    }
  };
  const save = (e) => {
    e.preventDefault();
    onAct(`/dominoes/${d.id}`, { execSteps: text.split('\n').map((s) => s.trim()) }, 'PATCH')
      .then(() => setEditing(false))
      .catch(() => {});
  };

  if (editing) {
    return (
      <form className={`exec-steps editing ${full ? 'full' : ''}`} onSubmit={save}>
        <span className="exec-head">Name each execution, one per line</span>
        <textarea rows={Math.min(10, total + 1)} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="chip-btn" onClick={() => setEditing(false)}>
            Cancel
          </button>
          <button className="primary-btn">Save</button>
        </div>
      </form>
    );
  }
  return (
    <div className={`exec-steps ${full ? 'full' : ''}`}>
      <div className="exec-head">
        <span>
          Executions · {done}/{total}
        </span>
        <button
          className="icon-btn ghost sm"
          title="Name the executions"
          onClick={() => {
            setText(Array.from({ length: Math.max(total, steps.length) }, (_, i) => steps[i] ?? '').join('\n'));
            setEditing(true);
          }}
        >
          <Pencil size={12} />
        </button>
      </div>
      {from > 0 && (
        <button className="exec-more" onClick={() => setAll(true)}>
          ✓ {from} earlier done
        </button>
      )}
      {rows.slice(from, to).map((r) => {
        const isNext = r.i === done;
        return (
          <div key={r.i} className={`exec-row ${r.done ? 'done' : ''} ${isNext ? 'next' : ''}`}>
            <span className="exec-box">{r.done ? <Check size={11} /> : r.i + 1}</span>
            <span className="exec-label" title={r.log ? `${r.label} · ${r.log.by ?? 'someone'}, ${new Date(r.log.at).toLocaleString()}` : r.label}>
              {r.label}
            </span>
            {r.log && <span className="exec-meta">{full ? `${r.log.by ?? ''} · ${shortDate(r.log.at)}` : shortDate(r.log.at)}</span>}
            {isNext && canWork && !full && (
              <button className="exec-log" title={`Log: ${r.label}`} onClick={() => log(false)} disabled={busy}>
                Done
              </button>
            )}
          </div>
        );
      })}
      {to < total && (
        <button className="exec-more" onClick={() => setAll(true)}>
          +{total - to} more
        </button>
      )}
      {all && !full && total > 5 && (
        <button className="exec-more" onClick={() => setAll(false)}>
          Show less
        </button>
      )}
      {full && canWork && done < total && (
        <form
          className="exec-note"
          onSubmit={(e) => {
            e.preventDefault();
            log(true);
          }}
        >
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder={`Note for “${stepLabel(d, done)}” (optional)`} maxLength={300} />
          <button className="primary-btn" disabled={busy}>
            <Check size={14} /> Log it
          </button>
        </form>
      )}
    </div>
  );
}

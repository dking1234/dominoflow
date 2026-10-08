import { useState } from 'react';
import { Close, Clock, Repeat } from './Icons.jsx';

const pad = (n) => String(n).padStart(2, '0');
/** ISO -> value for <input type="datetime-local"> in local time. */
export const toLocalInput = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const at = (days, h, m = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(h, m, 0, 0);
  return d;
};

// Repeat and reminder settings for one domino.
export default function ScheduleModal({ domino, hasKids, onSave, onClose }) {
  const [recurrence, setRecurrence] = useState(domino.recurrence ?? '');
  const [remind, setRemind] = useState(toLocalInput(domino.remind_at));
  const [busy, setBusy] = useState(false);

  const quick = [
    ['In 1 hour', new Date(Date.now() + 3600e3)],
    ['This evening', at(0, 18)],
    ['Tomorrow 9:00', at(1, 9)],
  ].filter(([, d]) => d > new Date());

  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await onSave({
        recurrence: recurrence || null,
        remindAt: remind ? new Date(remind).toISOString() : null,
      });
      onClose();
    } catch {
      setBusy(false);
    }
  };

  return (
    <div className="modal-overlay" onMouseDown={onClose}>
      <form className="modal panel stack sched" onMouseDown={(e) => e.stopPropagation()} onSubmit={save}>
        <div className="modal-head">
          <h3>Repeat &amp; remind</h3>
          <button type="button" className="icon-btn ghost" onClick={onClose} title="Close">
            <Close size={16} />
          </button>
        </div>
        <p className="muted small clip">{domino.title}</p>

        <label>
          <span className="lbl">
            <Repeat size={14} /> Repeats
          </span>
          <select value={recurrence} onChange={(e) => setRecurrence(e.target.value)} disabled={hasKids}>
            <option value="">Doesn't repeat</option>
            <option value="daily">Every day</option>
            <option value="weekdays">Weekdays (Mon–Fri)</option>
            <option value="weekly">Every week</option>
          </select>
          {hasKids ? (
            <span className="muted small">Only dominoes without sub-dominoes can repeat.</span>
          ) : (
            <span className="muted small">A repeating domino is a habit: after it falls it stands back up the next {recurrence === 'weekly' ? 'week' : 'day'} and your streak grows.</span>
          )}
        </label>

        <label>
          <span className="lbl">
            <Clock size={14} /> Remind me
          </span>
          <input type="datetime-local" value={remind} onChange={(e) => setRemind(e.target.value)} />
          <span className="row wrap">
            {quick.map(([label, d]) => (
              <button type="button" key={label} className="chip-btn" onClick={() => setRemind(toLocalInput(d.toISOString()))}>
                {label}
              </button>
            ))}
            {remind && (
              <button type="button" className="chip-btn ghost" onClick={() => setRemind('')}>
                No reminder
              </button>
            )}
          </span>
          {recurrence && remind && <span className="muted small">Repeats at this time {recurrence === 'weekly' ? 'every week' : recurrence === 'weekdays' ? 'on weekdays' : 'every day'}.</span>}
        </label>

        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="chip-btn" onClick={onClose}>
            Cancel
          </button>
          <button className="primary-btn" disabled={busy}>
            Save
          </button>
        </div>
      </form>
    </div>
  );
}

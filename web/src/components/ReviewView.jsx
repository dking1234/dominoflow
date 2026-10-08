import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { Check, Chevron, Repeat, Review, Timer } from './Icons.jsx';

const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const fmt = (iso, opts = { month: 'short', day: 'numeric' }) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', opts);
const when = (ts) => new Date(ts).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });

// Weekly review: what fell, what slipped, focus time, habits, and three questions to close the week.
export default function ReviewView({ refreshKey, onOpen, notify }) {
  const [week, setWeek] = useState(null); // null = this week
  const [r, setR] = useState(null);
  const [form, setForm] = useState({ wins: '', blockers: '', nextFocus: '' });
  const [saving, setSaving] = useState(false);

  const load = useCallback(
    () =>
      api(`/review${week ? `?week=${week}` : ''}`)
        .then((x) => {
          setR(x);
          setForm({ wins: x.reflection.wins, blockers: x.reflection.blockers, nextFocus: x.reflection.nextFocus });
        })
        .catch((err) => notify(err.message, 'error')),
    [week, notify],
  );
  useEffect(() => {
    load();
  }, [load, refreshKey]);

  if (!r) return <div className="review"><p className="muted pad">Loading review…</p></div>;

  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const x = await api('/review', { method: 'PUT', body: { weekStart: r.weekStart, ...form } });
      setR(x);
      notify('Review saved', 'success');
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const onTimePct = r.onTime.total ? Math.round((r.onTime.hits / r.onTime.total) * 100) : null;
  const keptPct = r.picks.picked ? Math.round((r.picks.kept / r.picks.picked) * 100) : null;
  const hours = (m) => (m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`);

  return (
    <div className="review">
      <section className="review-head">
        <div>
          <p className="eyebrow">
            <Review size={14} /> Weekly review
          </p>
          <h2>
            {fmt(r.weekStart)} – {fmt(r.weekEnd, { month: 'short', day: 'numeric', year: 'numeric' })}
          </h2>
        </div>
        <div className="row">
          <button className="chip-btn" onClick={() => setWeek(addDays(r.weekStart, -7))} title="Previous week">
            <Chevron size={13} style={{ transform: 'rotate(180deg)' }} /> Previous
          </button>
          <button className="chip-btn" onClick={() => setWeek(null)} disabled={r.isCurrent}>
            This week
          </button>
          <button className="chip-btn" onClick={() => setWeek(addDays(r.weekStart, 7))} disabled={r.isCurrent} title="Next week">
            Next <Chevron size={13} />
          </button>
        </div>
      </section>

      <section className="stat-row">
        <Stat value={r.fellCount} label="dominoes fell" />
        <Stat value={r.points.settled} label="points earned" sub={r.points.pending ? `+${r.points.pending} awaiting verification` : null} />
        <Stat value={onTimePct === null ? '—' : `${onTimePct}%`} label="on time" sub={r.onTime.total ? `${r.onTime.hits} of ${r.onTime.total} with a due date` : 'no due dates'} />
        <Stat value={hours(r.focus.minutes)} label="focused" sub={`${r.focus.sessions} block${r.focus.sessions === 1 ? '' : 's'}`} />
        <Stat value={keptPct === null ? '—' : `${keptPct}%`} label="today's picks kept" sub={r.picks.picked ? `${r.picks.kept} of ${r.picks.picked} over ${r.picks.days} day${r.picks.days === 1 ? '' : 's'}` : 'none picked'} />
      </section>

      <div className="review-cols">
        <section className="today-card">
          <h3>
            <Check size={15} /> Fell this week
          </h3>
          {r.fell.length === 0 ? (
            <p className="muted small">Nothing yet{r.isCurrent ? ' — there is still time.' : '.'}</p>
          ) : (
            <ul className="plain-list">
              {r.fell.map((d) => (
                <li key={d.id}>
                  <button className="link" onClick={() => onOpen(d.id)}>{d.title}</button>
                  <span className="muted small">
                    {when(d.fell_at)}
                    {d.onTime === true ? ' · on time' : d.onTime === false ? ' · late' : ''}
                    {d.recurrence ? ' · habit' : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}

          {r.slipped.length > 0 && (
            <>
              <h3 className="mt">Slipped</h3>
              <ul className="plain-list">
                {r.slipped.map((d) => (
                  <li key={d.id}>
                    <button className="link" onClick={() => onOpen(d.id)}>{d.title}</button>
                    <span className="muted small warn-text">due {when(d.due_at)}{d.state === 'fallen' ? ' · fell late' : ''}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>

        <section className="today-card">
          <h3>
            <Repeat size={15} /> Habits
          </h3>
          {r.habits.length === 0 ? (
            <p className="muted small">No habits yet.</p>
          ) : (
            r.habits.map((h) => (
              <div key={h.id} className="habit-bar">
                <div className="habit-top">
                  <span className="habit-title">{h.title}</span>
                  <span className="muted small">
                    {h.done}/{h.target}
                  </span>
                </div>
                <div className="hbar" role="progressbar" aria-valuemin={0} aria-valuemax={h.target} aria-valuenow={h.done}>
                  <div style={{ width: `${Math.min(100, (h.done / h.target) * 100)}%` }} />
                </div>
              </div>
            ))
          )}
          <h3 className="mt">
            <Timer size={15} /> Focus
          </h3>
          <p className="muted small">
            {r.focus.sessions
              ? `${hours(r.focus.minutes)} across ${r.focus.sessions} block${r.focus.sessions === 1 ? '' : 's'}, ${r.focus.completed} run to the end.`
              : 'No focus blocks this week. Start one from Today.'}
          </p>
        </section>
      </div>

      <form className="today-card reflect" onSubmit={save}>
        <h3>Close the week</h3>
        <label>
          What went well?
          <textarea rows={3} value={form.wins} onChange={(e) => setForm({ ...form, wins: e.target.value })} maxLength={4000} />
        </label>
        <label>
          What got in the way?
          <textarea rows={3} value={form.blockers} onChange={(e) => setForm({ ...form, blockers: e.target.value })} maxLength={4000} />
        </label>
        <label>
          What's the one thing to push next week?
          <textarea rows={2} value={form.nextFocus} onChange={(e) => setForm({ ...form, nextFocus: e.target.value })} maxLength={4000} />
        </label>
        <div className="row" style={{ justifyContent: 'flex-end', alignItems: 'center' }}>
          {r.reflection.updatedAt && <span className="muted small">Saved {when(r.reflection.updatedAt)}</span>}
          <button className="primary-btn" disabled={saving}>{saving ? 'Saving…' : 'Save review'}</button>
        </div>
      </form>
    </div>
  );
}

function Stat({ value, label, sub }) {
  return (
    <div className="stat">
      <span className="stat-value">{value}</span>
      <span className="stat-label">{label}</span>
      {sub && <span className="stat-sub muted small">{sub}</span>}
    </div>
  );
}

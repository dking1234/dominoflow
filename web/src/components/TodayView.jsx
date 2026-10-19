import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { Bolt, Check, Close, Plus, Repeat, Target, Timer } from './Icons.jsx';

const MAX = 3;
const REPEAT = { daily: 'every day', weekdays: 'weekdays', weekly: 'every week' };
const fmtDay = (iso) =>
  new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

// Today: the three dominoes you commit to knocking down, plus your habits for the day.
export default function TodayView({ refreshKey, onAct, onFocusMode, onOpen, notify }) {
  const [t, setT] = useState(null);
  const [rewards, setRewards] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    () =>
      Promise.all([api('/today'), api('/rewards/me').catch(() => null)])
        .then(([today, r]) => {
          setT(today);
          if (r) setRewards(r);
        })
        .catch((err) => notify(err.message, 'error')),
    [notify],
  );
  useEffect(() => {
    load();
  }, [load, refreshKey]);

  const save = async (ids) => {
    setBusy(true);
    try {
      setT(await api('/today', { method: 'PUT', body: { dominoIds: ids } }));
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  if (!t) return <div className="today"><p className="muted pad">Loading today…</p></div>;

  const ids = t.picks.map((p) => p.id);
  const full = ids.length >= MAX;
  const add = (id) => !full && save([...ids, id]);
  const remove = (id) => save(ids.filter((x) => x !== id));
  const doneNow = (id) => onAct(`/dominoes/${id}/executions`, {}).then(load).catch(() => {});
  const allDone = t.picks.length > 0 && t.done === t.picks.length;

  return (
    <div className="today">
      <section className="today-head">
        <div>
          <p className="eyebrow">{fmtDay(t.day)}</p>
          <h2>{allDone ? 'All three down. Nice work.' : t.picks.length ? 'Knock these down today' : 'Pick up to three for today'}</h2>
          <p className="muted">
            Choose the dominoes that matter most. Everything else can wait until these fall.
          </p>
        </div>
        <Ring done={t.done} total={Math.max(t.picks.length, 1)} label={`${t.done}/${t.picks.length || MAX}`} />
      </section>

      <section className="today-stats">
        <StatCard value={`${t.done}/${t.picks.length || 0}`} label="Today's picks" tone="accent" />
        <StatCard value={`${t.habits.filter((h) => h.doneNow).length}/${t.habits.length}`} label="Habits done" tone="purple" />
        <StatCard value={rewards ? `${rewards.streak}d` : '—'} label="Streak" tone="gold" sub={rewards ? `×${rewards.momentum.toFixed(1)} momentum` : undefined} />
        <StatCard value={rewards ? rewards.points : '—'} label="Points" tone="green" sub={rewards ? `level ${rewards.level}` : undefined} />
        <StatCard value={rewards ? rewards.falls : '—'} label="Total fallen" tone="blue" />
      </section>

      <section className="today-slots">
        {Array.from({ length: MAX }, (_, i) => {
          const d = t.picks[i];
          if (!d) {
            return (
              <div key={`empty-${i}`} className="slot empty">
                <span className="slot-n">{i + 1}</span>
                <span className="muted">Pick from the suggestions below</span>
              </div>
            );
          }
          const fallen = d.state === 'fallen';
          const workable = ['standing', 'tipping', 'stalled'].includes(d.state);
          return (
            <div key={d.id} className={`slot ${fallen ? 'fallen' : ''}`}>
              <span className="slot-n">{fallen ? <Check size={15} /> : i + 1}</span>
              <button className="slot-main" onClick={() => onOpen(d.id)} title="Open on the board">
                <span className="slot-title">{d.title}</span>
                <span className="slot-sub muted">
                  {d.parent_title ? `in ${d.parent_title} · ` : ''}
                  {d.exec_done}/{d.exec_required} · impact {d.impact}
                  {d.state === 'locked' ? ' · waiting on another domino' : ''}
                </span>
              </button>
              <div className="slot-actions">
                {workable && (
                  <>
                    <button className="chip-btn" onClick={() => onFocusMode(d)} title="Focus on this one">
                      <Timer size={14} /> Focus
                    </button>
                    <button className="chip-btn primary" onClick={() => doneNow(d.id)} title="Log one execution">
                      <Check size={14} /> {d.exec_required - d.exec_done > 1 ? '+1' : 'Done'}
                    </button>
                  </>
                )}
                <button className="icon-btn ghost sm" onClick={() => remove(d.id)} title="Remove from today" disabled={busy}>
                  <Close size={14} />
                </button>
              </div>
            </div>
          );
        })}
      </section>

      <div className="today-cols">
        <section className="today-card">
          <h3>
            <Bolt size={15} /> Suggested
          </h3>
          {t.carryOver.length > 0 && (
            <>
              <p className="sub-head">Still standing from earlier this week</p>
              {t.carryOver.map((d) => (
                <PickRow key={d.id} d={d} onAdd={add} disabled={full || busy} note="carry over" />
              ))}
              <p className="sub-head">Highest leverage now</p>
            </>
          )}
          {t.suggestions.map((d) => (
            <PickRow key={d.id} d={d} onAdd={add} disabled={full || busy} note={d.reason} />
          ))}
          {t.suggestions.length === 0 && t.carryOver.length === 0 && (
            <p className="muted small">Nothing open is yours yet. Add a domino from the board.</p>
          )}
          {full && <p className="muted small">Today is full. Remove one to swap it.</p>}
        </section>

        <section className="today-card">
          <h3>
            <Repeat size={15} /> Habits
          </h3>
          {t.habits.length === 0 ? (
            <p className="muted small">
              No habits yet. Create a domino and set <b>Repeats</b> to daily, weekdays or weekly; it stands back up on its own each
              period, and your streak grows each time it falls.
            </p>
          ) : (
            t.habits.map((h) => (
              <div key={h.id} className={`habit ${h.doneNow ? 'done' : ''}`}>
                <div className="habit-top">
                  <span className="habit-title">{h.title}</span>
                  <span className={`streak ${h.streak > 0 ? 'live' : ''}`} title={`Best streak: ${h.best}`}>
                    <Bolt size={12} /> {h.streak}
                  </span>
                </div>
                <div className="habit-strip" aria-label={`Last ${h.history.length} ${h.recurrence === 'weekly' ? 'weeks' : 'days'}`}>
                  {h.history.map((x) => (
                    <span key={x.period} className={x.done ? 'on' : ''} title={`${x.period}${x.done ? ' · done' : ''}`} />
                  ))}
                </div>
                <div className="habit-foot">
                  <span className="muted small">{REPEAT[h.recurrence]}</span>
                  {h.doneNow ? (
                    <span className="small ok">
                      <Check size={13} /> done {h.recurrence === 'weekly' ? 'this week' : 'today'}
                    </span>
                  ) : (
                    <button className="chip-btn" onClick={() => doneNow(h.id)} disabled={h.state === 'locked'}>
                      <Check size={13} /> Done
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </section>
      </div>
    </div>
  );
}

function StatCard({ value, label, sub, tone = 'accent' }) {
  return (
    <div className={`tstat t-${tone}`}>
      <span className="tstat-value">{value}</span>
      <span className="tstat-label">{label}</span>
      {sub ? <span className="tstat-sub">{sub}</span> : null}
    </div>
  );
}

function PickRow({ d, onAdd, disabled, note }) {
  return (
    <div className="pick-row">
      <div className="pick-text">
        <span className="pick-title">{d.title}</span>
        {note && <span className="muted small">{note}</span>}
      </div>
      <button className="chip-btn" onClick={() => onAdd(d.id)} disabled={disabled} title="Add to today">
        <Plus size={13} /> Today
      </button>
    </div>
  );
}

export function Ring({ done, total, label, size = 84 }) {
  const r = (size - 10) / 2;
  const c = 2 * Math.PI * r;
  const frac = Math.min(1, total ? done / total : 0);
  return (
    <div className="ring" style={{ width: size, height: size }} role="img" aria-label={`${done} of ${total} done`}>
      <svg width={size} height={size}>
        <circle cx={size / 2} cy={size / 2} r={r} className="ring-bg" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          className="ring-fg"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - frac)}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <span className="ring-label">
        <Target size={14} />
        {label}
      </span>
    </div>
  );
}

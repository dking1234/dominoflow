import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { Check, Close, Timer } from './Icons.jsx';

const PRESETS = [15, 25, 50];
const fmt = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

// Focus mode: one domino, a countdown, nothing else. Time is measured from timestamps so it stays right
// when the tab is in the background. Finished (or stopped) blocks are logged for the weekly review.
export default function FocusMode({ domino, onAct, onClose, notify }) {
  const [length, setLength] = useState(25);
  const [endsAt, setEndsAt] = useState(null); // running: ms timestamp
  const [left, setLeft] = useState(25 * 60); // seconds remaining (also while paused)
  const [spent, setSpent] = useState(0); // focused seconds in this block so far
  const [finished, setFinished] = useState(false);
  const startedAt = useRef(null);
  const logged = useRef(false);

  const running = endsAt !== null;
  const elapsedNow = () => spent + (running ? (Date.now() - startedAt.current) / 1000 : 0);

  const log = useCallback(
    async (completed) => {
      const minutes = Math.round(elapsedNow() / 60);
      if (logged.current || minutes < 1) return;
      logged.current = true;
      try {
        await api('/focus-sessions', { method: 'POST', body: { dominoId: domino.id, minutes, completed } });
      } catch {
        /* focus logging is best-effort */
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [domino.id, spent, running],
  );

  useEffect(() => {
    if (!running) return undefined;
    const tick = () => {
      const s = Math.max(0, (endsAt - Date.now()) / 1000);
      setLeft(s);
      if (s <= 0) {
        setSpent((x) => x + (Date.now() - startedAt.current) / 1000);
        setEndsAt(null);
        setFinished(true);
      }
    };
    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [running, endsAt]);

  useEffect(() => {
    if (!finished) return;
    log(true);
    try {
      if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
        new Notification('Focus block done', { body: domino.title });
      }
    } catch {
      /* notifications unavailable */
    }
  }, [finished, log, domino.title]);

  useEffect(() => {
    document.title = running ? `${fmt(left)} · ${domino.title}` : 'DominoFlow';
    return () => {
      document.title = 'DominoFlow';
    };
  }, [running, left, domino.title]);

  const start = () => {
    startedAt.current = Date.now();
    setEndsAt(Date.now() + left * 1000);
    setFinished(false);
  };
  const pause = () => {
    setSpent((x) => x + (Date.now() - startedAt.current) / 1000);
    setEndsAt(null);
  };
  const pick = (m) => {
    if (running) return;
    setLength(m);
    setLeft(m * 60);
    setFinished(false);
  };
  const close = async () => {
    await log(finished);
    onClose();
  };
  const markDone = async () => {
    await log(true);
    try {
      await onAct(`/dominoes/${domino.id}/executions`, {});
      onClose();
    } catch {
      /* toast shown by onAct */
    }
  };

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') close();
      if (e.key === ' ' && e.target === document.body) {
        e.preventDefault();
        running ? pause() : start();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const frac = 1 - left / (length * 60);
  const size = 260;
  const r = 118;
  const c = 2 * Math.PI * r;

  return (
    <div className="focus-overlay" role="dialog" aria-label={`Focus on ${domino.title}`}>
      <button className="icon-btn ghost focus-close" onClick={close} title="Leave focus mode (Esc)">
        <Close size={18} />
      </button>
      <div className="focus-body">
        <p className="eyebrow">
          <Timer size={14} /> Focus
        </p>
        <h2 className="focus-title">{domino.title}</h2>
        {domino.parent_title && <p className="muted">in {domino.parent_title}</p>}

        <div className="focus-clock" style={{ width: size, height: size }}>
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
          <span className="focus-time" aria-live="polite">
            {finished ? 'Done' : fmt(left)}
          </span>
        </div>

        <div className="focus-presets" role="radiogroup" aria-label="Length">
          {PRESETS.map((m) => (
            <button key={m} role="radio" aria-checked={length === m} className={length === m ? 'on' : ''} onClick={() => pick(m)} disabled={running}>
              {m} min
            </button>
          ))}
        </div>

        <div className="row focus-actions">
          {finished ? (
            <button
              className="chip-btn"
              onClick={() => {
                logged.current = false; // a fresh block, logged on its own
                setSpent(0);
                pick(length);
              }}
            >
              Another block
            </button>
          ) : running ? (
            <button className="chip-btn" onClick={pause}>Pause</button>
          ) : (
            <button className="primary-btn" onClick={start}>{left < length * 60 ? 'Resume' : 'Start'}</button>
          )}
          <button className="chip-btn primary" onClick={markDone}>
            <Check size={14} /> Mark done
          </button>
        </div>
        <p className="muted small">Space to start or pause · Esc to leave. Focus time shows up in your weekly review.</p>
      </div>
    </div>
  );
}

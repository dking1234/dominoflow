import { Component, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check } from './Icons.jsx';

const CONFETTI_COLORS = ['#f6c15a', '#39cf8e', '#4f8cff', '#c084fc', '#ef5b5b', '#2dd4bf'];

// three.js + the physics engine live in a separate chunk (see the preload below).
const loadCanvas = () => import('../celebrate/DominoCanvas.jsx');
const DominoCanvas = lazy(loadCanvas);

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
let webgl2;
const canUse3D = () => {
  if (reducedMotion()) return false;
  if (webgl2 === undefined) {
    try {
      const gl = document.createElement('canvas').getContext('webgl2');
      webgl2 = Boolean(gl);
      gl?.getExtension('WEBGL_lose_context')?.loseContext(); // don't hold on to a probe context
    } catch {
      webgl2 = false;
    }
  }
  return webgl2;
};

// Fetch that chunk quietly once the board is idle, so the first celebration doesn't wait on it.
if (typeof window !== 'undefined') {
  const idle = window.requestIdleCallback ?? ((fn) => setTimeout(fn, 1500));
  setTimeout(() => idle(() => canUse3D() && loadCanvas().catch(() => {})), 4000);
}

/** If anything in the 3D scene fails, fall back to the CSS animation instead of breaking the card. */
class Fallback3D extends Component {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** The original CSS domino run (also the reduced-motion and no-WebGL version). */
function CssRun() {
  return (
    <div className="domino-run" aria-hidden="true">
      {Array.from({ length: 5 }, (_, i) => (
        <span key={i} className="drun-tile" style={{ animationDelay: `${i * 0.13}s` }}>
          <span className="drun-pip" />
          <span className="drun-pip" />
        </span>
      ))}
    </div>
  );
}

function Stats({ fell, unlocked, points }) {
  const stats = [`${fell} fell`];
  if (unlocked) stats.push(`${unlocked} unlocked`);
  if (points) stats.push(`${points > 0 ? '+' : ''}${points} pts`);
  return (
    <div className="celebrate-stats">
      {stats.map((s, i) => (
        <span key={i} className="cstat">{s}</span>
      ))}
    </div>
  );
}

// Celebration when completing a task knocks a domino down.
//  • Every task: a short 3D chain of real physics dominoes topples across the card (longer when more
//    fell; it splits and runs on when follow-on work was unlocked), then a check + the cascade summary.
//  • A whole plan completed: a full-screen cinematic chain, then the summary.
// Click anywhere / Esc to close; reduced-motion or no WebGL gets the simple CSS version.
export default function FallCelebration({ data, onClose }) {
  if (!data) return null;
  return data.finale && canUse3D() ? (
    <PlanFinale key={data.id} data={data} onClose={onClose} />
  ) : (
    <TaskBurst key={data.id} data={data} onClose={onClose} />
  );
}

function useEscape(onClose) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
}

function TaskBurst({ data, onClose }) {
  const { fell = 1, unlocked = 0, points = 0, title, finale } = data;
  const use3D = useMemo(canUse3D, []);
  const [chainDone, setChainDone] = useState(!use3D);
  useEscape(onClose);

  // Stay up until the chain has finished plus a beat to read the summary (at least 3.4 s).
  const opened = useRef(performance.now());
  useEffect(() => {
    if (!chainDone) return undefined;
    const t = setTimeout(onClose, Math.max(1800, 3400 - (performance.now() - opened.current)));
    return () => clearTimeout(t);
  }, [chainDone, onClose]);
  // Safety net if the 3D chain never reports back.
  useEffect(() => {
    const t = setTimeout(onClose, 9000);
    return () => clearTimeout(t);
  }, [onClose]);

  const confetti = useMemo(
    () =>
      Array.from({ length: 16 }, (_, i) => ({
        left: `${Math.round(Math.random() * 100)}%`,
        delay: `${(Math.random() * 0.5).toFixed(2)}s`,
        duration: `${(1.1 + Math.random() * 0.8).toFixed(2)}s`,
        color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
        rot: `${Math.round(Math.random() * 360)}deg`,
      })),
    [],
  );

  return (
    <div className="celebrate-overlay" onClick={onClose} role="dialog" aria-label="Task completed">
      <div className={`celebrate-card${use3D ? ' has-3d' : ''}`} onClick={(e) => e.stopPropagation()}>
        {chainDone && (
          <div className="confetti" aria-hidden="true">
            {confetti.map((c, i) => (
              <span key={i} style={{ left: c.left, background: c.color, animationDelay: c.delay, animationDuration: c.duration, '--rot': c.rot }} />
            ))}
          </div>
        )}

        {use3D ? (
          <Fallback3D fallback={<CssRun />}>
            <Suspense fallback={<div className="domino-stage3d" />}>
              <DominoCanvas
                className="domino-stage3d"
                mode="burst"
                fell={fell}
                unlocked={unlocked}
                onDone={() => setChainDone(true)}
                onFail={() => setChainDone(true)}
              />
            </Suspense>
          </Fallback3D>
        ) : (
          <CssRun />
        )}

        <div className={`celebrate-check${use3D && !chainDone ? ' waiting' : ''}`}>
          <Check size={22} />
        </div>
        <h3 className="celebrate-title">
          {finale ? `Plan complete${finale.title ? `: "${finale.title}"` : ''}` : title ? `"${title}" fell!` : 'Domino fell!'}
        </h3>
        <p className="celebrate-sub">Task completed — the chain reacts.</p>
        <Stats fell={fell} unlocked={unlocked} points={points} />
        <button className="primary-btn" onClick={onClose}>Keep going</button>
      </div>
    </div>
  );
}

function PlanFinale({ data, onClose }) {
  const { fell = 1, unlocked = 0, points = 0, finale } = data;
  const [progress, setProgress] = useState({ fallen: 0, n: 0 });
  const [done, setDone] = useState(false);
  const stage = useRef(null);
  const last = useRef(-1);
  useEscape(onClose);

  const onProgress = useCallback((f, n) => {
    if (f !== last.current) {
      last.current = f;
      setProgress({ fallen: f, n });
    }
  }, []);
  const skip = () => {
    stage.current?.finishNow();
    setDone(true);
  };

  return (
    <div className="finale-overlay" role="dialog" aria-label="Plan completed">
      <Fallback3D fallback={null}>
        <Suspense fallback={null}>
          <DominoCanvas
            className="finale-canvas"
            mode="finale"
            stageRef={stage}
            onProgress={onProgress}
            onDone={() => setDone(true)}
            onFail={onClose}
          />
        </Suspense>
      </Fallback3D>

      <div className="finale-head">
        <span className="finale-kicker">Plan complete</span>
        {finale?.title && <span className="finale-title">{finale.title}</span>}
      </div>
      {!done && (
        <div className="finale-bar">
          <span className="finale-count">
            <b>{progress.fallen}</b>/{progress.n || '…'}
          </span>
          <button className="ghost-btn" onClick={skip}>Skip</button>
        </div>
      )}

      {done && (
        <div className="finale-card" role="status">
          <div className="celebrate-check"><Check size={22} /></div>
          <h3 className="celebrate-title">{finale?.title ? `"${finale.title}" is done` : 'Plan complete'}</h3>
          <p className="celebrate-sub">Every domino in this plan has fallen.</p>
          <Stats fell={fell} unlocked={unlocked} points={points} />
          <button className="primary-btn" onClick={onClose}>Keep going</button>
        </div>
      )}
    </div>
  );
}

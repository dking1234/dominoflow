import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import { Calendar, Flag, Check } from './Icons.jsx';

export const fmtDay = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

/** On track / at risk / unlikely: icon + label, never color alone. */
export function ChanceBadge({ onTime }) {
  if (onTime === null || onTime === undefined) return <span className="chance none">No deadline</span>;
  const pct = Math.round(onTime * 100);
  const s = onTime >= 0.7 ? ['good', 'On track', Check] : onTime >= 0.4 ? ['warn', 'At risk', Flag] : ['bad', 'Unlikely', Flag];
  const Icon = s[2];
  return (
    <span className={`chance ${s[0]}`} title={`Finishes by the deadline in ${pct}% of simulated runs`}>
      <Icon size={12} /> {s[1]} · {pct}%
    </span>
  );
}

export function driverText(d) {
  if (!d) return null;
  if (d.personName && d.waitsForPersonDays >= 0.5) {
    return `The finish date is set by ${d.personName}'s queue: “${d.title}” waits ${d.waitsForPersonDays} days for them.`;
  }
  return `The finish date is set by “${d.title}”${d.personName ? ` (${d.personName})` : ''}.`;
}

/** Forecast for one plan: likely and safe dates, chance of making the deadline, and the spread. */
export default function ForecastStrip({ dominoId, refreshKey, onReplan, showCritical, onToggleCritical, onCritical }) {
  const [f, setF] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    api(`/forecasts/${dominoId}`)
      .then((r) => {
        if (!live) return;
        setF(r);
        setError('');
        onCritical?.(new Set(r.criticalPath.map((x) => x.id)));
      })
      .catch((e) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [dominoId, refreshKey, onCritical]);

  if (error) return <div className="forecast-strip muted small">Forecast unavailable: {error}</div>;
  if (!f) return <div className="forecast-strip muted small">Simulating 1,000 possible schedules…</div>;
  if (f.done) {
    return (
      <div className="forecast-strip done">
        <Check size={14} /> Everything here has fallen.
      </div>
    );
  }

  return (
    <section className="forecast-strip" aria-label="Forecast">
      <div className="fc-main">
        <div className="fc-dates">
          <div>
            <span className="fc-label">Likely done</span>
            <span className="fc-date">{fmtDay(f.p50)}</span>
          </div>
          <div>
            <span className="fc-label">90% sure by</span>
            <span className="fc-date">{fmtDay(f.p90)}</span>
          </div>
          <div>
            <span className="fc-label">Deadline</span>
            <span className="fc-date">{f.dueAt ? fmtDay(f.dueAt) : '—'}</span>
          </div>
          <ChanceBadge onTime={f.onTime} />
        </div>
        <p className="fc-driver muted small">{driverText(f.driver)}</p>
        <div className="fc-actions">
          {f.criticalPath.length > 0 && (
            <button className={`chip-btn ${showCritical ? 'on' : ''}`} onClick={onToggleCritical} aria-pressed={showCritical}>
              Critical path · {f.criticalPath.length}
            </button>
          )}
          <button className="chip-btn" onClick={() => onReplan(dominoId)}>
            <Calendar size={13} /> Replan
          </button>
        </div>
      </div>
      <Distribution f={f} />
    </section>
  );
}

/** Histogram of simulated finish dates, with the deadline marked. One series: no legend. */
function Distribution({ f }) {
  const [hover, setHover] = useState(null);
  const W = 320;
  const H = 86;
  const pad = { l: 4, r: 4, t: 8, b: 20 };
  const bins = f.histogram;
  const t0 = new Date(bins[0].from).getTime();
  const t1 = new Date(bins[bins.length - 1].to).getTime();
  const due = f.dueAt ? new Date(f.dueAt).getTime() : null;
  const lo = Math.min(t0, due ?? t0);
  const hi = Math.max(t1, due ?? t1);
  const x = (t) => pad.l + ((t - lo) / Math.max(1, hi - lo)) * (W - pad.l - pad.r);
  const maxShare = Math.max(...bins.map((b) => b.share), 0.0001);
  const y = (s) => H - pad.b - (s / maxShare) * (H - pad.t - pad.b);
  const marks = useMemo(
    () => [
      { at: new Date(f.p50).getTime(), label: 'P50' },
      { at: new Date(f.p90).getTime(), label: 'P90' },
    ],
    [f.p50, f.p90],
  );

  return (
    <div className="fc-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Finish dates across ${f.assumptions.runs} simulated schedules`}>
        <line x1={pad.l} x2={W - pad.r} y1={H - pad.b} y2={H - pad.b} className="fc-axis" />
        {bins.map((b, i) => {
          const bx = x(new Date(b.from).getTime());
          const bw = Math.max(2, x(new Date(b.to).getTime()) - bx - 2);
          const late = due !== null && new Date(b.from).getTime() >= due;
          const top = y(b.share);
          const h = H - pad.b - top;
          return (
            <g key={i} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={bx} y={pad.t} width={bw + 2} height={H - pad.t - pad.b} fill="transparent" />
              {b.count > 0 && (
                <path
                  className={`fc-bar ${late ? 'late' : ''} ${hover === i ? 'hot' : ''}`}
                  d={`M${bx},${H - pad.b} V${top + Math.min(3, h)} q0,-3 3,-3 H${bx + bw - 3} q3,0 3,3 V${H - pad.b} Z`}
                />
              )}
            </g>
          );
        })}
        {due !== null && (
          <g className="fc-due">
            <line x1={x(due)} x2={x(due)} y1={pad.t - 4} y2={H - pad.b} />
            <text x={x(due) + 3} y={pad.t + 4}>
              due
            </text>
          </g>
        )}
        {marks.map((m) => (
          <text key={m.label} className="fc-tick" x={x(m.at)} y={H - 6} textAnchor="middle">
            {m.label} {fmtDay(new Date(m.at).toISOString())}
          </text>
        ))}
      </svg>
      {hover !== null && bins[hover].count > 0 && (
        <div className="fc-tip" role="status">
          {fmtDay(bins[hover].from)}–{fmtDay(bins[hover].to)}: {Math.round(bins[hover].share * 100)}% of runs
          {due !== null && new Date(bins[hover].from).getTime() >= due ? ' · after the deadline' : ''}
        </div>
      )}
    </div>
  );
}

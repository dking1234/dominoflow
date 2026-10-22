import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';
import Avatar from './Avatar.jsx';
import { ChevronDown } from './Icons.jsx';

const OPEN_KEY = 'df.dash.open';
const readOpen = () => {
  try {
    return localStorage.getItem(OPEN_KEY) !== '0';
  } catch {
    return true;
  }
};

/** Board overview: KPIs with trends, 14-day throughput, status mix, workload and what's due soon. */
export default function Dashboard({ list, hasKids, alerts = [], users = [], mine, rootId, onOpen }) {
  const [open, setOpenState] = useState(readOpen);
  const [m, setM] = useState(null);
  const setOpen = (v) => {
    setOpenState(v);
    try {
      localStorage.setItem(OPEN_KEY, v ? '1' : '0');
    } catch {}
  };

  // Refetch when the work itself changes (count, executions, falls) or the scope does.
  const sig = useMemo(() => list.reduce((s, d) => s + d.exec_done * 7 + (d.state === 'fallen' ? 1000 : 1), list.length), [list]);
  useEffect(() => {
    let live = true;
    const q = new URLSearchParams({ scope: mine ? 'mine' : 'all', ...(rootId ? { rootId } : {}) });
    api(`/metrics?${q}`)
      .then((r) => live && setM(r))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [mine, rootId, sig]);

  // Live counts follow every board filter (search, category, hide fallen).
  const c = useMemo(() => {
    const leaves = list.filter((d) => !hasKids.has(d.id));
    const now = Date.now();
    const g = { todo: 0, doing: 0, blocked: 0, review: 0, done: 0, overdue: 0 };
    for (const d of leaves) {
      if (d.state === 'fallen') d.pending_review ? g.review++ : g.done++;
      else if (d.approval_requested_at) g.review++;
      else if (d.state === 'blocked') g.blocked++;
      else if (['tipping', 'stalled'].includes(d.state)) g.doing++;
      else g.todo++;
      if (d.state !== 'fallen' && d.due_at && Date.parse(d.due_at) < now) g.overdue++;
    }
    return { ...g, open: g.todo + g.doing + g.blocked, total: leaves.length };
  }, [list, hasKids]);

  const s14 = (m?.series ?? []).slice(-14);
  const completion = m?.counts.completion ?? (c.total ? Math.round(((c.done + c.review) / c.total) * 100) : 0);
  const kpis = [
    { key: 'open', label: 'Open', value: c.open, spark: s14.map((d) => d.created), sparkTitle: 'new work per day' },
    { key: 'week', label: 'Done this week', value: m?.doneThisWeek.value ?? '—', delta: m?.doneThisWeek.delta, spark: s14.map((d) => d.falls), sparkTitle: 'falls per day' },
    { key: 'overdue', label: 'Overdue', value: c.overdue, tone: c.overdue ? 'bad' : '' },
    { key: 'risk', label: 'At risk', value: alerts.length, tone: alerts.length ? 'warn' : '' },
    { key: 'done', label: 'Completion', value: `${completion}%`, ring: completion },
    {
      key: 'exec',
      label: 'Executions',
      value: m?.executions.today ?? '—',
      sub: m ? `${m.executions.week} this week` : '',
      delta: m?.executions.delta,
      spark: s14.map((d) => d.executions),
      sparkTitle: 'executions per day',
    },
    {
      key: 'cycle',
      label: 'Cycle time',
      value: m?.cycleTimeHours.value == null ? '—' : fmtHours(m.cycleTimeHours.value),
      sub: 'median, start → fall',
      delta: m?.cycleTimeHours.delta,
      lowerIsBetter: true,
    },
    { key: 'tp', label: 'Throughput', value: m ? `${m.throughput.perDay}/day` : '—', sub: m ? `${m.throughput.last14} in 14 days` : '', delta: m?.throughput.delta },
  ];

  if (!open) {
    return (
      <section className="dash dash-compact">
        {kpis.slice(0, 6).map((k) => (
          <div key={k.key} className={`kpi-mini ${k.tone ?? ''}`}>
            <b>{k.value}</b>
            <span>{k.label}</span>
          </div>
        ))}
        <button className="dash-toggle" onClick={() => setOpen(true)} title="Show the dashboard">
          Dashboard <ChevronDown size={14} />
        </button>
      </section>
    );
  }

  return (
    <section className="dash">
      <header className="dash-head">
        <h2>Overview</h2>
        <span className="muted small">
          {mine ? 'Your work' : 'Everyone'}
          {rootId ? ' · this plan' : ''} · last 14 days
        </span>
        <span className="spacer" />
        <button className="dash-toggle" onClick={() => setOpen(false)} title="Fold the dashboard away">
          Hide <ChevronDown size={14} style={{ transform: 'rotate(180deg)' }} />
        </button>
      </header>

      <div className="kpis">
        {kpis.map((k) => (
          <div key={k.key} className={`kpi ${k.tone ?? ''}`}>
            <div className="kpi-top">
              <span className="kpi-label">{k.label}</span>
              {k.delta != null && <Delta value={k.delta} lowerIsBetter={k.lowerIsBetter} />}
            </div>
            <div className="kpi-main">
              {k.ring != null && <Ring pct={k.ring} />}
              <span className="kpi-value">
                <CountUp value={k.value} />
              </span>
            </div>
            {k.sub && <span className="kpi-sub">{k.sub}</span>}
            {k.spark?.length > 1 && <Spark values={k.spark} title={k.sparkTitle} />}
          </div>
        ))}
      </div>

      <div className="dash-charts">
        <div className="chart-card wide">
          <div className="chart-head">
            <b>Throughput</b>
            <span className="legend">
              <i className="lg-bar" /> falls <i className="lg-line" /> executions
            </span>
          </div>
          <Throughput days={s14} />
        </div>
        <div className="chart-card">
          <div className="chart-head">
            <b>Status</b>
            <span className="muted small">{c.total} tasks</span>
          </div>
          <StatusDonut c={c} />
        </div>
        <div className="chart-card">
          <div className="chart-head">
            <b>Workload</b>
            <span className="muted small">open h / week</span>
          </div>
          <Workload users={users} />
        </div>
        <div className="chart-card">
          <div className="chart-head">
            <b>Due soon</b>
          </div>
          <DueSoon items={m?.dueSoon ?? []} onOpen={onOpen} />
        </div>
      </div>
    </section>
  );
}

/** Numbers (and the number at the start of "13%" or "0.4/day") count up to their new value. */
function CountUp({ value }) {
  const m = /^(\d+(?:\.\d+)?)(.*)$/.exec(String(value));
  const target = m ? Number(m[1]) : null;
  const decimals = m && m[1].includes('.') ? m[1].split('.')[1].length : 0;
  const [shown, setShown] = useState(target ?? 0);
  const from = useRef(0);
  useEffect(() => {
    if (target === null) return undefined;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setShown(target);
      from.current = target;
      return undefined;
    }
    const start = performance.now();
    const a = from.current;
    let raf;
    const step = (t) => {
      const k = Math.min(1, (t - start) / 700);
      const e = 1 - (1 - k) ** 3;
      setShown(a + (target - a) * e);
      if (k < 1) raf = requestAnimationFrame(step);
      else from.current = target;
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target]);
  if (!m) return value;
  return `${shown.toFixed(decimals)}${m[2]}`;
}

const fmtHours = (h) => (h >= 48 ? `${Math.round(h / 24)}d` : h >= 1 ? `${Math.round(h)}h` : `${Math.round(h * 60)}m`);

function Delta({ value, lowerIsBetter }) {
  if (value === 0) return <span className="delta flat">0%</span>;
  const up = value > 0;
  const good = lowerIsBetter ? !up : up;
  return (
    <span className={`delta ${good ? 'good' : 'bad'}`} title="Against the previous period">
      {up ? '▲' : '▼'} {Math.abs(value)}%
    </span>
  );
}

function Ring({ pct, size = 34 }) {
  const r = (size - 6) / 2;
  const len = 2 * Math.PI * r;
  return (
    <svg className="ring" width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-label={`${pct}% complete`}>
      <circle cx={size / 2} cy={size / 2} r={r} className="ring-bg" />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        className="ring-fg"
        strokeDasharray={len}
        strokeDashoffset={len * (1 - pct / 100)}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
    </svg>
  );
}

function Spark({ values, title }) {
  const w = 120;
  const h = 26;
  const max = Math.max(1, ...values);
  const step = w / (values.length - 1);
  const pts = values.map((v, i) => `${(i * step).toFixed(1)},${(h - 2 - (v / max) * (h - 4)).toFixed(1)}`);
  return (
    <svg className="spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label={`${title}: ${values.join(', ')}`}>
      <polygon points={`0,${h} ${pts.join(' ')} ${w},${h}`} className="spark-fill" />
      <polyline points={pts.join(' ')} className="spark-line" />
    </svg>
  );
}

function Throughput({ days }) {
  const [hover, setHover] = useState(null);
  if (!days.length) return <div className="chart-empty muted small">Loading…</div>;
  const w = 420;
  const h = 130;
  const pad = { l: 22, r: 6, t: 8, b: 20 };
  const max = Math.max(1, ...days.map((d) => Math.max(d.falls, d.executions)));
  const bw = (w - pad.l - pad.r) / days.length;
  const y = (v) => h - pad.b - (v / max) * (h - pad.t - pad.b);
  const line = days.map((d, i) => `${pad.l + bw * i + bw / 2},${y(d.executions)}`).join(' ');
  const label = (s) => new Date(`${s}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  return (
    <div className="tp-wrap">
      <svg className="tp" viewBox={`0 0 ${w} ${h}`} role="img" aria-label={days.map((d) => `${d.day}: ${d.falls} falls, ${d.executions} executions`).join('; ')}>
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={pad.l} x2={w - pad.r} y1={y(max * f)} y2={y(max * f)} className="grid" />
            <text x={pad.l - 5} y={y(max * f) + 3} className="axis" textAnchor="end">
              {Math.round(max * f)}
            </text>
          </g>
        ))}
        {days.map((d, i) => (
          <g key={d.day} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
            <rect x={pad.l + bw * i} y={pad.t} width={bw} height={h - pad.t - pad.b} className="hit" />
            <rect x={pad.l + bw * i + bw * 0.18} y={y(d.falls)} width={bw * 0.64} height={Math.max(0, h - pad.b - y(d.falls))} rx="3" className={`bar ${hover === i ? 'on' : ''}`} />
            {i % 2 === 1 && (
              <text x={pad.l + bw * i + bw / 2} y={h - 6} className="axis" textAnchor="middle">
                {label(d.day)}
              </text>
            )}
          </g>
        ))}
        <polyline points={line} className="tp-line" />
        {days.map((d, i) => (
          <circle key={d.day} cx={pad.l + bw * i + bw / 2} cy={y(d.executions)} r={hover === i ? 3.5 : 2} className="tp-dot" />
        ))}
      </svg>
      {hover != null && (
        <div className="tip" style={{ left: `${((pad.l + bw * hover + bw / 2) / w) * 100}%` }}>
          <b>{label(days[hover].day)}</b>
          <span>
            {days[hover].falls} fell · {days[hover].executions} executions
          </span>
        </div>
      )}
    </div>
  );
}

const STATUS = [
  { key: 'todo', label: 'To do', color: 'var(--standing)' },
  { key: 'doing', label: 'In progress', color: 'var(--tipping)' },
  { key: 'blocked', label: 'Blocked', color: 'var(--blocked)' },
  { key: 'review', label: 'In review', color: 'var(--stalled)' },
  { key: 'done', label: 'Done', color: 'var(--fallen)' },
];

function StatusDonut({ c }) {
  const size = 104;
  const r = 40;
  const len = 2 * Math.PI * r;
  let acc = 0;
  const total = Math.max(1, c.total);
  return (
    <div className="donut-wrap">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={STATUS.map((s) => `${s.label} ${c[s.key]}`).join(', ')}>
        <circle cx={size / 2} cy={size / 2} r={r} className="ring-bg" strokeWidth="12" />
        {STATUS.map((s) => {
          const part = (c[s.key] / total) * len;
          const el = c[s.key] ? (
            <circle
              key={s.key}
              cx={size / 2}
              cy={size / 2}
              r={r}
              fill="none"
              stroke={s.color}
              strokeWidth="12"
              strokeDasharray={`${Math.max(0, part - 2)} ${len}`}
              strokeDashoffset={-acc}
              transform={`rotate(-90 ${size / 2} ${size / 2})`}
            >
              <title>{`${s.label}: ${c[s.key]}`}</title>
            </circle>
          ) : null;
          acc += part;
          return el;
        })}
        <text x="50%" y="48%" textAnchor="middle" className="donut-num">
          {c.open}
        </text>
        <text x="50%" y="64%" textAnchor="middle" className="axis">
          open
        </text>
      </svg>
      <ul className="donut-legend">
        {STATUS.map((s) => (
          <li key={s.key}>
            <i style={{ background: s.color }} />
            {s.label}
            <b>{c[s.key]}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Workload({ users }) {
  const rows = [...users].sort((a, b) => b.openHours / b.capacity_hours_week - a.openHours / a.capacity_hours_week).slice(0, 5);
  if (!rows.length) return <div className="chart-empty muted small">No one yet</div>;
  return (
    <ul className="wl">
      {rows.map((u) => {
        const pct = Math.min(100, Math.round((u.openHours / Math.max(1, u.capacity_hours_week)) * 100));
        const over = u.openHours > u.capacity_hours_week;
        return (
          <li key={u.id} title={`${u.name}: ${u.openHours}h open of ${u.capacity_hours_week}h a week`}>
            <Avatar name={u.name} src={u.avatar} size={22} />
            <span className="wl-name">{u.name.split(' ')[0]}</span>
            <span className="wl-bar">
              <span className={over ? 'over' : ''} style={{ width: `${pct}%` }} />
            </span>
            <span className={`small ${over ? 'overdue' : 'muted'}`}>{u.openHours}h</span>
          </li>
        );
      })}
    </ul>
  );
}

function DueSoon({ items, onOpen }) {
  if (!items.length) return <div className="chart-empty muted small">Nothing with a deadline</div>;
  const now = Date.now();
  return (
    <ul className="due-list">
      {items.map((d) => {
        const t = Date.parse(d.due_at);
        const days = Math.ceil((t - now) / 864e5);
        return (
          <li key={d.id}>
            <button onClick={() => onOpen?.(d.id)} title="Open">
              <span className="due-title">{d.title}</span>
              <span className={`due-when ${t < now ? 'overdue' : days <= 2 ? 'soon' : ''}`}>
                {t < now ? 'overdue' : days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days}d`}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

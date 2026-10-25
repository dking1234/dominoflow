import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { api, fetchBlob } from '../api.js';
import Avatar from './Avatar.jsx';
import { Sparkle, Download, Flag, Chart } from './Icons.jsx';

const PRESETS = [
  ['this-week', 'This week'],
  ['last-week', 'Last week'],
  ['last-30', 'Last 30 days'],
  ['this-month', 'This month'],
  ['last-month', 'Last month'],
  ['this-quarter', 'This quarter'],
  ['last-90', 'Last 90 days'],
  ['all-time', 'All time'],
  ['custom', 'Custom…'],
];
const STATUS = {
  late: ['Late', 'bad'],
  'off-track': ['Likely late', 'bad'],
  'at-risk': ['At risk', 'warn'],
  'on-track': ['On track', 'good'],
  'no-deadline': ['No deadline', 'muted'],
  done: ['Done', 'good'],
};
const fmt = (t, opts = { month: 'short', day: 'numeric' }) => (t ? new Date(t).toLocaleDateString('en-US', opts) : '—');
const fmtDay = (s) => new Date(`${s}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const hours = (h) => (h == null ? '—' : h >= 48 ? `${Math.round(h / 24)}d` : `${Math.round(h)}h`);
const n = (v, suffix = '') => (v == null ? '—' : `${v}${suffix}`);
const PREF = 'df.report.prefs';

/** **bold** → <b>, as React nodes. */
const inline = (text) =>
  String(text)
    .split(/(\*\*[^*]+\*\*)/g)
    .map((p, i) => (p.startsWith('**') && p.endsWith('**') ? <b key={i}>{p.slice(2, -2)}</b> : <Fragment key={i}>{p}</Fragment>));

function Delta({ value, lowerIsBetter }) {
  if (value == null) return null;
  if (value === 0) return <span className="delta flat">0%</span>;
  const good = lowerIsBetter ? value < 0 : value > 0;
  return (
    <span className={`delta ${good ? 'good' : 'bad'}`}>
      {value > 0 ? '▲' : '▼'} {Math.abs(value)}%
    </span>
  );
}
const deltaOf = (cur, prev) => (cur == null || prev == null || (!cur && !prev) ? null : prev ? Math.round(((cur - prev) / prev) * 100) : null);

/** Company report: delivery, prediction, risk, people, teams and quality for a period, printable. */
export default function ReportView({ teams = [], onOpen, notify }) {
  const saved = useMemo(() => {
    try {
      return JSON.parse(localStorage.getItem(PREF)) ?? {};
    } catch {
      return {};
    }
  }, []);
  const [preset, setPreset] = useState(saved.preset ?? 'last-30');
  const [from, setFrom] = useState(saved.from ?? '');
  const [to, setTo] = useState(saved.to ?? '');
  const [teamId, setTeamId] = useState(saved.teamId ?? '');
  const [r, setR] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [story, setStory] = useState(null);
  const [writing, setWriting] = useState(false);

  const params = useMemo(() => {
    const p = { preset, ...(teamId ? { teamId } : {}) };
    if (preset === 'custom') Object.assign(p, from && { from }, to && { to });
    return p;
  }, [preset, from, to, teamId]);

  const load = useCallback(async () => {
    if (preset === 'custom' && !(from && to)) return;
    setLoading(true);
    try {
      const out = await api(`/reports/company?${new URLSearchParams(params)}`);
      setR(out);
      setStory(null);
      setError(null);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [params, preset, from, to]);
  useEffect(() => {
    load();
    try {
      localStorage.setItem(PREF, JSON.stringify({ preset, from, to, teamId }));
    } catch {}
  }, [load]); // eslint-disable-line react-hooks/exhaustive-deps

  const write = async () => {
    setWriting(true);
    try {
      setStory(await api('/reports/company/narrative', { method: 'POST', body: params }));
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      setWriting(false);
    }
  };

  if (error) {
    return (
      <div className="empty">
        <p>{error.status === 403 ? 'The company report is for admins and leads.' : error.message}</p>
        {error.status !== 403 && (
          <button className="chip-btn" onClick={load}>
            Try again
          </button>
        )}
      </div>
    );
  }

  const k = r?.kpis;
  const summary = story ?? (r ? { summary: r.summary, ...r.findings, mode: 'rules' } : null);

  return (
    <div className="report-view">
      <div className="report-toolbar no-print">
        <select className="board-dd" value={preset} onChange={(e) => setPreset(e.target.value)} aria-label="Period">
          {PRESETS.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
        {preset === 'custom' && (
          <span className="report-range">
            <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} aria-label="From" />
            <span className="muted">to</span>
            <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} aria-label="To" />
          </span>
        )}
        {teams.length > 0 && (
          <select className="board-dd" value={teamId} onChange={(e) => setTeamId(e.target.value)} aria-label="Team">
            <option value="">Whole company</option>
            {teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        )}
        <span className="spacer" />
        {loading && <span className="muted small">Updating…</span>}
        <button className="chip-btn" onClick={write} disabled={!r || writing} title="Have the AI write the executive summary from these numbers">
          <Sparkle size={14} /> {writing ? 'Writing…' : 'AI summary'}
        </button>
        <button className="chip-btn" onClick={() => r && downloadCsv(r)} disabled={!r}>
          <Download size={14} /> CSV
        </button>
        <button className="primary-btn" onClick={() => window.print()} disabled={!r}>
          Print / PDF
        </button>
      </div>

      {!r ? (
        <div className="empty">
          <p className="muted">{preset === 'custom' && !(from && to) ? 'Pick both dates.' : 'Building the report…'}</p>
        </div>
      ) : (
        <article className="report">
          <header className="rp-cover">
            <span className="rp-mark">
              <Chart size={20} />
            </span>
            <div>
              <p className="eyebrow">{r.meta.team ? `${r.meta.team.name} team report` : 'Company report'}</p>
              <h2>{r.meta.workspace}</h2>
              <p className="muted">
                {r.meta.period.label} · {fmtDay(r.meta.period.from)} – {fmtDay(r.meta.period.to)} · compared with {fmtDay(r.meta.period.previous.from)} – {fmtDay(r.meta.period.previous.to)}
              </p>
            </div>
            <p className="rp-generated muted small">
              Generated {new Date(r.meta.generatedAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}
              <br />
              {r.meta.timezone}
            </p>
          </header>

          <Section n="1" title="Executive summary" badge={summary.mode === 'llm' ? `AI · ${summary.model ?? ''}` : null}>
            <p className="rp-lead">{inline(summary.summary)}</p>
            {summary.note && <p className="muted small">{summary.note}</p>}
            <div className="rp-findings">
              <Findings title="Highlights" tone="good" items={summary.highlights} empty="Nothing stands out yet." />
              <Findings title="Concerns" tone="bad" items={summary.concerns} empty="No concerns." />
              <Findings title="Recommendations" tone="act" items={summary.recommendations} empty="Keep going." />
            </div>
          </Section>

          <Section n="2" title="Key numbers">
            <div className="rp-kpis">
              <Kpi label="Tasks completed" value={k.completed.value} delta={deltaOf(k.completed.value, k.completed.previous)} sub={`${k.completed.previous} the period before`} />
              <Kpi label="On time" value={n(k.onTimeRate.value, '%')} delta={deltaOf(k.onTimeRate.value, k.onTimeRate.previous)} sub={`${k.onTimeRate.withDeadline} had a deadline`} />
              <Kpi label="Throughput" value={n(k.throughputPerWeek.value)} delta={deltaOf(k.throughputPerWeek.value, k.throughputPerWeek.previous)} sub="tasks a week" />
              <Kpi label="Cycle time" value={hours(k.cycleTimeHours.value)} delta={deltaOf(k.cycleTimeHours.value, k.cycleTimeHours.previous)} lowerIsBetter sub="median, start → done" />
              <Kpi label="New work" value={k.created.value} delta={deltaOf(k.created.value, k.created.previous)} sub={`net ${k.netFlow >= 0 ? '+' : ''}${k.netFlow} (done − new)`} tone={k.netFlow < 0 ? 'warn' : ''} />
              <Kpi label="Executions" value={k.executions.value} delta={deltaOf(k.executions.value, k.executions.previous)} sub="steps logged" />
              <Kpi label="Completion" value={n(k.completion.value, '%')} sub={`${k.completion.done} of ${k.completion.total} tasks overall`} />
              <Kpi label="Open now" value={k.open} sub={`${k.blocked} blocked · ${k.waiting} waiting · ${k.stalled} stalled`} />
              <Kpi label="Overdue" value={k.overdue} tone={k.overdue ? 'bad' : ''} sub="open past their deadline" />
              <Kpi label="Open risks" value={r.risks.open} tone={r.risks.bySeverity.high ? 'bad' : r.risks.open ? 'warn' : ''} sub={`${r.risks.bySeverity.high} high · ${r.risks.bySeverity.medium} medium`} />
              <Kpi label="Focus time" value={hours(k.focusMinutes / 60)} sub="in focus sessions" />
              <Kpi label="Points earned" value={k.points} sub="settled rewards" />
            </div>
          </Section>

          <Section n="3" title={`Delivery trend (per ${r.meta.granularity})`}>
            <Trend buckets={r.trend} weekly={r.meta.granularity === 'week'} />
          </Section>

          <Section n="4" title="Plans and prediction">
            <div className="rp-pred">
              <Pill tone="good" label="On track" value={r.prediction.onTrack} />
              <Pill tone="warn" label="At risk" value={r.prediction.atRisk} />
              <Pill tone="bad" label="Likely late" value={r.prediction.offTrack} />
              <Pill label="Critical-path items" value={r.prediction.criticalItems} />
              <Pill
                label="Forecast accuracy"
                value={r.prediction.accuracy.hitRate == null ? '—' : `${r.prediction.accuracy.hitRate}%`}
                title={`${r.prediction.accuracy.plans} finished plans checked; a hit = finished within 15% of the 90% forecast`}
              />
            </div>
            {r.portfolio.length === 0 ? (
              <p className="muted">No plans with tasks inside yet.</p>
            ) : (
              <div className="rp-table-wrap">
                <table className="rp-table">
                  <thead>
                    <tr>
                      <th>Plan</th>
                      <th>Status</th>
                      <th>Progress</th>
                      <th>Due</th>
                      <th title="Half the simulations finish by this date">Forecast (P50)</th>
                      <th title="9 in 10 simulations finish by this date">P90</th>
                      <th>Chance on time</th>
                      <th>Risks</th>
                      <th>Critical path · what sets the date</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.portfolio.map((p) => (
                      <tr key={p.id}>
                        <td>
                          <button className="rp-link" onClick={() => onOpen(p.id)}>
                            {p.title}
                          </button>
                          <span className="muted small">
                            {p.level}
                            {p.owner ? ` · ${p.owner}` : ''} · {p.done}/{p.tasks} done{p.completedInPeriod ? ` · ${p.completedInPeriod} this period` : ''}
                          </span>
                        </td>
                        <td>
                          <span className={`rp-status ${STATUS[p.status][1]}`}>{STATUS[p.status][0]}</span>
                        </td>
                        <td>
                          <span className="tbar">
                            <span style={{ width: `${p.progress}%` }} />
                          </span>
                          <span className="small">{p.progress}%</span>
                        </td>
                        <td className={p.status === 'late' ? 'overdue' : ''}>{fmt(p.dueAt)}</td>
                        <td>{fmt(p.p50)}</td>
                        <td>{fmt(p.p90)}</td>
                        <td>{p.onTimeChance == null ? '—' : `${Math.round(p.onTimeChance * 100)}%`}</td>
                        <td className={p.risks ? 'overdue' : 'muted'}>{p.risks || '—'}</td>
                        <td className="rp-crit">
                          {p.critical.length === 0 ? (
                            <span className="muted">—</span>
                          ) : (
                            p.critical.slice(0, 3).map((c) => (
                              <button key={c.id} className="rp-chip" onClick={() => onOpen(c.id)} title={`${c.slackDays} days of slack`}>
                                {c.title}
                                {c.who.length ? <span className="muted"> · {c.who.join(', ')}</span> : null}
                              </button>
                            ))
                          )}
                          {p.criticalCount > 3 && <span className="muted small"> +{p.criticalCount - 3} more</span>}
                          {p.driver && (
                            <span className="rp-driver small">
                              <Flag size={11} /> Sets the date: <b>{p.driver.title}</b>
                              {p.driver.person ? ` (${p.driver.person}${p.driver.waitsForPersonDays > 0 ? `, free in ${p.driver.waitsForPersonDays}d` : ''})` : ''}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Section>

          <Section n="5" title="Risks">
            <div className="rp-pred">
              <Pill tone="bad" label="High" value={r.risks.bySeverity.high} />
              <Pill tone="warn" label="Medium" value={r.risks.bySeverity.medium} />
              <Pill label="Low" value={r.risks.bySeverity.low} />
              <Pill label="Stalled" value={r.risks.byKind.stalled} />
              <Pill label="Drifting" value={r.risks.byKind.drifting} />
              <Pill label="Overdue" value={r.risks.byKind.overdue} />
              <Pill label="Forecast at risk" value={r.risks.byKind.at_risk ?? 0} />
            </div>
            {r.risks.items.length === 0 ? (
              <p className="muted">No open risk alerts.</p>
            ) : (
              <ul className="rp-list">
                {r.risks.items.map((a) => (
                  <li key={a.id}>
                    <span className={`sev sev-${a.severity}`}>{a.severity}</span>
                    <button className="rp-link" onClick={() => onOpen(a.dominoId)}>
                      {a.title}
                    </button>
                    <span className="muted small">
                      {a.kind.replace('_', ' ')} · {a.message} · open {a.ageDays}d
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section n="6" title="Team performance">
            <div className="rp-table-wrap">
              <table className="rp-table">
                <thead>
                  <tr>
                    <th>Person</th>
                    <th>Completed</th>
                    <th>Steps logged</th>
                    <th>On time</th>
                    <th>Cycle time</th>
                    <th>Open</th>
                    <th>Overdue</th>
                    <th title="Open work against weekly capacity">Load</th>
                    <th>Focus</th>
                    <th>Points</th>
                    <th>Comments</th>
                    <th>Sign-offs</th>
                  </tr>
                </thead>
                <tbody>
                  {r.people.map((p) => (
                    <tr key={p.id}>
                      <td>
                        <span className="rp-person">
                          <Avatar name={p.name} src={p.avatar} size={24} />
                          <span>
                            {p.name}
                            <span className="muted small"> · {p.role}</span>
                          </span>
                        </span>
                      </td>
                      <td>
                        {p.completed} <Delta value={deltaOf(p.completed, p.completedPrev)} />
                      </td>
                      <td>{p.executions}</td>
                      <td>{n(p.onTimeRate, '%')}</td>
                      <td>{hours(p.cycleTimeHours)}</td>
                      <td>{p.open}</td>
                      <td className={p.overdue ? 'overdue' : ''}>{p.overdue}</td>
                      <td>
                        <span className="tbar" title={`${p.openHours}h of ${p.capacityHours}h a week`}>
                          <span className={p.utilization > 100 ? 'over' : ''} style={{ width: `${Math.min(100, p.utilization ?? 0)}%` }} />
                        </span>
                        <span className={`small ${p.utilization > 100 ? 'overdue' : ''}`}>{n(p.utilization, '%')}</span>
                      </td>
                      <td>{hours(p.focusMinutes / 60)}</td>
                      <td>{p.points}</td>
                      <td>{p.comments}</td>
                      <td>{p.signoffsGiven}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>

          {r.teams.length > 0 && (
            <Section n="7" title="Teams">
              <div className="rp-table-wrap">
                <table className="rp-table">
                  <thead>
                    <tr>
                      <th>Team</th>
                      <th>Members</th>
                      <th>Completed this period</th>
                      <th>Open</th>
                      <th>Overdue</th>
                      <th>Completion</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.teams.map((t) => (
                      <tr key={t.id ?? 'none'}>
                        <td>{t.name}</td>
                        <td>{t.members ?? '—'}</td>
                        <td>{t.completedInPeriod}</td>
                        <td>{t.open}</td>
                        <td className={t.overdue ? 'overdue' : ''}>{t.overdue}</td>
                        <td>
                          <span className="tbar">
                            <span style={{ width: `${t.completion ?? 0}%` }} />
                          </span>
                          <span className="small">{n(t.completion, '%')}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Section>
          )}

          <Section n={r.teams.length ? '8' : '7'} title="Quality and collaboration">
            <div className="rp-kpis small-kpis">
              <Kpi label="Signed off" value={r.quality.signoffsApproved} />
              <Kpi label="Sent back" value={r.quality.signoffsSentBack} sub={r.quality.sentBackRate == null ? '' : `${r.quality.sentBackRate}% of reviews`} tone={r.quality.sentBackRate > 25 ? 'warn' : ''} />
              <Kpi label="Awaiting sign-off" value={r.quality.awaitingSignoff} />
              <Kpi label="Awaiting verification" value={r.quality.awaitingVerification} />
              <Kpi label="Reopened" value={r.quality.reopened} delta={deltaOf(r.quality.reopened, r.quality.reopenedPrev)} lowerIsBetter />
              <Kpi label="Comments" value={r.quality.comments} />
              <Kpi label="Files shared" value={r.quality.files} />
              <Kpi label="Habit check-ins" value={r.quality.habits.completions} sub={`${r.quality.habits.count} habits`} />
            </div>
          </Section>

          <Section n={r.teams.length ? '9' : '8'} title="Deadlines">
            <div className="rp-two">
              <div>
                <h4>Overdue ({r.kpis.overdue})</h4>
                {r.overdue.length === 0 ? (
                  <p className="muted small">Nothing overdue.</p>
                ) : (
                  <ul className="rp-list">
                    {r.overdue.map((d) => (
                      <li key={d.id}>
                        <button className="rp-link" onClick={() => onOpen(d.id)}>
                          {d.title}
                        </button>
                        <span className="muted small">
                          {d.daysLate}d late{d.who.length ? ` · ${d.who.join(', ')}` : ''}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div>
                <h4>Due in the next 14 days ({r.upcoming.length})</h4>
                {r.upcoming.length === 0 ? (
                  <p className="muted small">No deadlines coming up.</p>
                ) : (
                  <ul className="rp-list">
                    {r.upcoming.map((d) => (
                      <li key={d.id}>
                        <button className="rp-link" onClick={() => onOpen(d.id)}>
                          {d.title}
                        </button>
                        <span className="muted small">
                          {fmt(d.dueAt, { weekday: 'short', month: 'short', day: 'numeric' })}
                          {d.who.length ? ` · ${d.who.join(', ')}` : ''}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </Section>

          {r.timing && <TimingSection n={r.teams.length ? '10' : '9'} t={r.timing} onOpen={onOpen} />}
          {r.dataHealth && <DataHealthSection n={r.teams.length ? '11' : '10'} d={r.dataHealth} />}
          {r.training && <TrainingSection n={r.teams.length ? '12' : '11'} rows={r.training} notify={notify} />}

          <footer className="rp-foot muted small">
            <b>How to read this.</b> Completed = tasks (not plans) that fell in the period, counted when they fell. On time = finished on or before
            their deadline. Cycle time = start to finish. Forecasts come from {r.prediction.runs.toLocaleString()} simulated schedules that use
            each person's capacity and their past estimate accuracy; the critical path is the chain of tasks with no slack, so any delay there moves
            the plan's date. Load = open estimated hours against weekly capacity.
          </footer>
        </article>
      )}
    </div>
  );
}

function Section({ n: num, title, badge, children }) {
  return (
    <section className="rp-section">
      <h3>
        <span className="rp-num">{num}</span> {title}
        {badge && <span className="rp-badge">{badge}</span>}
      </h3>
      {children}
    </section>
  );
}

function Findings({ title, tone, items = [], empty }) {
  return (
    <div className={`rp-find ${tone}`}>
      <h4>{title}</h4>
      {items.length ? (
        <ul>
          {items.map((x, i) => (
            <li key={i}>{inline(x)}</li>
          ))}
        </ul>
      ) : (
        <p className="muted small">{empty}</p>
      )}
    </div>
  );
}

function Kpi({ label, value, sub, delta, lowerIsBetter, tone = '' }) {
  return (
    <div className={`rp-kpi ${tone}`}>
      <span className="kpi-label">{label}</span>
      <span className="rp-kpi-row">
        <b>{value}</b>
        <Delta value={delta} lowerIsBetter={lowerIsBetter} />
      </span>
      {sub && <span className="kpi-sub">{sub}</span>}
    </div>
  );
}

function Pill({ label, value, tone = '', title }) {
  return (
    <span className={`rp-pill ${tone}`} title={title}>
      <b>{value}</b> {label}
    </span>
  );
}

function Trend({ buckets, weekly }) {
  const [hover, setHover] = useState(null);
  const w = 760;
  const h = 170;
  const pad = { l: 26, r: 8, t: 10, b: 22 };
  const max = Math.max(1, ...buckets.map((b) => Math.max(b.completed, b.created, b.executions)));
  const bw = (w - pad.l - pad.r) / buckets.length;
  const y = (v) => h - pad.b - (v / max) * (h - pad.t - pad.b);
  const label = (b) => (weekly ? `${fmt(`${b.from}T00:00:00`)}–${fmt(`${b.to}T00:00:00`)}` : fmt(`${b.from}T00:00:00`));
  const every = Math.ceil(buckets.length / 10);
  const line = buckets.map((b, i) => `${pad.l + bw * i + bw / 2},${y(b.executions)}`).join(' ');
  return (
    <div className="tp-wrap">
      <div className="legend rp-legend">
        <i className="lg-bar" /> completed <i className="lg-bar created" /> new work <i className="lg-line" /> steps logged
      </div>
      <svg className="tp" viewBox={`0 0 ${w} ${h}`} role="img" aria-label={buckets.map((b) => `${label(b)}: ${b.completed} completed, ${b.created} new, ${b.executions} steps`).join('; ')}>
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={pad.l} x2={w - pad.r} y1={y(max * f)} y2={y(max * f)} className="grid" />
            <text x={pad.l - 5} y={y(max * f) + 3} className="axis" textAnchor="end">
              {Math.round(max * f)}
            </text>
          </g>
        ))}
        {buckets.map((b, i) => (
          <g key={b.from} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
            <rect x={pad.l + bw * i} y={pad.t} width={bw} height={h - pad.t - pad.b} className="hit" />
            <rect x={pad.l + bw * i + bw * 0.14} y={y(b.completed)} width={bw * 0.34} height={h - pad.b - y(b.completed)} rx="2" className={`bar ${hover === i ? 'on' : ''}`} />
            <rect x={pad.l + bw * i + bw * 0.52} y={y(b.created)} width={bw * 0.34} height={h - pad.b - y(b.created)} rx="2" className="bar created" />
            {i % every === 0 && (
              <text x={pad.l + bw * i + bw / 2} y={h - 6} className="axis" textAnchor="middle">
                {weekly ? fmt(`${b.from}T00:00:00`) : fmt(`${b.from}T00:00:00`)}
              </text>
            )}
          </g>
        ))}
        <polyline points={line} className="tp-line" />
      </svg>
      {hover != null && (
        <div className="tip" style={{ left: `${((pad.l + bw * hover + bw / 2) / w) * 100}%` }}>
          <b>{label(buckets[hover])}</b>
          <span>
            {buckets[hover].completed} completed · {buckets[hover].created} new · {buckets[hover].executions} steps
          </span>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- CSV

const cell = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
function downloadCsv(r) {
  const rows = [];
  const add = (...xs) => rows.push(xs.map(cell).join(','));
  const k = r.kpis;
  add(`${r.meta.team ? `${r.meta.team.name} team` : 'Company'} report`, r.meta.workspace);
  add('Period', `${r.meta.period.from} to ${r.meta.period.to}`, 'Previous', `${r.meta.period.previous.from} to ${r.meta.period.previous.to}`);
  add('Generated', r.meta.generatedAt);
  add();
  add('Summary', r.summary);
  add();
  add('Metric', 'This period', 'Previous period');
  add('Tasks completed', k.completed.value, k.completed.previous);
  add('New work', k.created.value, k.created.previous);
  add('Steps logged', k.executions.value, k.executions.previous);
  add('On time %', k.onTimeRate.value, k.onTimeRate.previous);
  add('Throughput per week', k.throughputPerWeek.value, k.throughputPerWeek.previous);
  add('Cycle time (hours, median)', k.cycleTimeHours.value, k.cycleTimeHours.previous);
  add('Completion % (overall)', k.completion.value);
  add('Open', k.open);
  add('Overdue', k.overdue);
  add('Blocked', k.blocked);
  add('Open risks', r.risks.open);
  add('Focus minutes', k.focusMinutes);
  add('Points', k.points);
  add();
  add('Plan', 'Level', 'Owner', 'Status', 'Progress %', 'Done', 'Tasks', 'Due', 'Forecast P50', 'Forecast P90', 'Chance on time %', 'Risks', 'Critical path', 'Sets the date');
  for (const p of r.portfolio) {
    add(p.title, p.level, p.owner, p.status, p.progress, p.done, p.tasks, p.dueAt?.slice?.(0, 10), p.p50?.slice(0, 10), p.p90?.slice(0, 10), p.onTimeChance == null ? '' : Math.round(p.onTimeChance * 100), p.risks, p.critical.map((c) => c.title).join(' > '), p.driver?.title);
  }
  add();
  add('Person', 'Role', 'Completed', 'Completed (previous)', 'Steps logged', 'On time %', 'Cycle time (h)', 'Open', 'Overdue', 'Open hours', 'Capacity h/week', 'Load %', 'Focus minutes', 'Points', 'Comments', 'Sign-offs given');
  for (const p of r.people) add(p.name, p.role, p.completed, p.completedPrev, p.executions, p.onTimeRate, p.cycleTimeHours, p.open, p.overdue, p.openHours, p.capacityHours, p.utilization, p.focusMinutes, p.points, p.comments, p.signoffsGiven);
  if (r.teams.length) {
    add();
    add('Team', 'Members', 'Completed this period', 'Open', 'Overdue', 'Completion %');
    for (const t of r.teams) add(t.name, t.members, t.completedInPeriod, t.open, t.overdue, t.completion);
  }
  add();
  add('Risk', 'Severity', 'Kind', 'Message', 'Open days');
  for (const a of r.risks.items) add(a.title, a.severity, a.kind, a.message, a.ageDays);
  add();
  add('Overdue task', 'Days late', 'Who');
  for (const d of r.overdue) add(d.title, d.daysLate, d.who.join('; '));
  add();
  add('Upcoming task', 'Due', 'Who');
  for (const d of r.upcoming) add(d.title, d.dueAt?.slice?.(0, 10), d.who.join('; '));
  add();
  add('Highlights');
  for (const x of r.findings.highlights) add(x.replace(/\*\*/g, ''));
  add('Concerns');
  for (const x of r.findings.concerns) add(x.replace(/\*\*/g, ''));
  add('Recommendations');
  for (const x of r.findings.recommendations) add(x.replace(/\*\*/g, ''));

  const blob = new Blob(['﻿' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `dominoflow-report-${r.meta.period.from}-to-${r.meta.period.to}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const hrs = (h) => (h == null ? '—' : h < 1 ? `${Math.round(h * 60)}m` : h >= 48 ? `${Math.round((h / 24) * 10) / 10}d` : `${Math.round(h * 10) / 10}h`);
const ratio = (x) => (x == null ? '—' : `${x}×`);

/** How long finished tasks took: waiting to start, doing, estimate vs actual; per person and per task. */
function TimingSection({ n: num, t, onOpen }) {
  const [all, setAll] = useState(false);
  const shown = all ? t.tasks : t.tasks.slice(0, 12);
  return (
    <Section n={num} title="Time to complete" badge={`${t.measured} of ${t.finished} measurable`}>
      <div className="rp-kpis small-kpis">
        <Kpi label="Waiting to start" value={hrs(t.medianWaitHours)} sub="median, created → started" />
        <Kpi label="Doing" value={hrs(t.medianDoingHours)} sub="median, started → finished" />
        <Kpi label="Created to done" value={hrs(t.medianTotalHours)} sub="median, all finished" />
        <Kpi label="Actual vs estimate" value={ratio(t.medianVsEstimate)} sub="1× = on estimate" tone={t.medianVsEstimate > 1.5 ? 'warn' : ''} />
        <Kpi label="Per step" value={hrs(t.medianStepHours)} sub="median time between steps" />
        <Kpi label="Not measurable" value={t.clickedThrough} sub="started and finished at once" tone={t.finished && t.clickedThrough / t.finished > 0.5 ? 'warn' : ''} />
      </div>
      {t.people.length > 0 && (
        <div className="rp-table-wrap">
          <table className="rp-table">
            <thead>
              <tr>
                <th>Person</th>
                <th>Tasks measured</th>
                <th>Waiting (median)</th>
                <th>Doing (median)</th>
                <th>Actual vs estimate</th>
              </tr>
            </thead>
            <tbody>
              {t.people.map((p) => (
                <tr key={p.id}>
                  <td>{p.name}</td>
                  <td>{p.tasks}</td>
                  <td>{hrs(p.medianWaitHours)}</td>
                  <td>{hrs(p.medianDoingHours)}</td>
                  <td className={p.medianVsEstimate > 1.5 ? 'warn-text' : ''}>{ratio(p.medianVsEstimate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {t.tasks.length > 0 ? (
        <div className="rp-table-wrap">
          <table className="rp-table">
            <thead>
              <tr>
                <th>Task</th>
                <th>Who</th>
                <th>Started</th>
                <th>Finished</th>
                <th>Waiting</th>
                <th>Doing</th>
                <th>Estimate</th>
                <th>Logged</th>
                <th>vs estimate</th>
                <th>On time</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((x) => (
                <tr key={x.id} className={x.clickedThrough ? 'dim' : ''} title={x.clickedThrough ? 'Started and finished at once: time not measurable' : ''}>
                  <td>
                    <button className="rp-link" onClick={() => onOpen(x.id)}>
                      {x.title}
                    </button>
                    {x.steps > 1 && <span className="muted small"> · {x.steps} steps{x.stepHours != null ? `, ${hrs(x.stepHours)} each` : ''}</span>}
                  </td>
                  <td>{x.who ?? '—'}</td>
                  <td>{x.startedAt ? fmt(x.startedAt, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'}</td>
                  <td>{fmt(x.finishedAt, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>
                  <td>{hrs(x.waitHours)}</td>
                  <td>{x.clickedThrough ? <span className="muted">not measured</span> : hrs(x.doingHours)}</td>
                  <td>{hrs(x.estimateHours)}</td>
                  <td>{hrs(x.loggedHours)}</td>
                  <td className={x.vsEstimate > 1.5 ? 'warn-text' : ''}>{ratio(x.vsEstimate)}</td>
                  <td>{x.onTime == null ? '—' : x.onTime ? 'Yes' : 'Late'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {t.tasks.length > 12 && (
            <button className="chip-btn sm" onClick={() => setAll((v) => !v)}>
              {all ? 'Show fewer' : `Show all ${t.tasks.length}`}
            </button>
          )}
        </div>
      ) : (
        <p className="muted small">No tasks finished in this period.</p>
      )}
    </Section>
  );
}

/** How complete the data is, and what to change to get more of it. */
function DataHealthSection({ n: num, d }) {
  return (
    <Section n={num} title="Data health" badge={`${d.score}/100`}>
      <p className="muted small">
        How complete the data is for measuring performance and training models (all time, this scope). Each line says why it matters and how to get more.
      </p>
      <div className="dh-grid">
        {d.items.map((i) => (
          <div key={i.key} className={`dh-item st-${i.status}`}>
            <div className="dh-top">
              <b>{i.label}</b>
              <span className="dh-pct">{i.pct == null ? '—' : `${i.pct}%`}</span>
            </div>
            <div className="dh-bar">
              <span style={{ width: `${i.pct ?? 0}%` }} />
            </div>
            <span className="muted small">
              {i.have} of {i.of} · {i.why}
            </span>
            {i.status !== 'good' && <span className="dh-how small">→ {i.how}</span>}
          </div>
        ))}
      </div>
    </Section>
  );
}

const TSTATUS = { ready: 'Ready', growing: 'Growing', early: 'Too few yet' };

/** Examples available for each model to train, with downloads. */
function TrainingSection({ n: num, rows, notify }) {
  const download = async (kind) => {
    try {
      const blob = await fetchBlob(`/reports/training/${kind}`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `dominoflow-${kind}-${new Date().toISOString().slice(0, 10)}.jsonl`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch (err) {
      notify?.(err.message, 'error');
    }
  };
  return (
    <Section n={num} title="Training data">
      <p className="muted small">
        Examples DominoFlow has collected for fine-tuning your own models (for example qwen3). Downloads are JSON lines in the chat format most tools accept; they contain task titles and chat text, so keep them private.
      </p>
      <div className="rp-table-wrap">
        <table className="rp-table">
          <thead>
            <tr>
              <th>Data</th>
              <th>Examples</th>
              <th>Toward target</th>
              <th>Used for</th>
              <th>How to get more</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((x) => (
              <tr key={x.key}>
                <td>
                  <b>{x.label}</b>
                  <div className={`tr-status st-${x.status}`}>{TSTATUS[x.status]}</div>
                </td>
                <td>
                  {x.have} / {x.target}
                </td>
                <td>
                  <div className="dh-bar">
                    <span style={{ width: `${x.pct}%` }} />
                  </div>
                </td>
                <td className="small">{x.uses}</td>
                <td className="small muted">{x.how}</td>
                <td>
                  {x.exportable && (
                    <button className="chip-btn sm" onClick={() => download(x.key)} disabled={!x.have} title="Download JSONL">
                      <Download size={12} /> JSONL
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}

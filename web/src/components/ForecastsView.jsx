import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { ChanceBadge, fmtDay } from './ForecastStrip.jsx';

/** Every plan's forecast in one table, soonest first, plus how accurate past forecasts were. */
export default function ForecastsView({ refreshKey, onOpen, onReplan, onReport }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api('/forecasts')
      .then((r) => {
        setData(r);
        setError('');
      })
      .catch((e) => setError(e.message));
  }, [refreshKey]);

  if (error) return <div className="error">{error}</div>;
  if (!data) return <p className="muted">Simulating 1,000 possible schedules for every plan…</p>;
  const open = data.plans.filter((p) => !p.done);
  const acc = data.accuracy;

  return (
    <div className="forecasts-view">
      <section className="panel">
        <div className="sec-head">
          <h2>Plans</h2>
          <span className="muted small">
            {open.length} open · {data.runs.toLocaleString()} simulated schedules
          </span>
          {onReport && (
            <button className="chip-btn" style={{ marginLeft: 'auto' }} onClick={onReport} title="Delivery, prediction, risks, people and teams in one report">
              Full company report →
            </button>
          )}
        </div>
        {open.length === 0 ? (
          <p className="muted">No open plans.</p>
        ) : (
          <div className="table-wrap">
            <table className="fc-table">
              <thead>
                <tr>
                  <th>Plan</th>
                  <th>Deadline</th>
                  <th>Likely done</th>
                  <th>90% sure by</th>
                  <th>Chance on time</th>
                  <th>Set by</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {open.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <button className="link" onClick={() => onOpen(p.id)}>
                        {p.title}
                      </button>
                      <div className="muted small">
                        {p.openLeaves} open item{p.openLeaves === 1 ? '' : 's'} · {Math.round(p.progress * 100)}% done
                      </div>
                    </td>
                    <td>{p.dueAt ? fmtDay(p.dueAt) : '—'}</td>
                    <td>{fmtDay(p.p50)}</td>
                    <td>{fmtDay(p.p90)}</td>
                    <td>
                      <ChanceBadge onTime={p.onTime} />
                    </td>
                    <td className="muted small">{p.driver?.personName ?? (p.driver ? 'unassigned work' : '—')}</td>
                    <td>
                      {p.onTime !== null && p.onTime < 0.85 && (
                        <button className="chip-btn" onClick={() => onReplan(p.id, p.title)}>
                          Replan
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <section className="panel muted small fc-notes">
        <p>
          <b>Forecast accuracy:</b>{' '}
          {acc.hitRate === null
            ? 'no finished plans with a forecast yet. As plans finish, this shows how often the “90% sure” date landed within 15%.'
            : `${Math.round(acc.hitRate * 100)}% of ${acc.checks} forecasts on ${acc.plans} finished plan${acc.plans === 1 ? '' : 's'} landed within 15% of the “90% sure” date.`}
        </p>
        <p>
          How it works: each person works through their items one at a time at their weekly hours; push edges set the order;
          estimates are stretched by each person’s track record and varied at random, 1,000 times.
        </p>
      </section>
    </div>
  );
}

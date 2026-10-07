import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Close, Calendar } from './Icons.jsx';
import { fmtDay, driverText } from './ForecastStrip.jsx';

const pct = (x) => (x === null || x === undefined ? '—' : `${Math.round(x * 100)}%`);

/** Measured options to bring a plan back on track. Nothing changes until "Apply". */
export default function ReplanModal({ rootId, title, onClose, onApplied, notify }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(null);

  useEffect(() => {
    api(`/replan/${rootId}`, { method: 'POST' })
      .then(setData)
      .catch((e) => setData({ error: e.message }));
  }, [rootId]);

  async function apply(o) {
    setBusy(o.id);
    try {
      const r = await api(`/replan/${rootId}/apply`, { method: 'POST', body: { changes: o.changes } });
      notify?.(`Applied. Now 90% sure by ${fmtDay(r.forecast.p90)}`, 'success');
      onApplied?.();
      onClose();
    } catch (e) {
      notify?.(e.message, 'error');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="modal-overlay" onMouseDown={onClose}>
      <div className="modal wide" onMouseDown={(e) => e.stopPropagation()}>
        <button className="icon-btn ghost modal-close" onClick={onClose} title="Close">
          <Close size={16} />
        </button>
        <div className="panel stack">
          <h2>
            <Calendar size={13} /> Replan {title ? `“${title}”` : ''}
          </h2>
          {!data && <p className="muted small">Trying options against 400 simulated schedules each…</p>}
          {data?.error && <div className="error">{data.error}</div>}
          {data?.note && <p className="muted">{data.note}</p>}
          {data?.before && (
            <>
              <p className="muted small">
                Now: 90% sure by <b>{fmtDay(data.before.p90)}</b> · on time {pct(data.before.onTime)}. {driverText(data.driver)}
              </p>
              {data.options.length === 0 && (
                <p className="muted">No change I can try makes a real difference. The plan is already as tight as its people and dependencies allow.</p>
              )}
              <ul className="replan-list">
                {data.options.map((o) => (
                  <li key={o.id} className="replan-opt">
                    <div className="grow">
                      <div className="replan-title">{o.title}</div>
                      <div className="muted small">{o.detail}</div>
                      <div className="replan-effect">
                        <span>
                          90% sure by {fmtDay(data.before.p90)} → <b>{fmtDay(o.after.p90)}</b>
                          {o.gain.p90Days > 0 ? ` (${o.gain.p90Days} day${o.gain.p90Days === 1 ? '' : 's'} sooner)` : ''}
                        </span>
                        {data.before.onTime !== null && (
                          <span>
                            on time {pct(data.before.onTime)} → <b>{pct(o.after.onTime)}</b>
                          </span>
                        )}
                      </div>
                    </div>
                    <button className="primary" onClick={() => apply(o)} disabled={busy !== null}>
                      {busy === o.id ? 'Applying…' : 'Apply'}
                    </button>
                  </li>
                ))}
              </ul>
              <p className="muted small">Only plan owners and leads can apply changes.</p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

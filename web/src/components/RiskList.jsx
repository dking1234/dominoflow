const KIND = { stalled: 'Stalled', drifting: 'Over estimate', overdue: 'Overdue', at_risk: 'May miss deadline' };

export default function RiskList({ alerts, onFocus, onScan, scanning, onReplan }) {
  return (
    <div className="risk-list">
      <div className="risk-head">
        <span className="muted small">
          {alerts.length ? `${alerts.length} open risk${alerts.length === 1 ? '' : 's'}` : 'No open risks'}
        </span>
        <button className="chip-btn ghost" onClick={onScan} disabled={scanning}>
          {scanning ? 'Scanning…' : 'Scan now'}
        </button>
      </div>
      {alerts.length === 0 && (
        <p className="muted small pad">Stalls, overruns and overdue dominoes show up here, with what they hold up.</p>
      )}
      <ul className="notif-list">
        {alerts.map((a) => (
          <li key={a.id} className={`risk sev-${a.severity}`}>
            <span className="risk-dot" title={`${a.severity} severity`} />
            <div className="notif-body">
              <p className="notif-text">
                <span className={`risk-kind k-${a.kind}`}>{KIND[a.kind] ?? a.kind}</span>{' '}
                <button className="link" onClick={() => onFocus(a.domino_id)}>
                  {a.title}
                </button>
              </p>
              <p className="muted small risk-msg">{a.message}</p>
              {a.affected?.length > 0 && (
                <div className="risk-affected">
                  {a.affected.slice(0, 4).map((x) => (
                    <button key={x.id} className="pill" onClick={() => onFocus(x.id)} title="Held up by this">
                      {x.title}
                    </button>
                  ))}
                  {a.affected.length > 4 && <span className="pill">+{a.affected.length - 4}</span>}
                </div>
              )}
              {a.owner_name && <span className="notif-time muted small">Owner: {a.owner_name}</span>}
              {a.kind === 'at_risk' && onReplan && (
                <button className="chip-btn risk-replan" onClick={() => onReplan(a.domino_id)}>
                  Replan
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

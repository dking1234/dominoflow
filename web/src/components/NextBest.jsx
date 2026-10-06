export default function NextBest({ items, onLog }) {
  return (
    <div className="panel">
      <h2>Push next</h2>
      <p className="muted small">Ranked by leverage: impact × urgency × what it unlocks ÷ effort.</p>
      {items.length === 0 && <p className="muted">Nothing standing. Create a domino to begin.</p>}
      <ol className="next">
        {items.map((n, i) => (
          <li key={n.id} className={i === 0 ? 'power' : ''}>
            <div className="next-head">
              <span className="title">{n.title}</span>
              <span className="score">{n.score}</span>
            </div>
            <div className="muted small">{n.reason}</div>
            <button className="small-btn" onClick={() => onLog(n.id).catch(() => {})}>
              Log execution
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}

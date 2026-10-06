import { useState } from 'react';

const TYPES = {
  full: 'when it falls',
  partial: 'after a share of it',
  join_all: 'join: all must fall',
  join_any: 'join: any one falls',
  soft: 'suggested order only',
};

export default function EdgePanel({ dominoes, edges, byId, onAdd, onRemove }) {
  const [f, setF] = useState({ fromId: '', toId: '', type: 'full', threshold: 50 });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const sorted = [...dominoes].sort((a, b) => a.title.localeCompare(b.title));

  async function submit(e) {
    e.preventDefault();
    const body = { fromId: f.fromId, toId: f.toId, type: f.type };
    if (f.type === 'partial') body.threshold = Number(f.threshold) / 100;
    try {
      await onAdd(body);
      setF({ ...f, toId: '' });
    } catch {
      /* toast already shown */
    }
  }

  return (
    <div className="panel stack">
      <h2>Chains</h2>
      <form className="stack" onSubmit={submit}>
        <select value={f.fromId} onChange={set('fromId')} required>
          <option value="">This domino…</option>
          {sorted.map((d) => (
            <option key={d.id} value={d.id}>
              {d.title}
            </option>
          ))}
        </select>
        <select value={f.type} onChange={set('type')}>
          {Object.entries(TYPES).map(([k, v]) => (
            <option key={k} value={k}>
              pushes, {v}
            </option>
          ))}
        </select>
        {f.type === 'partial' && (
          <label>
            Unlock at <span className="muted">{f.threshold}%</span>
            <input type="range" min="10" max="100" step="10" value={f.threshold} onChange={set('threshold')} />
          </label>
        )}
        <select value={f.toId} onChange={set('toId')} required>
          <option value="">…this domino</option>
          {sorted
            .filter((d) => d.id !== f.fromId)
            .map((d) => (
              <option key={d.id} value={d.id}>
                {d.title}
              </option>
            ))}
        </select>
        <button className="primary">Link</button>
      </form>
      <ul className="edges">
        {edges.map((e) => (
          <li key={e.id}>
            <span>{byId.get(e.from_id)?.title ?? '?'}</span>
            <span className="arrow">{e.type === 'partial' ? `→${Math.round(e.threshold * 100)}%→` : e.type === 'soft' ? '⇢' : '→'}</span>
            <span>{byId.get(e.to_id)?.title ?? '?'}</span>
            <button className="small-btn ghost danger" onClick={() => onRemove(e.id).catch(() => {})} title="Remove link">
              ✕
            </button>
          </li>
        ))}
        {edges.length === 0 && <li className="muted small">No chains yet.</li>}
      </ul>
    </div>
  );
}

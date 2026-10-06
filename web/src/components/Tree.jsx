import { useMemo, useState } from 'react';
import DominoTile from './DominoTile.jsx';

const STATE_LABEL = {
  locked: 'Locked',
  standing: 'Standing',
  tipping: 'Tipping',
  fallen: 'Fallen',
  blocked: 'Blocked',
  stalled: 'Stalled',
};

export default function Tree({ dominoes, edges, byId, flash, onAct, onAddChild }) {
  const [hideFallen, setHideFallen] = useState(false);

  const { roots, kids, waitsOn } = useMemo(() => {
    const kids = new Map();
    const roots = [];
    for (const d of dominoes) {
      if (d.parent_id && byId.has(d.parent_id)) {
        if (!kids.has(d.parent_id)) kids.set(d.parent_id, []);
        kids.get(d.parent_id).push(d);
      } else roots.push(d);
    }
    const waitsOn = new Map();
    for (const e of edges) {
      if (!waitsOn.has(e.to_id)) waitsOn.set(e.to_id, []);
      waitsOn.get(e.to_id).push(e);
    }
    return { roots, kids, waitsOn };
  }, [dominoes, edges, byId]);

  const counts = useMemo(() => {
    const c = {};
    for (const d of dominoes) c[d.state] = (c[d.state] || 0) + 1;
    return c;
  }, [dominoes]);

  const render = (d, depth) => {
    if (hideFallen && d.state === 'fallen') return null;
    return (
      <div key={d.id}>
        <Row
          d={d}
          depth={depth}
          hasKids={kids.has(d.id)}
          waits={waitsOn.get(d.id) || []}
          byId={byId}
          flash={flash}
          onAct={onAct}
          onAddChild={onAddChild}
        />
        {(kids.get(d.id) || []).map((k) => render(k, depth + 1))}
      </div>
    );
  };

  return (
    <div className="panel board">
      <div className="board-head">
        <h2>Domino board</h2>
        <div className="legend">
          {Object.keys(STATE_LABEL).map((s) =>
            counts[s] ? (
              <span key={s} className={`chip s-${s}`}>
                {STATE_LABEL[s]} {counts[s]}
              </span>
            ) : null,
          )}
          <label className="toggle">
            <input type="checkbox" checked={hideFallen} onChange={(e) => setHideFallen(e.target.checked)} /> hide fallen
          </label>
        </div>
      </div>
      {roots.length === 0 && (
        <div className="empty">
          <p>No dominoes yet.</p>
          <p className="muted">Start with an objective on the left, then break it into projects and tasks.</p>
        </div>
      )}
      {roots.map((d) => render(d, 0))}
    </div>
  );
}

function Row({ d, depth, hasKids, waits, byId, flash, onAct, onAddChild }) {
  const run = (path, body) => onAct(`/dominoes/${d.id}${path}`, body).catch(() => {});
  const fx = flash.fell.has(d.id) ? 'fx-fall' : flash.unlocked.has(d.id) ? 'fx-unlock' : '';
  const blockers = waits
    .map((e) => ({ e, from: byId.get(e.from_id) }))
    .filter(({ e, from }) => from && from.state !== 'fallen' && !(e.type === 'partial' && from.progress >= e.threshold));
  const due = d.due_at ? new Date(d.due_at) : null;
  const overdue = due && d.state !== 'fallen' && due < new Date();

  return (
    <div className={`row-d s-${d.state} ${fx}`} style={{ marginLeft: depth * 28 }}>
      <DominoTile
        top={hasKids ? 1 : d.exec_required}
        topDone={hasKids ? (d.state === 'fallen' ? 1 : 0) : d.exec_done}
        bottom={d.impact}
        state={d.state}
        title={`${d.exec_done}/${d.exec_required} executions · impact ${d.impact}`}
      />
      <div className="row-body">
        <div className="row-title">
          <span className={`lvl lvl-${d.level}`}>{d.level}</span>
          <span className="t">{d.title}</span>
          <span className={`chip s-${d.state}`}>{STATE_LABEL[d.state]}</span>
        </div>
        <div className="progress">
          <div style={{ width: `${Math.round(d.progress * 100)}%` }} />
        </div>
        <div className="meta muted small">
          {hasKids ? `${Math.round(d.progress * 100)}% of children` : `${d.exec_done}/${d.exec_required} executions`}
          {d.owner_name && ` · ${d.owner_name}`}
          {due && <span className={overdue ? 'overdue' : ''}> · due {due.toLocaleDateString()}</span>}
          {blockers.length > 0 && (
            <span>
              {' '}
              · waits on {blockers.map(({ e, from }) => `${from.title}${e.type === 'partial' ? ` (${Math.round(e.threshold * 100)}%)` : ''}`).join(', ')}
            </span>
          )}
        </div>
      </div>
      <div className="actions">
        {!hasKids && ['standing', 'tipping', 'stalled'].includes(d.state) && (
          <button className="primary small-btn" onClick={() => run('/executions', {})}>
            +1
          </button>
        )}
        {!hasKids && d.state === 'standing' && <button className="small-btn" onClick={() => run('/start')}>Start</button>}
        {['standing', 'tipping', 'stalled'].includes(d.state) && (
          <button className="small-btn" onClick={() => run('/block')}>Block</button>
        )}
        {d.state === 'blocked' && <button className="small-btn" onClick={() => run('/unblock')}>Unblock</button>}
        {d.state === 'fallen' && !hasKids && <button className="small-btn" onClick={() => run('/reopen')}>Reopen</button>}
        {d.state === 'fallen' && d.impact >= 4 && (
          <button className="small-btn" onClick={() => run('/verify')}>Verify</button>
        )}
        {d.state !== 'fallen' && (
          <button className="small-btn ghost" title="Add a child domino" onClick={() => onAddChild(d.id)}>
            + child
          </button>
        )}
        <button
          className="small-btn ghost danger"
          title="Archive this domino and its children"
          onClick={() => onAct(`/dominoes/${d.id}`, undefined, 'DELETE').catch(() => {})}
        >
          ✕
        </button>
      </div>
    </div>
  );
}

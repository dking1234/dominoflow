import { useMemo } from 'react';
import DominoTile from './DominoTile.jsx';
import AssigneeStack from './AssigneeStack.jsx';
import { Plus, Close, Check, Flag } from './Icons.jsx';

const STATE_LABEL = {
  locked: 'Locked',
  standing: 'Standing',
  tipping: 'Tipping',
  fallen: 'Fallen',
  blocked: 'Blocked',
  stalled: 'Stalled',
};

// Flat/indented list view. `list` and `byId` are already filtered; `fullById`
// and `hasKids` reflect the whole board so actions behave correctly.
export default function Tree({ list, byId, fullById, edges, hasKids, flash, onAct, onAddChild, onAssign, onOpen }) {
  const { roots, kids, waitsOn } = useMemo(() => {
    const kids = new Map();
    const roots = [];
    for (const d of list) {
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
  }, [list, byId, edges]);

  const render = (d, depth) => (
    <div key={d.id}>
      <Row
        d={d}
        depth={depth}
        hasKids={hasKids.has(d.id)}
        waits={waitsOn.get(d.id) || []}
        fullById={fullById}
        flash={flash}
        onAct={onAct}
        onAddChild={onAddChild}
        onAssign={onAssign}
        onOpen={onOpen}
      />
      {(kids.get(d.id) || []).map((k) => render(k, depth + 1))}
    </div>
  );

  return <div className="list-view">{roots.map((d) => render(d, 0))}</div>;
}

function Row({ d, depth, hasKids, waits, fullById, flash, onAct, onAddChild, onAssign, onOpen }) {
  const run = (path, body) => onAct(`/dominoes/${d.id}${path}`, body).catch(() => {});
  const fx = flash.fell.has(d.id) ? 'fx-fall' : flash.unlocked.has(d.id) ? 'fx-unlock' : '';
  const blockers = waits
    .map((e) => ({ e, from: fullById.get(e.from_id) }))
    .filter(({ e, from }) => from && from.state !== 'fallen' && !(e.type === 'partial' && from.progress >= e.threshold));
  const due = d.due_at ? new Date(d.due_at) : null;
  const overdue = due && d.state !== 'fallen' && due < new Date();

  return (
    <div className={`row-d s-${d.state} ${fx}`} style={{ marginLeft: depth * 24 }}>
      <DominoTile
        top={hasKids ? 1 : d.exec_required}
        topDone={hasKids ? (d.state === 'fallen' ? 1 : 0) : d.exec_done}
        bottom={d.impact}
        state={d.state}
        title={`${d.exec_done}/${d.exec_required} executions · impact ${d.impact}`}
      />
      <div className="row-body">
        <div className="row-title">
          <span className={`tag lvl-${d.level}`}>{d.level}</span>
          {onOpen ? (
            <button className="t card-title-btn" onClick={() => onOpen(d.id)} title="Open details, comments and files">
              {d.title}
            </button>
          ) : (
            <span className="t">{d.title}</span>
          )}
          {d.comment_count > 0 && <span className="muted small">· {d.comment_count} comment{d.comment_count === 1 ? '' : 's'}</span>}
          {d.approval_requested_at && <span className="signoff-chip">Sign-off</span>}
          <span className={`tag state s-${d.state}`}>{STATE_LABEL[d.state]}</span>
        </div>
        <div className="progress">
          <div style={{ width: `${Math.round(d.progress * 100)}%` }} />
        </div>
        <div className="meta muted small">
          {hasKids ? `${Math.round(d.progress * 100)}% of children` : `${d.exec_done}/${d.exec_required} executions`}
          {d.owner_name && ` · ${d.owner_name}`}
          {due && <span className={overdue ? 'overdue' : ''}> · due {due.toLocaleDateString()}</span>}
          {blockers.length > 0 && (
            <span> · waits on {blockers.map(({ e, from }) => `${from.title}${e.type === 'partial' ? ` (${Math.round(e.threshold * 100)}%)` : ''}`).join(', ')}</span>
          )}
        </div>
      </div>
      <AssigneeStack d={d} onAssign={onAssign} size={24} />
      <div className="actions">
        {!hasKids && !d.approval_requested_at && ['standing', 'tipping', 'stalled'].includes(d.state) && (
          <button className="chip-btn primary" onClick={() => run('/executions', {})}>
            <Check size={13} /> +1
          </button>
        )}
        {!hasKids && d.state === 'standing' && <button className="chip-btn" onClick={() => run('/start')}>Start</button>}
        {['standing', 'tipping', 'stalled'].includes(d.state) && (
          <button className="chip-btn" onClick={() => run('/block')}>Block</button>
        )}
        {d.state === 'blocked' && <button className="chip-btn" onClick={() => run('/unblock')}>Unblock</button>}
        {d.state === 'fallen' && !hasKids && <button className="chip-btn" onClick={() => run('/reopen')}>Reopen</button>}
        {d.state === 'fallen' && d.impact >= 4 && (
          <button className="chip-btn" onClick={() => run('/verify')}>
            <Flag size={13} /> Verify
          </button>
        )}
        {d.state !== 'fallen' && (
          <button className="chip-btn ghost" title="Add a child domino" onClick={() => onAddChild(d.id)}>
            <Plus size={13} /> child
          </button>
        )}
        <button className="icon-btn ghost sm" title="Archive" onClick={() => onAct(`/dominoes/${d.id}`, undefined, 'DELETE').catch(() => {})}>
          <Close size={14} />
        </button>
      </div>
    </div>
  );
}

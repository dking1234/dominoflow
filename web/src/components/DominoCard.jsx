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

export default function DominoCard({ d, hasKids, blockers, flash, onAct, onAddChild, onAssign }) {
  const run = (path, body) => onAct(`/dominoes/${d.id}${path}`, body).catch(() => {});
  const fx = flash.fell.has(d.id) ? 'fx-fall' : flash.unlocked.has(d.id) ? 'fx-unlock' : '';
  const due = d.due_at ? new Date(d.due_at) : null;
  const overdue = due && d.state !== 'fallen' && due < new Date();
  const pct = Math.round(d.progress * 100);

  return (
    <article className={`card s-${d.state} ${fx}`}>
      <div className="card-top">
        <div className="tags">
          <span className={`tag lvl-${d.level}`}>{d.level}</span>
          <span className={`tag state s-${d.state}`}>{STATE_LABEL[d.state]}</span>
          {d.team_name && <span className="tag team">{d.team_name}</span>}
        </div>
        <button className="icon-btn ghost sm" title="Archive" onClick={() => onAct(`/dominoes/${d.id}`, undefined, 'DELETE').catch(() => {})}>
          <Close size={14} />
        </button>
      </div>

      <div className="card-body">
        <DominoTile
          top={hasKids ? 1 : d.exec_required}
          topDone={hasKids ? (d.state === 'fallen' ? 1 : 0) : d.exec_done}
          bottom={d.impact}
          state={d.state}
          size="sm"
          title={`${d.exec_done}/${d.exec_required} executions · impact ${d.impact}`}
        />
        <div className="card-main">
          <h4 className="card-title">{d.title}</h4>
          <div className="card-meta muted">
            {hasKids ? `${pct}% of children done` : `${d.exec_done}/${d.exec_required} executions`}
            {due && <span className={overdue ? 'overdue' : ''}> · due {due.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>}
          </div>
        </div>
      </div>

      <div className="progress">
        <div style={{ width: `${pct}%` }} />
      </div>

      {blockers.length > 0 && (
        <div className="waits">
          waits on {blockers.map(({ e, from }) => `${from.title}${e.type === 'partial' ? ` (${Math.round(e.threshold * 100)}%)` : ''}`).join(', ')}
        </div>
      )}

      <div className="card-foot">
        <div className="pills">
          <span className="pill">impact {d.impact}</span>
          <AssigneeStack d={d} onAssign={onAssign} />
        </div>
        <div className="card-actions">
          {!hasKids && ['standing', 'tipping', 'stalled'].includes(d.state) && (
            <button className="chip-btn primary" onClick={() => run('/executions', {})}>
              <Check size={13} /> +1
            </button>
          )}
          {!hasKids && d.state === 'standing' && (
            <button className="chip-btn" onClick={() => run('/start')}>Start</button>
          )}
          {['standing', 'tipping', 'stalled'].includes(d.state) && (
            <button className="chip-btn" onClick={() => run('/block')}>Block</button>
          )}
          {d.state === 'blocked' && <button className="chip-btn" onClick={() => run('/unblock')}>Unblock</button>}
          {d.state === 'fallen' && !hasKids && <button className="chip-btn" onClick={() => run('/reopen')}>Reopen</button>}
          {d.state === 'fallen' && d.impact >= 4 && (
            <button className="chip-btn" onClick={() => run('/verify')} title="Verify high-impact fall">
              <Flag size={13} /> Verify
            </button>
          )}
          {d.state !== 'fallen' && (
            <button className="chip-btn ghost" title="Add a child domino" onClick={() => onAddChild(d.id)}>
              <Plus size={13} /> child
            </button>
          )}
        </div>
      </div>
    </article>
  );
}

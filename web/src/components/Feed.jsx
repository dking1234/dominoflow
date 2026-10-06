const VERB = {
  'domino.created': 'placed',
  'domino.started': 'started',
  'domino.execution': 'logged work on',
  'domino.fell': 'knocked down',
  'domino.unlocked': 'unlocked',
  'domino.locked': 'locked',
  'domino.blocked': 'blocked',
  'domino.unblocked': 'unblocked',
  'domino.reopened': 'reopened',
  'domino.verified': 'verified',
  'domino.archived': 'archived',
  'domino.updated': 'edited',
  'edge.created': 'chained into',
  'edge.removed': 'unchained',
};

// Events the cascade produces on its own, not a person's action.
const SYSTEM = { 'domino.unlocked': 'Unlocked', 'domino.locked': 'Locked', 'domino.progress': 'Progress on' };

export default function Feed({ events }) {
  const shown = events.filter((e) => e.type !== 'domino.progress');
  return (
    <div className="panel">
      <h2>Activity</h2>
      <ul className="feed">
        {shown.map((e) => (
          <li key={e.id} className={`ev ${e.type.replace('.', '-')}`}>
            <span className="muted small">{timeAgo(e.created_at)}</span>
            <span>
              {SYSTEM[e.type] ?? `${e.actor_name ?? 'Someone'} ${VERB[e.type] ?? e.type}`} <b>{e.title ?? 'a domino'}</b>
              {e.type === 'domino.execution' && e.payload && (
                <span className="muted"> ({e.payload.execDone}/{e.payload.execRequired})</span>
              )}
            </span>
          </li>
        ))}
        {shown.length === 0 && <li className="muted small">Nothing yet.</li>}
      </ul>
    </div>
  );
}

function timeAgo(ts) {
  const s = Math.max(0, (Date.now() - new Date(ts).getTime()) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

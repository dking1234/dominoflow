import { useState } from 'react';
import Avatar from './Avatar.jsx';
import EdgePanel from './EdgePanel.jsx';
import RiskList from './RiskList.jsx';
import { Bell, Link, Flag } from './Icons.jsx';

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
const SYSTEM = {
  'domino.unlocked': 'Unlocked',
  'domino.locked': 'Locked',
  'domino.stalled': 'Stalled',
  'risk.stalled': 'Risk · stalled:',
  'risk.drifting': 'Risk · over estimate:',
  'risk.overdue': 'Risk · overdue:',
  'risk.resolved': 'Risk cleared on',
};

export default function RightPanel({
  events,
  rewards,
  dominoes,
  edges,
  byId,
  onAdd,
  onRemove,
  alerts = [],
  onFocus,
  onScan,
  scanning,
  tab: tabProp,
  onTab,
}) {
  const [tabState, setTabState] = useState('activity');
  const tab = tabProp ?? tabState;
  const setTab = onTab ?? setTabState;
  const shown = events.filter((e) => e.type !== 'domino.progress');

  return (
    <aside className="rightpanel">
      {rewards && (
        <div className="reward-strip">
          <div className="reward-main">
            <span className="reward-points">{rewards.points}</span>
            <span className="reward-label">points · level {rewards.level}</span>
          </div>
          <div className="reward-side">
            <span title={`${rewards.streak}-day streak`}>×{rewards.momentum.toFixed(1)}</span>
            <span className="muted small">{rewards.falls} falls</span>
          </div>
        </div>
      )}

      <div className="rp-tabs">
        <button className={tab === 'activity' ? 'on' : ''} onClick={() => setTab('activity')}>
          <Bell size={14} /> Activity
        </button>
        <button className={tab === 'risks' ? 'on' : ''} onClick={() => setTab('risks')}>
          <Flag size={14} /> Risks {alerts.length > 0 && <span className="count warn">{alerts.length}</span>}
        </button>
        <button className={tab === 'chains' ? 'on' : ''} onClick={() => setTab('chains')}>
          <Link size={14} /> Chains {edges.length > 0 && <span className="count">{edges.length}</span>}
        </button>
      </div>

      {tab === 'risks' ? (
        <RiskList alerts={alerts} onFocus={onFocus} onScan={onScan} scanning={scanning} />
      ) : tab === 'activity' ? (
        <ul className="notif-list">
          {shown.map((e) => {
            const system = SYSTEM[e.type];
            return (
              <li key={e.id} className="notif">
                {system ? <span className="notif-badge">⚡</span> : <Avatar name={e.actor_name ?? 'System'} size={30} />}
                <div className="notif-body">
                  <p className="notif-text">
                    {system ? (
                      <>
                        <b>{system}</b> {e.title ?? 'a domino'}
                      </>
                    ) : (
                      <>
                        <b>{e.actor_name ?? 'Someone'}</b> {VERB[e.type] ?? e.type} <b>{e.title ?? 'a domino'}</b>
                      </>
                    )}
                    {e.type === 'domino.execution' && e.payload && (
                      <span className="muted"> ({e.payload.execDone}/{e.payload.execRequired})</span>
                    )}
                  </p>
                  <span className="notif-time muted small">{timeAgo(e.created_at)}</span>
                </div>
              </li>
            );
          })}
          {shown.length === 0 && <li className="muted small pad">No activity yet.</li>}
        </ul>
      ) : (
        <div className="rp-chains">
          <EdgePanel dominoes={dominoes} edges={edges} byId={byId} onAdd={onAdd} onRemove={onRemove} />
        </div>
      )}
    </aside>
  );
}

function timeAgo(ts) {
  const s = Math.max(0, (Date.now() - new Date(ts).getTime()) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

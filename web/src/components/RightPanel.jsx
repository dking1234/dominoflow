import Avatar from './Avatar.jsx';
import EdgePanel from './EdgePanel.jsx';
import RiskList from './RiskList.jsx';
import { Bell, Link, Flag, Close, Clock, Repeat, Comment, Check } from './Icons.jsx';

const KIND_ICON = {
  habit: <Repeat size={14} />,
  reminder: <Clock size={14} />,
  mention: <span className="at">@</span>,
  comment: <Comment size={14} />,
  approval_request: <Flag size={14} />,
  approved: <Check size={14} />,
  rejected: <Flag size={14} />,
};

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
  'domino.assigned': 'assigned',
  'plan.replanned': 'replanned',
  'plan.moved_in': 'moved in',
  'plan.moved_out': 'moved out',
  'comment.added': 'commented on',
  'attachment.added': 'attached a file to',
  'approval.requested': 'asked for sign-off on',
  'approval.approved': 'signed off',
  'approval.rejected': 'sent back',
};
const SYSTEM = {
  'domino.unlocked': 'Unlocked',
  'domino.locked': 'Locked',
  'domino.stalled': 'Stalled',
  'risk.stalled': 'Risk · stalled:',
  'risk.drifting': 'Risk · over estimate:',
  'risk.overdue': 'Risk · overdue:',
  'risk.at_risk': 'Risk · may miss deadline:',
  'risk.resolved': 'Risk cleared on',
  'habit.renewed': 'New day for',
};

export default function RightPanel({
  onSettings,
  open,
  onClose,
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
  tab,
  onTab,
  onReplan,
  notifications = [],
  unread = 0,
  onReadAll,
  onOpen,
}) {
  if (!open) return null;
  const shown = events.filter((e) => !['domino.progress', 'comment.edited', 'comment.deleted', 'attachment.removed'].includes(e.type));
  const focus = (id) => { onFocus(id); onClose(); };

  return (
    <div className="drawer-overlay" onMouseDown={onClose}>
      <aside className="rightpanel drawer" onMouseDown={(e) => e.stopPropagation()}>
        <div className="rp-header">
          <h3>Notifications</h3>
          <button className="icon-btn ghost" onClick={onClose} title="Close"><Close size={16} /></button>
        </div>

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
          <button className={tab === 'inbox' ? 'on' : ''} onClick={() => onTab('inbox')}>
            <Clock size={14} /> Inbox {unread > 0 && <span className="count warn">{unread}</span>}
          </button>
          <button className={tab === 'activity' ? 'on' : ''} onClick={() => onTab('activity')}>
            <Bell size={14} /> Activity
          </button>
          <button className={tab === 'risks' ? 'on' : ''} onClick={() => onTab('risks')}>
            <Flag size={14} /> Risks {alerts.length > 0 && <span className="count warn">{alerts.length}</span>}
          </button>
          <button className={tab === 'chains' ? 'on' : ''} onClick={() => onTab('chains')}>
            <Link size={14} /> Chains {edges.length > 0 && <span className="count">{edges.length}</span>}
          </button>
        </div>

        {tab === 'inbox' ? (
          <ul className="notif-list">
            <li className="row" style={{ justifyContent: 'flex-end' }}>
              {onSettings && (
                <button className="chip-btn ghost" onClick={onSettings} style={{ marginRight: 'auto' }} title="Email, browser, phone and WhatsApp">
                  Notification settings…
                </button>
              )}
              {unread > 0 && <button className="chip-btn ghost" onClick={onReadAll}>Mark all read</button>}
            </li>
            {notifications.map((n) => (
              <li key={n.id} className={`notif ${n.read_at ? '' : 'unread'}`}>
                <span className="notif-badge">{KIND_ICON[n.kind] ?? <Clock size={14} />}</span>
                <div className="notif-body">
                  <p className="notif-text">
                    {n.domino_id ? (
                      <button className="link" onClick={() => (onOpen ? (onOpen(n.domino_id), onClose()) : focus(n.domino_id))}>{n.title}</button>
                    ) : (
                      <b>{n.title}</b>
                    )}
                    {n.domino_state === 'fallen' && <span className="muted"> · done</span>}
                    {n.body && <span className="notif-sub muted small">{n.body}</span>}
                  </p>
                  <span className="notif-time muted small">{timeAgo(n.created_at)}</span>
                </div>
              </li>
            ))}
            {notifications.length === 0 && (
              <li className="muted small pad">No reminders yet. Set one from a domino's menu (Repeat &amp; remind…).</li>
            )}
          </ul>
        ) : tab === 'risks' ? (
          <RiskList alerts={alerts} onFocus={focus} onScan={onScan} scanning={scanning} onReplan={onReplan} />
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
                        <><b>{system}</b> {e.title ?? 'a domino'}</>
                      ) : (
                        <><b>{e.actor_name ?? 'Someone'}</b> {VERB[e.type] ?? e.type} <b>{e.title ?? 'a domino'}</b></>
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
    </div>
  );
}

function timeAgo(ts) {
  const s = Math.max(0, (Date.now() - new Date(ts).getTime()) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

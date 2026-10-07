import { Columns, List, Chat, Calendar, Users, Bell, Settings, Logout, Bolt } from './Icons.jsx';

// Far-left icon rail. The view icons are wired; the rest are placeholders
// kept visually consistent with the dashboard shell.
export default function Rail({ view, onView, onLogout, onPlan, riskCount = 0, onRisks }) {
  return (
    <nav className="rail">
      <div className="rail-logo" title="DominoFlow">▚</div>
      <div className="rail-group">
        <button className={`rail-btn ${view === 'board' ? 'on' : ''}`} title="Board" onClick={() => onView('board')}>
          <Columns />
        </button>
        <button className={`rail-btn ${view === 'list' ? 'on' : ''}`} title="List / tree" onClick={() => onView('list')}>
          <List />
        </button>
        <button className="rail-btn" title="Plan with AI" onClick={onPlan}>
          <Bolt />
        </button>
        <button className="rail-btn" title="Discussion (soon)" disabled>
          <Chat />
        </button>
        <button className="rail-btn" title="Timeline (soon)" disabled>
          <Calendar />
        </button>
        <button className={`rail-btn ${view === 'team' ? 'on' : ''}`} title="Team" onClick={() => onView('team')}>
          <Users />
        </button>
      </div>
      <div className="rail-group bottom">
        <button className="rail-btn badge-host" title={riskCount ? `${riskCount} open risks` : 'Risks'} onClick={onRisks}>
          <Bell />
          {riskCount > 0 && <span className="rail-badge">{riskCount > 9 ? '9+' : riskCount}</span>}
        </button>
        <button className="rail-btn" title="Settings (soon)" disabled>
          <Settings />
        </button>
        <button className="rail-btn" title="Sign out" onClick={onLogout}>
          <Logout />
        </button>
      </div>
    </nav>
  );
}

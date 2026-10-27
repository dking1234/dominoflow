import Avatar from './Avatar.jsx';
import { Columns, List, Bolt, Chat, Calendar, Bell, Settings, Users, Moon, Sun, Help, Logout, Target, Review, Chart, Compass, Flag } from './Icons.jsx';

// Far-left icon rail. View / plan / risks icons are wired; the rest are placeholders.
export default function Rail({ user, onProfile, chatOpen = false, onChat, personal = false, guest = false, view, onView, onLogout, onPlan, agentCount = null, riskCount = 0, unread = 0, onRisks, theme, onToggleTheme }) {
  const badge = riskCount + unread;
  return (
    <nav className="rail">
      <div className="rail-logo" title="DominoFlow">
        <Bolt size={20} />
      </div>
      <div className="rail-group">
        <button className={`rail-btn ${view === 'today' ? 'on' : ''}`} title="Today" onClick={() => onView('today')}>
          <Target />
        </button>
        <button className={`rail-btn ${view === 'board' ? 'on' : ''}`} title="Board" onClick={() => onView('board')}>
          <Columns />
        </button>
        <button className={`rail-btn ${view === 'list' ? 'on' : ''}`} title="List / tree" onClick={() => onView('list')}>
          <List />
        </button>
        {!guest && (
          <button className="rail-btn gold" title="Plan with AI" onClick={onPlan}>
          <Bolt />
        </button>
        )}
        <button
          className="rail-btn badge-host"
          title={[unread && `${unread} unread`, riskCount && `${riskCount} open risks`].filter(Boolean).join(' · ') || 'Inbox & risks'}
          onClick={onRisks}
        >
          <Bell />
          {badge > 0 && <span className="rail-badge">{badge > 9 ? '9+' : badge}</span>}
        </button>
        {!guest && (
          <button className={`rail-btn ${chatOpen ? 'on' : ''}`} title="Assistant" onClick={onChat} aria-pressed={chatOpen}>
          <Chat />
        </button>
        )}
        {agentCount !== null && (
          <button className={`rail-btn badge-host ${view === 'agent' ? 'on' : ''}`} title={agentCount ? `Chief of staff · ${agentCount} suggestion${agentCount === 1 ? '' : 's'}` : 'Chief of staff'} onClick={() => onView('agent')}>
            <Compass />
            {agentCount > 0 && <span className="rail-badge gold">{agentCount > 9 ? '9+' : agentCount}</span>}
          </button>
        )}
        {!guest && (
          <button className={`rail-btn ${view === 'review' ? 'on' : ''}`} title="Weekly review" onClick={() => onView('review')}>
          <Review />
        </button>
        )}
        {!guest && (
          <button className={`rail-btn ${view === 'goals' ? 'on' : ''}`} title="Goals & portfolio" onClick={() => onView('goals')}>
            <Flag />
          </button>
        )}
        {!guest && (
          <button className={`rail-btn ${view === 'forecasts' ? 'on' : ''}`} title="Forecasts" onClick={() => onView('forecasts')}>
          <Calendar />
        </button>
        )}
        {!guest && (
          <button className={`rail-btn ${view === 'reports' ? 'on' : ''}`} title={personal ? 'Personal report' : 'Team report'} onClick={() => onView('reports')}>
          <Chart />
        </button>
        )}
        {!personal && !guest && (
          <button className={`rail-btn ${view === 'team' ? 'on' : ''}`} title="Team" onClick={() => onView('team')}>
            <Users />
          </button>
        )}
      </div>
      <div className="rail-group bottom">
        <button className={`rail-btn ${view === 'settings' ? 'on' : ''}`} title={user?.isSuperAdmin ? 'Settings (system)' : 'Settings'} onClick={() => onView('settings')}>
          <Settings />
        </button>
        <button className="rail-btn rail-me" title="Your profile and photo" onClick={onProfile}>
          {user ? <Avatar name={user.name} src={user.avatar} size={30} /> : <Settings />}
        </button>
        <button className={`rail-btn ${view === 'help' ? 'on' : ''}`} title="Help: questions and answers" onClick={() => onView('help')}>
          <Help />
        </button>
        <button className="rail-btn" title={theme === 'light' ? 'Dark mode' : 'Light mode'} onClick={onToggleTheme}>
          {theme === 'light' ? <Moon /> : <Sun />}
        </button>
        <button className="rail-btn" title="Sign out" onClick={onLogout}>
          <Logout />
        </button>
      </div>
    </nav>
  );
}

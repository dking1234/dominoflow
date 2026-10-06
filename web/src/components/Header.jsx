export default function Header({ user, rewards, onLogout }) {
  return (
    <header className="header">
      <div className="brand">
        <span className="logo">▚</span> DominoFlow
      </div>
      {rewards && (
        <div className="stats">
          <Stat label="Points" value={rewards.points} />
          {rewards.pending > 0 && <Stat label="Pending" value={rewards.pending} muted />}
          <Stat label="Level" value={rewards.level} />
          <Stat label="Momentum" value={`×${rewards.momentum.toFixed(1)}`} hint={`${rewards.streak}-day streak`} />
          <Stat label="Falls" value={rewards.falls} />
        </div>
      )}
      <div className="who">
        <span>{user.name}</span>
        <button className="ghost" onClick={onLogout}>
          Sign out
        </button>
      </div>
    </header>
  );
}

function Stat({ label, value, hint, muted }) {
  return (
    <div className={`stat ${muted ? 'muted' : ''}`} title={hint}>
      <span className="v">{value}</span>
      <span className="l">{label}</span>
    </div>
  );
}

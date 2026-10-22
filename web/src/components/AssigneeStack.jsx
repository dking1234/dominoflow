import Avatar from './Avatar.jsx';
import { Users } from './Icons.jsx';

/** Who is on a domino: assignees (stacked), else the owner. Click to (re)assign. */
export default function AssigneeStack({ d, onAssign, size = 22 }) {
  const people = d.assignees?.length ? d.assignees : d.owner_name ? [{ id: d.owner_id, name: d.owner_name, avatar: d.owner_avatar }] : [];
  const label = d.assignees?.length
    ? `Assigned: ${d.assignees.map((a) => a.name).join(', ')}`
    : d.owner_name
      ? `Owner: ${d.owner_name} (not assigned)`
      : 'Nobody yet';
  const clickable = onAssign && d.state !== 'fallen';
  const inner = people.length ? (
    <span className="stack-avatars">
      {people.slice(0, 3).map((p) => (
        <Avatar key={p.id} name={p.name} src={p.avatar} size={size} title={label} />
      ))}
      {people.length > 3 && <span className="pill">+{people.length - 3}</span>}
    </span>
  ) : (
    <span className="pill">unassigned</span>
  );
  if (!clickable) return <span title={label}>{inner}</span>;
  return (
    <button className="assignee-btn" title={`${label} · click to assign`} onClick={() => onAssign(d)}>
      {inner}
      <Users size={13} />
    </button>
  );
}

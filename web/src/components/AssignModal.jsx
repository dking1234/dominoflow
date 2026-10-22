import { useEffect, useState } from 'react';
import { api } from '../api.js';
import Avatar from './Avatar.jsx';
import { Close, Users } from './Icons.jsx';

/** Pick who works on a domino, with ranked suggestions (skills × free time × on-time record). */
export default function AssignModal({ domino, users, me, onClose, onSaved, notify }) {
  const [suggestions, setSuggestions] = useState(null);
  const [picked, setPicked] = useState(() => new Set((domino?.assignees ?? []).map((a) => a.id)));
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!domino) return;
    setPicked(new Set((domino.assignees ?? []).map((a) => a.id)));
    api(`/dominoes/${domino.id}/suggest-assignees`)
      .then((r) => setSuggestions(r.suggestions))
      .catch(() => setSuggestions([]));
  }, [domino]);

  if (!domino) return null;
  const ranked = suggestions ?? [];
  const rankedIds = new Set(ranked.map((s) => s.userId));
  const others = users.filter((u) => u.role !== 'viewer' && !rankedIds.has(u.id));
  const toggle = (id) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  async function save(ids = [...picked]) {
    setBusy(true);
    try {
      await api(`/dominoes/${domino.id}/assignees`, { method: 'PUT', body: { userIds: ids } });
      notify?.(ids.length ? `Assigned to ${ids.length} ${ids.length === 1 ? 'person' : 'people'}` : 'Unassigned', 'success');
      onSaved?.();
      onClose();
    } catch (err) {
      notify?.(err.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  const best = ranked[0]?.score || 1;

  return (
    <div className="modal-overlay" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <button className="icon-btn ghost modal-close" onClick={onClose} title="Close">
          <Close size={16} />
        </button>
        <div className="panel stack">
          <h2>
            <Users size={13} /> Assign
          </h2>
          <p className="muted small assign-for">
            <b>{domino.title}</b>
            {domino.skills?.length > 0 && <> · needs {domino.skills.join(', ')}</>}
            {domino.team_name && <> · {domino.team_name}</>}
          </p>
          {suggestions === null && <p className="muted small">Ranking people…</p>}
          <ul className="assign-list">
            {ranked.map((s, i) => (
              <li key={s.userId} className={picked.has(s.userId) ? 'on' : ''}>
                <label className="assign-row">
                  <input type="checkbox" checked={picked.has(s.userId)} onChange={() => toggle(s.userId)} />
                  <Avatar name={s.name} src={users.find((u) => u.id === s.userId)?.avatar} size={28} />
                  <span className="assign-main">
                    <span className="assign-name">
                      {s.name}
                      {s.userId === me.id && <span className="muted"> (you)</span>}
                      {i === 0 && <span className="best">best fit</span>}
                      {!s.inTeam && domino.team_id && <span className="muted small"> · not in team</span>}
                    </span>
                    <span className="muted small">{s.reason}</span>
                  </span>
                  <span className="fit" title={`fit score ${s.score}`}>
                    <span style={{ width: `${Math.round((s.score / best) * 100)}%` }} />
                  </span>
                </label>
              </li>
            ))}
            {others.map((u) => (
              <li key={u.id} className={picked.has(u.id) ? 'on' : ''}>
                <label className="assign-row">
                  <input type="checkbox" checked={picked.has(u.id)} onChange={() => toggle(u.id)} />
                  <Avatar name={u.name} src={u.avatar} size={28} />
                  <span className="assign-main">
                    <span className="assign-name">{u.name}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <div className="row">
            <button className="ghost" onClick={() => save([])} disabled={busy || picked.size === 0}>
              Clear
            </button>
            <button className="primary grow" onClick={() => save()} disabled={busy}>
              {busy ? 'Saving…' : picked.size ? `Assign ${picked.size}` : 'Save'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

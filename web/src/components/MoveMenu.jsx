import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { Building, Home, Move } from './Icons.jsx';

// "Move to…" for a top-level plan: sends it (and everything under it) to another workspace.
export default function MoveMenu({ plan, user, workspaces, onMoved, notify }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const box = useRef(null);
  const targets = workspaces.filter((w) => w.id !== user.workspace.id && w.role !== 'viewer');

  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => box.current && !box.current.contains(e.target) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  if (!targets.length) return null;

  const move = async (w) => {
    const where = w.kind === 'personal' ? 'your personal workspace' : w.name;
    if (!window.confirm(`Move "${plan.title}" and everything under it to ${where}?`)) return;
    setBusy(true);
    try {
      const r = await api(`/dominoes/${plan.id}/move`, { method: 'POST', body: { workspaceId: w.id } });
      const extra = [];
      if (r.dependenciesRemoved) extra.push(`${r.dependenciesRemoved} link${r.dependenciesRemoved === 1 ? '' : 's'} to other plans removed`);
      if (r.assignmentsRemoved) extra.push(`${r.assignmentsRemoved} assignment${r.assignmentsRemoved === 1 ? '' : 's'} cleared`);
      notify(`Moved ${r.moved} domino${r.moved === 1 ? '' : 'es'} to ${where}${extra.length ? ` · ${extra.join(' · ')}` : ''}`, 'success');
      setOpen(false);
      onMoved();
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="move-menu" ref={box}>
      <button className="chip-btn" onClick={() => setOpen((o) => !o)} title="Move this plan to another workspace" disabled={busy}>
        <Move size={14} /> Move to…
      </button>
      {open && (
        <div className="ws-menu right" role="menu">
          <div className="ws-menu-head">Move plan to</div>
          {targets.map((w) => {
            const I = w.kind === 'personal' ? Home : Building;
            return (
              <button key={w.id} className="ws-item" role="menuitem" onClick={() => move(w)} disabled={busy}>
                <span className={`ws-icon sm ${w.kind}`}>
                  <I size={14} />
                </span>
                <span className="ws-name">{w.kind === 'personal' ? 'Personal' : w.name}</span>
              </button>
            );
          })}
          <p className="ws-note">Links to plans that stay behind are removed. People who aren't in the new workspace are unassigned.</p>
        </div>
      )}
    </div>
  );
}

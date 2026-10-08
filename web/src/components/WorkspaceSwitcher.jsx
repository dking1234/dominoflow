import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { Building, Check, ChevronDown, Home, Logout, Plus } from './Icons.jsx';

// Top of the sidebar: which workspace is open, switch between them, create a team workspace, leave one.
export default function WorkspaceSwitcher({ user, workspaces, onOpened, notify }) {
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const box = useRef(null);
  const current = user.workspace;

  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => box.current && !box.current.contains(e.target) && setOpen(false);
    const esc = (e) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  const run = async (path, body, done) => {
    setBusy(true);
    try {
      const out = await api(path, { method: 'POST', body });
      setOpen(false);
      setCreating(false);
      setName('');
      onOpened(out);
      if (done) notify(done, 'success');
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const label = (w) => (w.kind === 'personal' ? 'Personal' : w.name);
  const Icon = current.kind === 'personal' ? Home : Building;

  return (
    <div className="ws" ref={box}>
      <button className="ws-current" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="menu">
        <span className={`ws-icon ${current.kind}`}>
          <Icon size={16} />
        </span>
        <span className="ws-names">
          <span className="ws-name">{label(current)}</span>
          <span className="ws-kind">{current.kind === 'personal' ? 'Only you' : `Team · ${current.role}`}</span>
        </span>
        <ChevronDown size={15} />
      </button>

      {open && (
        <div className="ws-menu" role="menu">
          <div className="ws-menu-head">Workspaces</div>
          {workspaces.map((w) => {
            const I = w.kind === 'personal' ? Home : Building;
            const on = w.id === current.id;
            return (
              <button
                key={w.id}
                role="menuitem"
                className={`ws-item ${on ? 'on' : ''}`}
                disabled={busy}
                onClick={() => (on ? setOpen(false) : run(`/workspaces/${w.id}/switch`))}
              >
                <span className={`ws-icon sm ${w.kind}`}>
                  <I size={14} />
                </span>
                <span className="ws-names">
                  <span className="ws-name">{label(w)}</span>
                  <span className="ws-kind">
                    {w.kind === 'personal' ? 'Private' : `${w.memberCount} member${w.memberCount === 1 ? '' : 's'}`} ·{' '}
                    {w.openDominoes} open
                  </span>
                </span>
                {on && <Check size={15} />}
              </button>
            );
          })}

          {creating ? (
            <form
              className="ws-create"
              onSubmit={(e) => {
                e.preventDefault();
                if (name.trim()) run('/workspaces', { name: name.trim() }, `Created ${name.trim()}. Invite people from the Team view.`);
              }}
            >
              <input autoFocus placeholder="Team workspace name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
              <button className="primary-btn" disabled={busy || !name.trim()}>
                Create
              </button>
            </form>
          ) : (
            <button className="ws-item add" role="menuitem" onClick={() => setCreating(true)}>
              <span className="ws-icon sm add">
                <Plus size={14} />
              </span>
              <span className="ws-name">Create team workspace</span>
            </button>
          )}

          {current.kind === 'team' && (
            <button
              className="ws-item danger"
              role="menuitem"
              disabled={busy}
              onClick={() => {
                if (window.confirm(`Leave ${current.name}? You'll lose access to its dominoes.`)) {
                  run(`/workspaces/${current.id}/leave`, undefined, `You left ${current.name}`);
                }
              }}
            >
              <span className="ws-icon sm">
                <Logout size={14} />
              </span>
              <span className="ws-name">Leave {current.name}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

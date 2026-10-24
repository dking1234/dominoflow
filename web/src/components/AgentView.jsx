import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import Avatar from './Avatar.jsx';
import { Bell, Calendar, Check, Close, Sparkle, Users, Review } from './Icons.jsx';

const KIND = {
  nudge: { label: 'Nudge', verb: 'Send nudge', Icon: Bell },
  unblock: { label: 'Unblock', verb: 'Ask for help', Icon: Bell },
  chase_signoff: { label: 'Sign-off', verb: 'Send reminder', Icon: Review },
  reassign: { label: 'Rebalance', verb: 'Move it', Icon: Users },
  assign_owner: { label: 'Assign', verb: 'Assign', Icon: Users },
  reschedule: { label: 'Deadline', verb: 'Change date', Icon: Calendar },
};
const STATUS = { applied: 'Done', dismissed: 'Dismissed', expired: 'No longer needed' };
const ago = (t) => {
  const m = Math.round((Date.now() - Date.parse(t)) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
};
const toLocalInput = (iso) => {
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

function Proposal({ p, users, onOpen, onDecide, busy }) {
  const k = KIND[p.kind] ?? KIND.nudge;
  const [msg, setMsg] = useState(p.message ?? '');
  const [due, setDue] = useState(p.payload?.dueAt ? toLocalInput(p.payload.dueAt) : '');
  const [to, setTo] = useState(p.payload?.to ?? p.targetUserId ?? '');
  const [editing, setEditing] = useState(false);
  const moves = p.kind === 'reassign' || p.kind === 'assign_owner';
  const sends = ['nudge', 'unblock', 'chase_signoff'].includes(p.kind);
  const person = users.find((u) => u.id === (moves ? to : p.targetUserId));

  const approve = () => {
    const edits = {};
    if (msg.trim() && msg.trim() !== (p.message ?? '')) edits.message = msg.trim();
    if (p.kind === 'reschedule' && due && new Date(due).toISOString() !== p.payload.dueAt) edits.dueAt = new Date(due).toISOString();
    if (moves && to && to !== p.payload.to) edits.userId = to;
    onDecide(p, 'apply', edits);
  };

  return (
    <article className={`agent-card ${p.priority === 1 ? 'urgent' : ''}`}>
      <header className="agent-card-head">
        <span className={`agent-kind k-${p.kind}`}>
          <k.Icon size={13} /> {k.label}
        </span>
        {p.priority === 1 && <span className="agent-urgent">Urgent</span>}
        <span className="spacer" />
        {person && (
          <span className="agent-person" title={person.name}>
            <Avatar name={person.name} src={person.avatar} size={22} />
            <span className="clip">{person.name.split(' ')[0]}</span>
          </span>
        )}
      </header>
      <h3>{p.title}</h3>
      <p className="agent-reason">{p.reason}</p>
      {p.evidence?.length > 0 && (
        <div className="agent-evidence">
          {p.evidence.map((e, i) => (
            <blockquote key={i}>
              “{e.text}”
              <cite>
                {e.author ?? 'Someone'}
                {e.at ? ` · ${new Date(e.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}` : ''}
              </cite>
            </blockquote>
          ))}
        </div>
      )}

      {editing && (
        <div className="agent-edit">
          {moves && (
            <label>
              Give it to
              <select value={to} onChange={(e) => setTo(e.target.value)}>
                {users
                  .filter((u) => u.role !== 'viewer')
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
              </select>
            </label>
          )}
          {p.kind === 'reschedule' && (
            <label>
              New deadline
              <input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />
            </label>
          )}
          {(sends || p.kind === 'reschedule') && (
            <label>
              Message {sends ? `to ${person?.name.split(' ')[0] ?? 'them'}` : '(optional)'}
              <textarea rows={3} value={msg} maxLength={500} onChange={(e) => setMsg(e.target.value)} />
            </label>
          )}
        </div>
      )}
      {!editing && sends && msg && <p className="agent-msg">{msg}</p>}

      <footer className="agent-actions">
        {p.dominoId && (
          <button className="link-btn" onClick={(e) => onOpen(p.dominoId, e.currentTarget.getBoundingClientRect())}>
            Open task
          </button>
        )}
        <span className="spacer" />
        {(sends || moves || p.kind === 'reschedule') && (
          <button className="chip-btn" onClick={() => setEditing((v) => !v)} disabled={busy}>
            {editing ? 'Done editing' : 'Edit'}
          </button>
        )}
        <button className="chip-btn" onClick={() => onDecide(p, 'dismiss')} disabled={busy} title="Not now (it won't come back for a week)">
          <Close size={13} /> Dismiss
        </button>
        <button className="primary-btn" onClick={approve} disabled={busy}>
          <Check size={13} /> {busy ? 'Working…' : k.verb}
        </button>
      </footer>
    </article>
  );
}

// Chief of staff: what needs a lead's attention, with one-click actions. Nothing happens without approval.
export default function AgentView({ users, refreshKey, onOpen, onChanged, notify }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(null);
  const [running, setRunning] = useState(false);

  const load = useCallback(
    () =>
      api('/agent')
        .then(setData)
        .catch((err) => notify(err.message, 'error')),
    [notify],
  );
  useEffect(() => {
    load();
  }, [load, refreshKey]);

  const run = async () => {
    setRunning(true);
    try {
      const r = await api('/agent/run', { method: 'POST' });
      setData(r);
      notify(r.result.new ? `${r.result.new} new suggestion${r.result.new === 1 ? '' : 's'}` : 'Checked: nothing new', 'success');
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      setRunning(false);
    }
  };

  const decide = async (p, action, edits = {}) => {
    setBusy(p.id);
    try {
      await api(`/agent/proposals/${p.id}/${action}`, { method: 'POST', body: edits });
      notify(action === 'apply' ? 'Done' : 'Dismissed for a week', 'success');
      await load();
      onChanged?.();
    } catch (err) {
      notify(err.message, 'error');
      await load();
    } finally {
      setBusy(null);
    }
  };

  if (!data) return <div className="agent"><p className="muted pad">Loading…</p></div>;
  const open = data.proposals.filter((p) => p.status === 'proposed');
  const done = data.proposals.filter((p) => p.status !== 'proposed');

  return (
    <div className="agent">
      <section className="agent-brief">
        <span className="agent-orb">
          <Sparkle size={20} />
        </span>
        <div className="agent-brief-text">
          <div className="agent-brief-top">
            <h2>Chief of staff</h2>
            {data.run && (
              <span className="muted small">
                Checked {ago(data.run.at)} · {data.run.mode === 'llm' ? 'AI briefing' : 'rules'}
              </span>
            )}
          </div>
          {data.run?.briefing ? (
            data.run.briefing.split('\n').filter(Boolean).map((l, i) => <p key={i}>{l.replace(/^[-•]\s*/, '')}</p>)
          ) : (
            <p className="muted">I check the workspace every hour for late, stuck or unbalanced work and suggest what to do. Nothing changes until you approve.</p>
          )}
        </div>
        <button className="chip-btn" onClick={run} disabled={running}>
          <Sparkle size={13} /> {running ? 'Checking…' : 'Check now'}
        </button>
      </section>

      {open.length === 0 ? (
        <div className="agent-clear">
          <Check size={22} />
          <p>All clear. Nothing needs your attention right now.</p>
        </div>
      ) : (
        <div className="agent-list">
          {open.map((p) => (
            <Proposal key={p.id} p={p} users={users} onOpen={onOpen} onDecide={decide} busy={busy === p.id} />
          ))}
        </div>
      )}

      {done.length > 0 && (
        <details className="agent-history">
          <summary>Recent decisions ({done.length})</summary>
          {done.map((p) => (
            <div key={p.id} className={`agent-done st-${p.status}`}>
              <span className="agent-done-st">{STATUS[p.status]}</span>
              <span className="clip">{p.title}</span>
              <span className="muted small">{p.decidedAt ? ago(p.decidedAt) : ''}</span>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}

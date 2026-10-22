import { useState } from 'react';
import Avatar from './Avatar.jsx';
import { Plus, Close, Check, Flag, Calendar, DotsV, Link, Bolt, Repeat, Clock, Timer, Target, Comment, Paperclip, Lock } from './Icons.jsx';

const PRIORITY = (impact) => (impact >= 5 ? { key: 'high', label: 'High' } : impact >= 3 ? { key: 'med', label: 'Medium' } : { key: 'low', label: 'Low' });
const fmtDate = (d) => d.toLocaleDateString('en-US', { month: 'short', day: '2-digit', year: 'numeric' });

const REPEAT = { daily: 'Daily', weekdays: 'Weekdays', weekly: 'Weekly' };

export default function DominoCard({ d, hasKids, blockers, flash, onAct, onAddChild, links = 0, unlocks = 0, isNext = false, onAssign, critical = false, tools, step }) {
  const [menu, setMenu] = useState(false);
  const run = (path, body) => { setMenu(false); onAct(`/dominoes/${d.id}${path}`, body).catch(() => {}); };
  const archive = () => { setMenu(false); onAct(`/dominoes/${d.id}`, undefined, 'DELETE').catch(() => {}); };
  const fx = flash.fell.has(d.id) ? 'fx-fall' : flash.unlocked.has(d.id) ? 'fx-unlock' : '';
  const prio = PRIORITY(d.impact);
  const due = d.due_at ? new Date(d.due_at) : null;
  const dateShown = due || (d.created_at ? new Date(d.created_at) : null);
  const overdue = due && d.state !== 'fallen' && due < new Date();
  const pct = Math.round(d.progress * 100);
  const frac = hasKids ? `${pct}%` : `${d.exec_done}/${d.exec_required}`;
  const canWork = !hasKids && ['standing', 'tipping', 'stalled'].includes(d.state);

  return (
    <article className={`card s-${d.state} ${fx} ${isNext ? 'is-next' : ''} ${critical ? 'is-critical' : ''}`}>
      <div className="card-head">
        <CardPerson d={d} onAssign={onAssign} />
        <div className="card-menu-host">
          <button className="icon-btn ghost sm" title="Actions" onClick={() => setMenu((m) => !m)}>
            <DotsV size={15} />
          </button>
          {menu && (
            <>
              <div className="menu-backdrop" onClick={() => setMenu(false)} />
              <div className="menu">
                {tools && canWork && <button onClick={() => { setMenu(false); tools.focus(d); }}><Timer size={13} /> Focus</button>}
                {tools && d.state !== 'fallen' && <button onClick={() => { setMenu(false); tools.pick(d); }}><Target size={13} /> Add to Today</button>}
                {tools && <button onClick={() => { setMenu(false); tools.schedule(d, hasKids); }}><Repeat size={13} /> Repeat &amp; remind…</button>}
                {!hasKids && d.state === 'standing' && <button onClick={() => run('/start')}>Start</button>}
                {tools?.open && <button onClick={() => { setMenu(false); tools.open(d.id); }}><Comment size={13} /> Details &amp; comments</button>}
                {canWork && !d.approval_requested_at && <button onClick={() => run('/executions', {})}>Log execution (+1)</button>}
                {['standing', 'tipping', 'stalled'].includes(d.state) && <button onClick={() => run('/block')}>Block</button>}
                {d.state === 'blocked' && <button onClick={() => run('/unblock')}>Unblock</button>}
                {d.state === 'fallen' && !hasKids && <button onClick={() => run('/reopen')}>Reopen</button>}
                {d.state === 'fallen' && d.pending_review && <button onClick={() => run('/verify')}>Verify</button>}
                {d.state !== 'fallen' && <button onClick={() => { setMenu(false); onAddChild(d.id); }}>Add child</button>}
                {onAssign && d.state !== 'fallen' && <button onClick={() => { setMenu(false); onAssign(d); }}>Assign…</button>}
                <button className="danger" onClick={archive}>Archive</button>
              </div>
            </>
          )}
        </div>
      </div>
      <div className="tags">
          {step && <span className="step-chip" title="Step in the plan's sequence">{step}</span>}
          <span className={`prio p-${prio.key}`}>{prio.label}</span>
          {critical && <span className="crit-chip" title="On the critical path: any delay here delays the plan">Critical</span>}
          {d.team_name && <span className="team-chip">{d.team_name}</span>}
          {d.approval_requested_at ? (
            <span className="signoff-chip" title="Finished; waiting for a lead to sign it off">
              <Flag size={11} /> Sign-off
            </span>
          ) : (
            d.requires_approval && d.state !== 'fallen' && (
              <span className="habit-chip muted-chip" title="Needs sign-off before it falls">
                <Lock size={11} />
              </span>
            )
          )}
          {d.recurrence && (
            <span className="habit-chip" title="Habit: stands back up each period">
              <Repeat size={11} /> {REPEAT[d.recurrence]}
            </span>
          )}
          {d.remind_at && !d.reminded_at && d.state !== 'fallen' && (
            <span className="habit-chip" title={`Reminder ${new Date(d.remind_at).toLocaleString()}`}>
              <Clock size={11} />
            </span>
          )}
          {dateShown && (
            <span className={`datechip ${overdue ? 'overdue' : ''}`}>
              <Calendar size={12} /> {fmtDate(dateShown)}
            </span>
          )}
        </div>

      <h4 className="card-title">
        {tools?.open ? (
          <button className="card-title-btn" onClick={() => tools.open(d.id)} title="Open details, comments and files">
            {d.title}
          </button>
        ) : (
          d.title
        )}
      </h4>
      <p className="card-desc">
        {d.description
          ? d.description
          : hasKids
            ? `${pct}% of child dominoes have fallen.`
            : `${d.level} · ${d.exec_done} of ${d.exec_required} executions logged, impact ${d.impact}.`}
      </p>

      {blockers.length > 0 && (
        <div className="waits">waits on {blockers.map(({ e, from }) => `${from.title}${e.type === 'partial' ? ` (${Math.round(e.threshold * 100)}%)` : ''}`).join(', ')}</div>
      )}

      {(canWork || hasKids || d.state === 'fallen') && (
        <div className="progress-row">
          <div className="progress"><div style={{ width: `${pct}%` }} /></div>
          <span className="frac">{frac}</span>
        </div>
      )}

      <div className="card-foot">
        <div className="who">
          {isNext && <span className="next-badge" title="Highest leverage right now"><Bolt size={11} /> next</span>}
        </div>
        <div className="metrics">
          {d.approval_requested_at && (
            <button className="quick ghost" title="Review and sign off" onClick={() => tools?.open?.(d.id)}>
              <Flag size={12} /> Review
            </button>
          )}
          {canWork && !d.approval_requested_at && (
            <button className="quick" title="Log execution" onClick={() => run('/executions', {})}>
              <Check size={13} /> +1
            </button>
          )}
          {!hasKids && d.state === 'standing' && (
            <button className="quick ghost" title="Start" onClick={() => run('/start')}>Start</button>
          )}
          {d.state === 'blocked' && <button className="quick ghost" onClick={() => run('/unblock')}>Unblock</button>}
          {d.state === 'fallen' && d.pending_review && (
            <button className="quick ghost" title="Confirm this really fell and release its points" onClick={() => run('/verify')}><Flag size={12} /> Verify</button>
          )}
          {unlocks > 0 && <span className="metric" title={`unlocks ${unlocks}`}><Bolt size={13} /> {unlocks}</span>}
          <span className="metric" title={`${links} chain${links === 1 ? '' : 's'}`}><Link size={13} /> {links}</span>
          {d.attachment_count > 0 && (
            <button className="metric metric-btn" title={`${d.attachment_count} file${d.attachment_count === 1 ? '' : 's'}`} onClick={() => tools?.open?.(d.id)}>
              <Paperclip size={13} /> {d.attachment_count}
            </button>
          )}
          <button className="metric metric-btn" title="Comments" onClick={() => tools?.open?.(d.id)}>
            <Comment size={13} /> {d.comment_count ?? 0}
          </button>
        </div>
      </div>
    </article>
  );
}

/** Who this domino is on: the assignee(s), else the owner — photo and name, like a contact card. */
function CardPerson({ d, onAssign }) {
  const assigned = d.assignees?.length ? d.assignees : null;
  const people = assigned ?? (d.owner_name ? [{ id: d.owner_id, name: d.owner_name, avatar: d.owner_avatar }] : []);
  const lead = people[0];
  const role = assigned ? (assigned.length > 1 ? `Assigned · +${assigned.length - 1}` : 'Assigned to') : lead ? 'Owner' : 'Nobody yet';
  const body = (
    <>
      <span className="cp-photos">
        {lead ? <Avatar name={lead.name} src={lead.avatar} size={38} /> : <span className="avatar ghosted cp-empty">?</span>}
        {people.slice(1, 3).map((p) => (
          <Avatar key={p.id} name={p.name} src={p.avatar} size={22} />
        ))}
      </span>
      <span className="cp-text">
        <span className="cp-name">{lead ? lead.name : 'Unassigned'}</span>
        <span className="cp-role">{role}</span>
      </span>
    </>
  );
  const title = people.length ? people.map((p) => p.name).join(', ') : 'Nobody is on this yet';
  return onAssign && d.state !== 'fallen' ? (
    <button className="card-person" onClick={() => onAssign(d)} title={`${title} · click to assign`}>
      {body}
    </button>
  ) : (
    <span className="card-person" title={title}>
      {body}
    </span>
  );
}

import { useState } from 'react';
import Avatar from './Avatar.jsx';
import AssigneeStack from './AssigneeStack.jsx';
import { Plus, Close, Check, Flag, Calendar, DotsV, Link, Bolt, Comment, Repeat, Clock, Timer, Target } from './Icons.jsx';

const PRIORITY = (impact) => (impact >= 5 ? { key: 'high', label: 'High' } : impact >= 3 ? { key: 'med', label: 'Medium' } : { key: 'low', label: 'Low' });
const fmtDate = (d) => d.toLocaleDateString('en-US', { month: 'short', day: '2-digit', year: 'numeric' });

const REPEAT = { daily: 'Daily', weekdays: 'Weekdays', weekly: 'Weekly' };

export default function DominoCard({ d, hasKids, blockers, flash, onAct, onAddChild, links = 0, unlocks = 0, isNext = false, onAssign, critical = false, tools }) {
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
      <div className="card-top">
        <div className="tags">
          <span className={`prio p-${prio.key}`}>{prio.label}</span>
          {critical && <span className="crit-chip" title="On the critical path: any delay here delays the plan">Critical</span>}
          {d.team_name && <span className="team-chip">{d.team_name}</span>}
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
                {canWork && <button onClick={() => run('/executions', {})}>Log execution (+1)</button>}
                {['standing', 'tipping', 'stalled'].includes(d.state) && <button onClick={() => run('/block')}>Block</button>}
                {d.state === 'blocked' && <button onClick={() => run('/unblock')}>Unblock</button>}
                {d.state === 'fallen' && !hasKids && <button onClick={() => run('/reopen')}>Reopen</button>}
                {d.state === 'fallen' && d.impact >= 4 && <button onClick={() => run('/verify')}>Verify</button>}
                {d.state !== 'fallen' && <button onClick={() => { setMenu(false); onAddChild(d.id); }}>Add child</button>}
                {onAssign && d.state !== 'fallen' && <button onClick={() => { setMenu(false); onAssign(d); }}>Assign…</button>}
                <button className="danger" onClick={archive}>Archive</button>
              </div>
            </>
          )}
        </div>
      </div>

      <h4 className="card-title">{d.title}</h4>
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
          {onAssign ? (
            <AssigneeStack d={d} onAssign={onAssign} size={24} />
          ) : d.owner_name ? (
            <Avatar name={d.owner_name} size={24} />
          ) : (
            <span className="avatar ghosted" title="Unassigned">?</span>
          )}
          {isNext && <span className="next-badge" title="Highest leverage right now"><Bolt size={11} /> next</span>}
        </div>
        <div className="metrics">
          {canWork && (
            <button className="quick" title="Log execution" onClick={() => run('/executions', {})}>
              <Check size={13} /> +1
            </button>
          )}
          {!hasKids && d.state === 'standing' && (
            <button className="quick ghost" title="Start" onClick={() => run('/start')}>Start</button>
          )}
          {d.state === 'blocked' && <button className="quick ghost" onClick={() => run('/unblock')}>Unblock</button>}
          {d.state === 'fallen' && d.impact >= 4 && (
            <button className="quick ghost" title="Verify" onClick={() => run('/verify')}><Flag size={12} /></button>
          )}
          {unlocks > 0 && <span className="metric" title={`unlocks ${unlocks}`}><Bolt size={13} /> {unlocks}</span>}
          <span className="metric" title={`${links} chain${links === 1 ? '' : 's'}`}><Link size={13} /> {links}</span>
          <span className="metric" title="comments"><Comment size={13} /> 0</span>
        </div>
      </div>
    </article>
  );
}

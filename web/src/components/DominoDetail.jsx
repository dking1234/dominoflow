import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, fetchBlob, uploadFile } from '../api.js';
import Avatar from './Avatar.jsx';
import { Check, Close, Comment, Flag, Lock, Paperclip, Send, Trash, Pencil, Download, Folder, DotsV } from './Icons.jsx';
import ExecSteps, { stepLabel } from './ExecSteps.jsx';
import PriorityPicker from './PriorityPicker.jsx';
import { TaskFields } from './FieldsPage.jsx';
import PlanDoc from './PlanDoc.jsx';

const LEVEL = { objective: 'Objective', project: 'Project', task: 'Task', action: 'Action' };
const STATE = {
  locked: 'Waiting',
  standing: 'Standing',
  tipping: 'In progress',
  stalled: 'Stalled',
  blocked: 'Blocked',
  fallen: 'Fallen',
};
const EVENT_TEXT = {
  'domino.created': 'created this',
  'domino.started': 'started work',
  'domino.execution': (p) => `logged work${p?.execRequired > 1 ? ` (${p.execDone}/${p.execRequired})` : ''}`,
  'domino.fell': 'knocked it down',
  'domino.unlocked': 'unlocked — nothing blocks it now',
  'domino.locked': 'locked — waiting on another domino',
  'domino.blocked': 'marked it blocked',
  'domino.unblocked': 'unblocked it',
  'domino.reopened': 'reopened it',
  'domino.verified': 'verified the points',
  'domino.updated': 'edited details',
  'domino.assigned': 'changed who works on it',
  'edge.created': 'chained another domino into it',
  'edge.removed': 'removed a chain',
  'plan.replanned': 'replanned',
  'plan.moved_in': 'moved the plan into this workspace',
  'habit.renewed': 'stood up for a new day',
  'approval.requested': 'finished it and asked for sign-off',
  'approval.approved': 'signed it off',
  'approval.rejected': 'sent it back',
  'attachment.added': (p) => `attached ${p?.filename ?? 'a file'}`,
  'attachment.removed': (p) => `removed ${p?.filename ?? 'a file'}`,
  'risk.stalled': 'flagged: stalled',
  'risk.drifting': 'flagged: over its estimate',
  'risk.overdue': 'flagged: overdue',
  'risk.at_risk': 'flagged: may miss its deadline',
  'risk.resolved': 'cleared a risk',
};
const SYSTEM_EVENTS = new Set(['domino.unlocked', 'domino.locked', 'habit.renewed', 'risk.stalled', 'risk.drifting', 'risk.overdue', 'risk.at_risk', 'risk.resolved']);

const timeAgo = (ts) => {
  const s = Math.max(0, (Date.now() - new Date(ts).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d ago`;
  return new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};
const size = (b) => (b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1048576).toFixed(1)} MB`);
const isImage = (m) => /^image\/(png|jpe?g|gif|webp)$/.test(m);

// The domino's own page, as a drawer: details, sign-off, files, and a timeline of comments and history.
const TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'executions', label: 'Executions', leaf: true },
  { key: 'contents', label: 'Contents', parent: true },
  { key: 'doc', label: 'Doc' },
  { key: 'discussion', label: 'Discussion' },
  { key: 'activity', label: 'Activity' },
];
const VERIFY = { none: 'No check', self: 'Self-checked', peer: 'A peer confirms', lead: 'A lead confirms', evidence: 'Needs evidence' };
const REPEATS = { daily: 'Every day', weekdays: 'Weekdays', weekly: 'Every week' };
const fmtDay = (t) => (t ? new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—');
const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * The file viewer: opens a domino like a document. Overview (description and facts), Executions,
 * Contents (what's inside a project or objective; open any of them in place), Discussion and Activity.
 */
export default function DominoDetail({ id, origin, me, users, personal, byId, kids, hasKids, tools, onAssign, onAddChild, onClose, onAct, onChanged, onNavigate, notify, liveTick }) {
  const [stack, setStack] = useState([id]);
  const cur = stack[stack.length - 1];
  const [tab, setTab] = useState('overview');
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [menu, setMenu] = useState(false);
  const [editTitle, setEditTitle] = useState(null);
  const [editDesc, setEditDesc] = useState(null);
  const panel = useRef(null);
  const fileInput = useRef(null);

  useEffect(() => setStack([id]), [id]);
  useEffect(() => {
    setTab('overview');
    setEditTitle(null);
    setEditDesc(null);
    setMenu(false);
    setData(null);
    onNavigate?.(cur);
  }, [cur]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = useCallback(
    () =>
      api(`/dominoes/${cur}/detail`)
        .then((x) => {
          setData(x);
          setError(null);
        })
        .catch((err) => setError(err.message)),
    [cur],
  );
  useEffect(() => {
    load();
  }, [load, liveTick]);

  const back = useCallback(() => (stack.length > 1 ? setStack((s) => s.slice(0, -1)) : onClose()), [stack.length, onClose]);
  const go = (to) => to !== cur && setStack((s) => [...s, to]);

  // Esc goes back one level (or closes at the first file); Tab stays inside the viewer.
  useEffect(() => {
    const key = (e) => {
      if (e.defaultPrevented) return;
      if (e.key === 'Escape') {
        if (e.target.closest?.('input, textarea')) return e.target.blur();
        if (document.querySelector('.modal-overlay')) return; // a dialog opened from here handles its own Esc
        e.preventDefault();
        back();
      } else if (e.key === 'Tab' && panel.current && !document.querySelector('.modal-overlay')) {
        const els = [...panel.current.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null);
        if (!els.length) return;
        const first = els[0];
        const last = els[els.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        } else if (!panel.current.contains(document.activeElement)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [back]);

  // Open out of the card it came from (FLIP), unless the person prefers less motion.
  useEffect(() => {
    const el = panel.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    if (!origin || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const r = el.getBoundingClientRect();
    const sx = origin.width / r.width;
    const sy = origin.height / r.height;
    const dx = origin.left - r.left;
    const dy = origin.top - r.top;
    el.animate(
      [
        { transformOrigin: 'top left', transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: 0.4, borderRadius: '14px' },
        { transformOrigin: 'top left', transform: 'none', opacity: 1, borderRadius: '20px' },
      ],
      { duration: 340, easing: 'cubic-bezier(.2,.8,.2,1)' },
    );
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const base = byId.get(cur);
  const d = data || base ? { ...(data?.domino ?? {}), ...(base ?? {}) } : null;
  const isParent = hasKids.has(cur) || (d?.child_count ?? 0) > 0;
  const children = kids.get(cur) ?? [];
  const path = useMemo(() => {
    const out = [];
    let p = base?.parent_id ? byId.get(base.parent_id) : null;
    while (p) {
      out.unshift(p);
      p = p.parent_id ? byId.get(p.parent_id) : null;
    }
    return out;
  }, [base, byId]);
  const tabs = TABS.filter((t) => (!t.leaf || !isParent) && (!t.parent || isParent));
  const comments = data?.timeline.filter((t) => t.type === 'comment') ?? [];
  const events = data?.timeline.filter((t) => t.type !== 'comment') ?? [];
  const canWork = d && !isParent && ['standing', 'tipping', 'stalled'].includes(d.state);
  const pct = d ? Math.round((d.progress ?? 0) * 100) : 0;

  const refreshAll = () => {
    load();
    onChanged();
  };
  const run = async (path, body, method) => {
    setMenu(false);
    try {
      await onAct(path, body, method);
      load();
    } catch {
      /* toast shown */
    }
  };
  const saveField = async (field, value) => {
    try {
      await onAct(`/dominoes/${cur}`, { [field]: value }, 'PATCH');
      load();
      return true;
    } catch {
      return false;
    }
  };

  const decide = async (approve) => {
    setBusy(true);
    try {
      if (approve) {
        await onAct(`/dominoes/${cur}/approve`, {});
      } else {
        await api(`/dominoes/${cur}/reject`, { method: 'POST', body: { reason } });
        notify('Sent back with your note', 'success');
        setRejecting(false);
        setReason('');
        onChanged();
      }
      load();
    } catch (err) {
      if (!approve) notify(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const toggleApproval = () => run(`/dominoes/${cur}/requires-approval`, { required: !d.requires_approval }, 'PUT');
  const uploadLoose = async (files) => {
    for (const f of files) {
      try {
        await uploadFile(`/dominoes/${cur}/attachments`, f);
      } catch (err) {
        notify(`${f.name}: ${err.message}`, 'error');
      }
    }
    refreshAll();
  };

  const people = d ? (d.assignees?.length ? d.assignees.map((a) => ({ ...a, role: 'Assigned' })) : d.owner_name ? [{ id: d.owner_id, name: d.owner_name, avatar: d.owner_avatar, role: 'Owner' }] : []) : [];

  return (
    <div className="fv-overlay" onMouseDown={onClose}>
      <section
        ref={panel}
        tabIndex={-1}
        className={`fv ${dragging ? 'dragging' : ''} ${isParent ? 'is-folder' : 'is-sheet'}`}
        onMouseDown={(e) => e.stopPropagation()}
        onDragOver={(e) => {
          if (data?.can.upload && e.dataTransfer.types.includes('Files')) {
            e.preventDefault();
            setDragging(true);
          }
        }}
        onDragLeave={(e) => e.currentTarget === e.target && setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (data?.can.upload && e.dataTransfer.files.length) {
            uploadLoose([...e.dataTransfer.files]);
            setTab('discussion');
          }
        }}
        role="dialog"
        aria-modal="true"
        aria-label={d ? d.title : 'Domino'}
      >
        <span className="fv-fold" aria-hidden="true" />
        <header className="fv-head">
          <div className="fv-bar">
            <button className="icon-btn ghost" onClick={back} title={stack.length > 1 ? 'Back (Esc)' : 'Close (Esc)'}>
              <span className="fv-back">←</span>
            </button>
            <nav className="fv-crumbs" aria-label="Path">
              {path.map((p) => (
                <span key={p.id} className="fv-crumb">
                  <button onClick={() => go(p.id)} title={`Open ${p.title}`}>
                    <Folder size={12} /> {p.title}
                  </button>
                  <span className="sep">›</span>
                </span>
              ))}
              <span className="fv-crumb here">{d?.title ?? 'Loading…'}</span>
            </nav>
            <span className="spacer" />
            {d && (
              <div className="card-menu-host">
                <button className="icon-btn ghost" title="Actions" onClick={() => setMenu((m) => !m)}>
                  <DotsV size={16} />
                </button>
                {menu && (
                  <>
                    <div className="menu-backdrop" onClick={() => setMenu(false)} />
                    <div className="menu">
                      {!isParent && d.state === 'standing' && <button onClick={() => run(`/dominoes/${cur}/start`)}>Start</button>}
                      {canWork && !d.approval_requested_at && <button onClick={() => run(`/dominoes/${cur}/executions`, {})}>Log execution (+1)</button>}
                      {['standing', 'tipping', 'stalled'].includes(d.state) && <button onClick={() => run(`/dominoes/${cur}/block`)}>Block</button>}
                      {d.state === 'blocked' && <button onClick={() => run(`/dominoes/${cur}/unblock`)}>Unblock</button>}
                      {d.state === 'fallen' && !isParent && <button onClick={() => run(`/dominoes/${cur}/reopen`)}>Reopen</button>}
                      {d.state === 'fallen' && d.pending_review && <button onClick={() => run(`/dominoes/${cur}/verify`)}>Verify</button>}
                      {canWork && tools?.focus && <button onClick={() => (setMenu(false), tools.focus(d))}>Focus</button>}
                      {d.state !== 'fallen' && tools?.pick && <button onClick={() => (setMenu(false), tools.pick(d))}>Add to Today</button>}
                      {tools?.schedule && <button onClick={() => (setMenu(false), tools.schedule(d, isParent))}>Repeat &amp; remind…</button>}
                      {d.state !== 'fallen' && onAddChild && <button onClick={() => (setMenu(false), onAddChild(cur))}>Add inside…</button>}
                      {onAssign && d.state !== 'fallen' && <button onClick={() => (setMenu(false), onAssign(d))}>Assign…</button>}
                      {d.state !== 'fallen' && tools?.notes && canWork && <button onClick={() => (setMenu(false), tools.notes(cur))}>Meeting notes → tasks…</button>}
                      {isParent && (
                        <button
                          onClick={async () => {
                            setMenu(false);
                            const name = window.prompt('Save this plan as a template. Name:', d.title);
                            if (!name) return;
                            try {
                              const r = await api('/templates', { method: 'POST', body: { fromId: cur, name } });
                              notify(`Template "${r.template.name}" saved (${r.template.taskCount} tasks). Use it from New domino → From a template.`, 'success');
                            } catch (err) {
                              notify(err.message, 'error');
                            }
                          }}
                        >
                          Save as template…
                        </button>
                      )}
                      <button
                        className="danger"
                        onClick={async () => {
                          await run(`/dominoes/${cur}`, undefined, 'DELETE');
                          back();
                        }}
                      >
                        Archive
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
            <button className="icon-btn ghost" onClick={onClose} title="Close">
              <Close size={16} />
            </button>
          </div>

          {d && (
            <>
              <div className="fv-title-row">
                <span className="ftype big">.{d.level}</span>
                {editTitle !== null ? (
                  <form
                    className="fv-title-edit"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (editTitle.trim() && editTitle.trim() !== d.title && !(await saveField('title', editTitle.trim()))) return;
                      setEditTitle(null);
                    }}
                  >
                    <input autoFocus value={editTitle} maxLength={200} onChange={(e) => setEditTitle(e.target.value)} onBlur={(e) => e.currentTarget.form.requestSubmit()} />
                  </form>
                ) : (
                  <h2 className="fv-title" title="Click to rename" onClick={() => setEditTitle(d.title)}>
                    {d.title}
                  </h2>
                )}
              </div>
              <div className="fv-meta">
                <span className={`state-pill s-${d.state}`}>{d.approval_requested_at ? 'Awaiting sign-off' : STATE[d.state]}</span>
                {people.map((p) => (
                  <span key={p.id} className="fv-person" title={p.role}>
                    <Avatar name={p.name} src={p.avatar} size={22} /> {p.name}
                  </span>
                ))}
                {d.due_at && (
                  <span className={`datechip ${d.state !== 'fallen' && Date.parse(d.due_at) < Date.now() ? 'overdue' : ''}`}>
                    due {fmtDay(d.due_at)}
                  </span>
                )}
                <span className="fv-pct">
                  <span className="fv-bar-track">
                    <span style={{ width: `${pct}%` }} />
                  </span>
                  {pct}%
                </span>
              </div>
              {d.state !== 'fallen' && <Odds id={cur} version={d.version} />}
            </>
          )}
          <div className="fv-tabs" role="tablist">
            {tabs.map((t) => (
              <button key={t.key} role="tab" aria-selected={tab === t.key} className={tab === t.key ? 'on' : ''} onClick={() => setTab(t.key)}>
                {t.label}
                {t.key === 'contents' && <span className="count">{children.length}</span>}
                {t.key === 'executions' && d && <span className="count">{`${d.exec_done}/${d.exec_required}`}</span>}
                {t.key === 'discussion' && comments.length + (data?.allFiles.length ?? 0) > 0 && <span className="count">{comments.length + data.allFiles.length}</span>}
              </button>
            ))}
          </div>
        </header>

        {error && <p className="error pad">{error}</p>}
        <div className="fv-body">
          {d && tab === 'doc' && <PlanDoc id={cur} notify={notify} />}
          {d && tab === 'overview' && (
            <div className="fv-overview">
              <section className="fv-desc">
                <div className="sec-head">
                  <h3>Description</h3>
                  {editDesc === null && (
                    <button className="chip-btn" onClick={() => setEditDesc(d.description ?? '')}>
                      <Pencil size={12} /> Edit
                    </button>
                  )}
                </div>
                {editDesc !== null ? (
                  <form
                    className="stack"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (await saveField('description', editDesc.trim() || null)) setEditDesc(null);
                    }}
                  >
                    <textarea autoFocus rows={6} value={editDesc} maxLength={5000} onChange={(e) => setEditDesc(e.target.value)} placeholder="What is this, and what does done look like?" />
                    <div className="row" style={{ justifyContent: 'flex-end' }}>
                      <button type="button" className="chip-btn" onClick={() => setEditDesc(null)}>
                        Cancel
                      </button>
                      <button className="primary-btn">Save</button>
                    </div>
                  </form>
                ) : d.description ? (
                  <p className="fv-desc-text">{d.description}</p>
                ) : (
                  <p className="muted">No description yet.</p>
                )}
              </section>

              {!isParent && d.exec_required > 1 && (
                <button className="fv-summary" onClick={() => setTab('executions')}>
                  <b>
                    {d.exec_done}/{d.exec_required}
                  </b>{' '}
                  executions
                  {d.exec_done < d.exec_required && <span className="muted"> · next: {stepLabel(d, d.exec_done)}</span>}
                </button>
              )}
              {isParent && (
                <button className="fv-summary" onClick={() => setTab('contents')}>
                  <Folder size={14} /> <b>{children.length}</b> inside · {children.filter((c) => c.state === 'fallen').length} done
                </button>
              )}

              {d.state !== 'fallen' && (
                <section className="stack" style={{ gap: 6 }}>
                  <span className="small muted">Priority</span>
                  <PriorityPicker value={d.priority ?? 'normal'} onChange={(p) => p !== d.priority && saveField('priority', p)} />
                </section>
              )}

              <TaskFields d={d} users={users} onChanged={refreshAll} notify={notify} />

              <dl className="fv-facts">
                <Fact k="Type" v={LEVEL[d.level]} />
                <Fact k="Priority" v={({ urgent: 'Urgent', high: 'High', normal: 'Normal', low: 'Low' })[d.priority] ?? 'Normal'} />
                <Fact k="Impact" v={`${d.impact} / 6`} />
                <Fact k="Effort" v={d.effort_est_min ? `${d.effort_est_min} min each` : '—'} />
                <Fact k="Due" v={fmtDay(d.due_at)} />
                <Fact k="Team" v={d.team_name ?? '—'} />
                <Fact k="Skills" v={d.skills?.length ? d.skills.join(', ') : '—'} />
                <Fact k="Check" v={VERIFY[d.verification] ?? d.verification} />
                <Fact k="Repeats" v={d.recurrence ? REPEATS[d.recurrence] : 'No'} />
                <Fact k="Created" v={fmtDay(d.created_at)} />
                <Fact k="Started" v={fmtDay(d.started_at)} />
                {d.fell_at && <Fact k="Fell" v={fmtDay(d.fell_at)} />}
              </dl>

              {data && d.approval_requested_at ? (
                <section className="signoff waiting">
                  <div className="signoff-text">
                    <Flag size={15} />
                    <span>
                      <b>{d.approval_requested_by_name ?? 'Someone'}</b> finished this {timeAgo(d.approval_requested_at)}. It falls once it's signed off.
                    </span>
                  </div>
                  {data.can.approve ? (
                    rejecting ? (
                      <form
                        className="stack"
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (reason.trim()) decide(false);
                        }}
                      >
                        <textarea autoFocus rows={2} placeholder="What needs to change?" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={2000} />
                        <div className="row" style={{ justifyContent: 'flex-end' }}>
                          <button type="button" className="chip-btn" onClick={() => setRejecting(false)}>
                            Cancel
                          </button>
                          <button className="chip-btn danger-btn" disabled={busy || !reason.trim()}>
                            Send back
                          </button>
                        </div>
                      </form>
                    ) : (
                      <div className="row">
                        <button className="primary-btn" onClick={() => decide(true)} disabled={busy}>
                          <Check size={14} /> Sign off
                        </button>
                        <button className="chip-btn" onClick={() => setRejecting(true)} disabled={busy}>
                          Send back…
                        </button>
                      </div>
                    )
                  ) : (
                    <p className="muted small">{data.can.approveReason ?? 'Waiting for a lead.'}</p>
                  )}
                </section>
              ) : (
                !personal &&
                d.state !== 'fallen' &&
                !isParent && (
                  <button className={`signoff-toggle ${d.requires_approval ? 'on' : ''}`} onClick={toggleApproval} title="When on, finishing this waits for a lead to sign it off before it falls">
                    <Lock size={13} /> {d.requires_approval ? 'Needs sign-off before it falls' : 'Require sign-off'}
                    <span className={`switch ${d.requires_approval ? 'on' : ''}`}>
                      <span className="knob" />
                    </span>
                  </button>
                )
              )}
            </div>
          )}

          {d && tab === 'executions' && <ExecSteps key={cur} d={d} full canWork={canWork && !d.approval_requested_at} onAct={async (...a) => { const r = await onAct(...a); load(); return r; }} />}

          {d && tab === 'contents' && (
            <div className="fv-contents">
              {children.length === 0 && <p className="muted">Nothing inside yet.</p>}
              {children.map((c) => (
                <MiniFile key={c.id} d={c} folder={hasKids.has(c.id)} onOpen={() => go(c.id)} />
              ))}
              {onAddChild && d.state !== 'fallen' && (
                <button className="mini-file add" onClick={() => onAddChild(cur)}>
                  + Add inside
                </button>
              )}
            </div>
          )}

          {data && tab === 'discussion' && (
            <div className="fv-discussion">
              <section className="detail-files">
                <div className="sec-head">
                  <h3>
                    <Paperclip size={14} /> Files {data.allFiles.length > 0 && <span className="count">{data.allFiles.length}</span>}
                  </h3>
                  {data.can.upload && (
                    <>
                      <button className="chip-btn" onClick={() => fileInput.current?.click()}>
                        Upload
                      </button>
                      <input
                        ref={fileInput}
                        type="file"
                        multiple
                        hidden
                        onChange={(e) => {
                          uploadLoose([...e.target.files]);
                          e.target.value = '';
                        }}
                      />
                    </>
                  )}
                </div>
                {data.allFiles.length === 0 ? (
                  <p className="muted small">{data.can.upload ? 'Drop files anywhere on this window, or use Upload.' : 'No files.'}</p>
                ) : (
                  <div className="file-grid">
                    {data.allFiles.map((f) => (
                      <FileChip key={f.id} f={f} canDelete={f.uploader_id === me.id || ['admin', 'lead'].includes(me.role)} onDeleted={refreshAll} notify={notify} />
                    ))}
                  </div>
                )}
              </section>
              <section className="timeline">
                <h3>
                  <Comment size={14} /> Comments
                </h3>
                {comments.length === 0 && <p className="muted small">No comments yet. Mention someone with @.</p>}
                {comments.map((t) => (
                  <CommentItem key={`c${t.id}`} c={t} me={me} onChanged={refreshAll} notify={notify} users={users} />
                ))}
              </section>
            </div>
          )}

          {data && tab === 'activity' && (
            <section className="timeline">
              {events.length === 0 && <p className="muted small">Nothing yet.</p>}
              {events.map((t) => (
                <div key={`e${t.id}`} className="tl-event">
                  <span className="tl-dot" />
                  <span>
                    {!SYSTEM_EVENTS.has(t.event) && <b>{t.actor_name ?? 'System'} </b>}
                    {typeof EVENT_TEXT[t.event] === 'function' ? EVENT_TEXT[t.event](t.payload) : EVENT_TEXT[t.event] ?? t.event}
                  </span>
                  <span className="muted small">{timeAgo(t.at)}</span>
                </div>
              ))}
            </section>
          )}
        </div>

        {data && tab === 'discussion' && data.can.comment && <Composer dominoId={cur} users={users} me={me} onPosted={refreshAll} notify={notify} />}
        {data && tab === 'discussion' && !data.can.comment && <p className="muted small pad">You have read-only access here.</p>}
        {dragging && <div className="drop-hint">Drop to attach</div>}
      </section>
    </div>
  );
}

function Fact({ k, v }) {
  return (
    <div className="fact">
      <dt>{k}</dt>
      <dd>{v}</dd>
    </div>
  );
}

/** A small file card inside a folder's Contents. */
function MiniFile({ d, folder, onOpen }) {
  const pct = Math.round((d.progress ?? 0) * 100);
  const who = d.assignees?.[0] ?? (d.owner_name ? { name: d.owner_name, avatar: d.owner_avatar } : null);
  return (
    <button className={`mini-file ${folder ? 'is-folder' : 'is-sheet'} s-${d.state}`} onClick={onOpen} title={`Open ${d.title}`}>
      {!folder && <span className="file-fold" aria-hidden="true" />}
      <span className="mf-top">
        <span className="ftype">{folder ? <Folder size={11} /> : null}.{d.level}</span>
        <span className={`state-dot s-${d.state}`} title={STATE[d.state]} />
      </span>
      <span className="mf-title">{d.title}</span>
      <span className="mf-foot">
        {who && <Avatar name={who.name} src={who.avatar} size={18} />}
        <span className="muted small">{folder ? `${d.child_count ?? 0} inside` : `${d.exec_done}/${d.exec_required}`}</span>
        <span className="muted small mf-pct">{pct}%</span>
      </span>
      <span className="file-progress">
        <span style={{ width: `${pct}%` }} />
      </span>
    </button>
  );
}

// ---------------------------------------------------------------- comments

/** Render a comment body with @mentions highlighted (only names that were really mentioned). */
function Body({ text, mentions }) {
  if (!mentions?.length) return <>{text}</>;
  const names = mentions.map((m) => m.name).sort((a, b) => b.length - a.length);
  const esc = names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const parts = text.split(new RegExp(`(@(?:${esc.join('|')}))`, 'g'));
  return parts.map((p, i) =>
    p.startsWith('@') && names.includes(p.slice(1)) ? (
      <span key={i} className="mention">
        {p}
      </span>
    ) : (
      <span key={i}>{p}</span>
    ),
  );
}

function CommentItem({ c, me, onChanged, notify, users }) {
  const [editing, setEditing] = useState(false);
  const mine = c.author_id === me.id;
  const canDelete = c.kind === 'comment' && (mine || me.role === 'admin');
  const remove = async () => {
    if (!window.confirm('Delete this comment?')) return;
    try {
      await api(`/comments/${c.id}`, { method: 'DELETE' });
      onChanged();
    } catch (err) {
      notify(err.message, 'error');
    }
  };
  return (
    <div className={`tl-comment ${c.kind === 'rejection' ? 'rejection' : ''}`}>
      <Avatar name={c.author_name ?? '?'} src={c.author_avatar} size={28} />
      <div className="tl-bubble">
        <div className="tl-head">
          <b>{c.author_name ?? 'Former member'}</b>
          {c.kind === 'rejection' && <span className="tag-reject">sent back</span>}
          <span className="muted small">
            {timeAgo(c.created_at)}
            {c.edited_at ? ' · edited' : ''}
          </span>
          {(mine && c.kind === 'comment') || canDelete ? (
            <span className="tl-actions">
              {mine && c.kind === 'comment' && (
                <button className="icon-btn ghost sm" title="Edit" onClick={() => setEditing(true)}>
                  <Pencil size={13} />
                </button>
              )}
              {canDelete && (
                <button className="icon-btn ghost sm" title="Delete" onClick={remove}>
                  <Trash size={13} />
                </button>
              )}
            </span>
          ) : null}
        </div>
        {editing ? (
          <Composer
            commentId={c.id}
            initial={c.body}
            initialMentions={c.mentions}
            users={users}
            me={me}
            notify={notify}
            onPosted={() => {
              setEditing(false);
              onChanged();
            }}
            onCancel={() => setEditing(false)}
          />
        ) : (
          c.body && (
            <p className="tl-text">
              <Body text={c.body} mentions={c.mentions} />
            </p>
          )
        )}
        {c.attachments?.length > 0 && (
          <div className="file-grid">
            {c.attachments.map((f) => (
              <FileChip key={f.id} f={f} notify={notify} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Write a comment: @ opens a people picker; files can be attached (uploaded first, linked on send).
 * With `commentId` it edits an existing comment instead.
 */
function Composer({ dominoId, commentId, initial = '', initialMentions = [], users, me, onPosted, onCancel, notify }) {
  const [text, setText] = useState(initial);
  const [picked, setPicked] = useState(() => new Map(initialMentions.map((m) => [m.id, m.name])));
  const [query, setQuery] = useState(null); // { start, q } while typing @name
  const [hi, setHi] = useState(0);
  const [files, setFiles] = useState([]); // uploaded, not yet sent
  const [busy, setBusy] = useState(false);
  const box = useRef(null);
  const fileInput = useRef(null);

  const people = useMemo(() => users.filter((u) => u.id !== me.id), [users, me.id]);
  const matches = useMemo(() => {
    if (!query) return [];
    const q = query.q.toLowerCase();
    return people.filter((u) => u.name.toLowerCase().includes(q)).slice(0, 6);
  }, [query, people]);

  const onChange = (e) => {
    const v = e.target.value;
    setText(v);
    const caret = e.target.selectionStart;
    const m = /(^|\s)@([\w.-]{0,30})$/.exec(v.slice(0, caret));
    setQuery(m && people.length ? { start: caret - m[2].length - 1, q: m[2] } : null);
    setHi(0);
  };

  const choose = (u) => {
    const el = box.current;
    const caret = el.selectionStart;
    const next = `${text.slice(0, query.start)}@${u.name} ${text.slice(caret)}`;
    setText(next);
    setPicked((p) => new Map(p).set(u.id, u.name));
    setQuery(null);
    requestAnimationFrame(() => {
      const pos = query.start + u.name.length + 2;
      el.focus();
      el.setSelectionRange(pos, pos);
    });
  };

  const attach = async (list) => {
    for (const f of list) {
      try {
        const r = await uploadFile(`/dominoes/${dominoId}/attachments`, f);
        setFiles((x) => [...x, r.attachment]);
      } catch (err) {
        notify(`${f.name}: ${err.message}`, 'error');
      }
    }
  };

  const send = async () => {
    if (busy || (!text.trim() && !files.length)) return;
    // Only keep people whose @name is still in the text.
    const mentions = [...picked].filter(([, name]) => text.includes(`@${name}`)).map(([id]) => id);
    setBusy(true);
    try {
      if (commentId) {
        await api(`/comments/${commentId}`, { method: 'PATCH', body: { body: text, mentions } });
      } else {
        await api(`/dominoes/${dominoId}/comments`, {
          method: 'POST',
          body: { body: text, mentions, attachmentIds: files.map((f) => f.id) },
        });
        setText('');
        setFiles([]);
        setPicked(new Map());
      }
      onPosted();
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (e) => {
    if (query && matches.length) {
      if (e.key === 'ArrowDown') return e.preventDefault(), setHi((h) => (h + 1) % matches.length);
      if (e.key === 'ArrowUp') return e.preventDefault(), setHi((h) => (h - 1 + matches.length) % matches.length);
      if (e.key === 'Enter' || e.key === 'Tab') return e.preventDefault(), choose(matches[hi]);
      if (e.key === 'Escape') return e.preventDefault(), setQuery(null);
    }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      send();
    }
    if (e.key === 'Escape' && onCancel) {
      e.preventDefault();
      onCancel();
    }
  };

  return (
    <div className={`composer ${commentId ? 'editing' : ''}`}>
      {query && matches.length > 0 && (
        <div className="mention-pop" role="listbox">
          {matches.map((u, i) => (
            <button
              key={u.id}
              role="option"
              aria-selected={i === hi}
              className={i === hi ? 'on' : ''}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(u);
              }}
            >
              <Avatar name={u.name} src={u.avatar} size={20} /> {u.name}
            </button>
          ))}
        </div>
      )}
      {files.length > 0 && (
        <div className="file-grid">
          {files.map((f) => (
            <span key={f.id} className="file-chip pending">
              <Paperclip size={12} /> {f.filename}
            </span>
          ))}
        </div>
      )}
      <textarea
        ref={box}
        rows={commentId ? 2 : 2}
        placeholder={people.length ? 'Write a comment… type @ to mention someone' : 'Write a note…'}
        value={text}
        onChange={onChange}
        onKeyDown={onKeyDown}
        onPaste={(e) => {
          if (!commentId && e.clipboardData.files.length) {
            e.preventDefault();
            attach([...e.clipboardData.files]);
          }
        }}
        maxLength={5000}
      />
      <div className="composer-bar">
        {!commentId && (
          <>
            <button className="icon-btn ghost sm" title="Attach files" onClick={() => fileInput.current?.click()}>
              <Paperclip size={15} />
            </button>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                attach([...e.target.files]);
                e.target.value = '';
              }}
            />
          </>
        )}
        <span className="muted small grow">Ctrl+Enter to send</span>
        {onCancel && (
          <button className="chip-btn" onClick={onCancel}>
            Cancel
          </button>
        )}
        <button className="primary-btn" onClick={send} disabled={busy || (!text.trim() && !files.length)}>
          <Send size={14} /> {commentId ? 'Save' : 'Send'}
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- files

function FileChip({ f, canDelete = false, onDeleted, notify }) {
  const [thumb, setThumb] = useState(null);
  useEffect(() => {
    if (!isImage(f.mime)) return undefined;
    let url;
    fetchBlob(`/attachments/${f.id}`)
      .then((b) => {
        url = URL.createObjectURL(b);
        setThumb(url);
      })
      .catch(() => {});
    return () => url && URL.revokeObjectURL(url);
  }, [f.id, f.mime]);

  const open = async () => {
    try {
      const blob = await fetchBlob(`/attachments/${f.id}${isImage(f.mime) || f.mime === 'application/pdf' ? '' : '?download'}`);
      const url = URL.createObjectURL(blob);
      if (isImage(f.mime) || f.mime === 'application/pdf') {
        window.open(url, '_blank', 'noopener');
      } else {
        const a = document.createElement('a');
        a.href = url;
        a.download = f.filename;
        a.click();
      }
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      notify(err.message, 'error');
    }
  };
  const remove = async () => {
    if (!window.confirm(`Remove ${f.filename}?`)) return;
    try {
      await api(`/attachments/${f.id}`, { method: 'DELETE' });
      onDeleted?.();
    } catch (err) {
      notify(err.message, 'error');
    }
  };

  return (
    <span className="file-chip">
      <button className="file-open" onClick={open} title={`${f.filename} · ${size(f.size_bytes)}`}>
        {thumb ? <img src={thumb} alt="" /> : <Download size={13} />}
        <span className="clip">{f.filename}</span>
        <span className="muted small">{size(f.size_bytes)}</span>
      </button>
      {canDelete && (
        <button className="icon-btn ghost sm" onClick={remove} title="Remove file">
          <Close size={12} />
        </button>
      )}
    </span>
  );
}

const oddsDay = (iso) => new Date(iso).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });

/** Monte Carlo odds for this domino: when it's 50 / 80 / 95% likely to be done, and the chance of the deadline. */
function Odds({ id, version }) {
  const [f, setF] = useState(null);
  useEffect(() => {
    let live = true;
    setF(null);
    api(`/forecasts/${id}`)
      .then((r) => live && setF(r))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [id, version]);
  if (!f || f.done || !f.p50) return null;
  const pct = f.onTime == null ? null : Math.round(f.onTime * 100);
  const tone = pct == null ? '' : pct >= 80 ? 'good' : pct >= 50 ? 'warn' : 'bad';
  return (
    <div className="fv-odds" title={`From ${f.assumptions?.runs ?? 1000} simulated runs of everyone's queues, dependencies and pace`}>
      <span className="fv-odds-label">Forecast</span>
      <span>
        50% by <b>{oddsDay(f.p50)}</b>
      </span>
      <span>
        80% by <b>{oddsDay(f.p80)}</b>
      </span>
      <span>
        95% by <b>{oddsDay(f.p95 ?? f.p90)}</b>
      </span>
      {pct != null && <span className={`fv-odds-due ${tone}`}>Deadline: {pct}% chance</span>}
      {f.driver?.personName && f.driver.waitsForPersonDays > 0.5 && (
        <span className="muted">
          waits ~{f.driver.waitsForPersonDays} d in {f.driver.personName.split(' ')[0]}’s queue
        </span>
      )}
    </div>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, fetchBlob, uploadFile } from '../api.js';
import Avatar from './Avatar.jsx';
import { Check, Close, Comment, Flag, Lock, Paperclip, Send, Trash, Pencil, Download } from './Icons.jsx';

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
export default function DominoDetail({ id, me, users, personal, onClose, onAct, onChanged, notify, liveTick }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const bottom = useRef(null);
  const fileInput = useRef(null);

  const load = useCallback(
    () =>
      api(`/dominoes/${id}/detail`)
        .then((x) => {
          setData(x);
          setError(null);
        })
        .catch((err) => setError(err.message)),
    [id],
  );
  useEffect(() => {
    load();
  }, [load, liveTick]);
  useEffect(() => {
    const esc = (e) => e.key === 'Escape' && !e.defaultPrevented && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
  // Open at the top (title, sign-off); follow new activity only once it starts arriving.
  const count = data?.timeline.length ?? 0;
  const seen = useRef(null);
  useEffect(() => {
    if (seen.current !== null && count > seen.current) bottom.current?.scrollIntoView({ block: 'end', behavior: 'smooth' });
    if (data) seen.current = count;
  }, [count, data]);

  const d = data?.domino;
  const refreshAll = () => {
    load();
    onChanged();
  };

  const decide = async (approve) => {
    setBusy(true);
    try {
      if (approve) {
        await onAct(`/dominoes/${id}/approve`, {});
      } else {
        await api(`/dominoes/${id}/reject`, { method: 'POST', body: { reason } });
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

  const toggleApproval = async () => {
    try {
      await onAct(`/dominoes/${id}/requires-approval`, { required: !d.requires_approval }, 'PUT');
      load();
    } catch {
      /* toast shown */
    }
  };

  const uploadLoose = async (files) => {
    for (const f of files) {
      try {
        await uploadFile(`/dominoes/${id}/attachments`, f);
      } catch (err) {
        notify(`${f.name}: ${err.message}`, 'error');
      }
    }
    refreshAll();
  };

  return (
    <div className="drawer-overlay" onMouseDown={onClose}>
      <aside
        className={`detail drawer ${dragging ? 'dragging' : ''}`}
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
          if (data?.can.upload && e.dataTransfer.files.length) uploadLoose([...e.dataTransfer.files]);
        }}
        role="dialog"
        aria-label={d ? d.title : 'Domino'}
      >
        <header className="detail-head">
          <div className="detail-crumbs muted small">
            {d ? (
              <>
                {LEVEL[d.level]}
                {d.parent_title ? ` · in ${d.parent_title}` : ''}
                {d.team_name ? ` · ${d.team_name}` : ''}
              </>
            ) : (
              'Loading…'
            )}
          </div>
          <button className="icon-btn ghost" onClick={onClose} title="Close (Esc)">
            <Close size={16} />
          </button>
        </header>

        {error && <p className="error pad">{error}</p>}
        {d && (
          <div className="detail-scroll">
            <h2 className="detail-title">{d.title}</h2>
            <div className="detail-meta">
              <span className={`state-pill s-${d.state}`}>{d.approval_requested_at ? 'Awaiting sign-off' : STATE[d.state]}</span>
              <span className="muted small">
                {d.exec_done}/{d.exec_required} · impact {d.impact}
                {d.due_at ? ` · due ${new Date(d.due_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}` : ''}
              </span>
              <span className="detail-people">
                {d.owner_name && <Avatar name={d.owner_name} src={d.owner_avatar} size={24} title={`Owner: ${d.owner_name}`} />}
                {d.assignees.map((a) => (
                  <Avatar key={a.id} name={a.name} src={a.avatar} size={24} title={`Assigned: ${a.name}`} />
                ))}
              </span>
            </div>
            {d.description && <p className="detail-desc">{d.description}</p>}

            {/* Sign-off */}
            {d.approval_requested_at ? (
              <section className="signoff waiting">
                <div className="signoff-text">
                  <Flag size={15} />
                  <span>
                    <b>{d.approval_requested_by_name ?? 'Someone'}</b> finished this {timeAgo(d.approval_requested_at)}. It falls once
                    it's signed off.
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
                      <textarea
                        autoFocus
                        rows={2}
                        placeholder="What needs to change?"
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        maxLength={2000}
                      />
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
              d.child_count === 0 && (
                <button className={`signoff-toggle ${d.requires_approval ? 'on' : ''}`} onClick={toggleApproval} title="When on, finishing this waits for a lead to sign it off before it falls">
                  <Lock size={13} /> {d.requires_approval ? 'Needs sign-off before it falls' : 'Require sign-off'}
                  <span className={`switch ${d.requires_approval ? 'on' : ''}`}>
                    <span className="knob" />
                  </span>
                </button>
              )
            )}

            {/* Files */}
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
                <p className="muted small">{data.can.upload ? 'Drop files here or use Upload.' : 'No files.'}</p>
              ) : (
                <div className="file-grid">
                  {data.allFiles.map((f) => (
                    <FileChip key={f.id} f={f} canDelete={f.uploader_id === me.id || ['admin', 'lead'].includes(me.role)} onDeleted={refreshAll} notify={notify} />
                  ))}
                </div>
              )}
            </section>

            {/* Timeline */}
            <section className="timeline">
              <h3>
                <Comment size={14} /> Activity
              </h3>
              {data.timeline.map((t) =>
                t.type === 'comment' ? (
                  <CommentItem key={`c${t.id}`} c={t} me={me} onChanged={refreshAll} notify={notify} users={users} />
                ) : (
                  <div key={`e${t.id}`} className="tl-event">
                    <span className="tl-dot" />
                    <span>
                      {!SYSTEM_EVENTS.has(t.event) && <b>{t.actor_name ?? 'System'} </b>}
                      {typeof EVENT_TEXT[t.event] === 'function' ? EVENT_TEXT[t.event](t.payload) : EVENT_TEXT[t.event] ?? t.event}
                    </span>
                    <span className="muted small">{timeAgo(t.at)}</span>
                  </div>
                ),
              )}
              <div ref={bottom} />
            </section>
          </div>
        )}

        {d && data.can.comment && <Composer dominoId={id} users={users} me={me} onPosted={refreshAll} notify={notify} />}
        {d && !data.can.comment && <p className="muted small pad">You have read-only access here.</p>}
        {dragging && <div className="drop-hint">Drop to attach</div>}
      </aside>
    </div>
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

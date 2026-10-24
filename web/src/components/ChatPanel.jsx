import { Fragment, useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import Avatar from './Avatar.jsx';
import { Close, Send, Sparkle, Trash, Check, Folder } from './Icons.jsx';

const SUGGEST = ["What's next?", "What's overdue?", 'My tasks', 'Give me a summary', 'Who is working on what?', 'Why is anything blocked?'];
const KIND = { domino: 'Task', history: 'History', comment: 'Comment', execution: 'Work note', file: 'File' };
const day = (t) => (t ? new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '');
const STATE = { locked: 'Waiting', standing: 'To do', tipping: 'In progress', stalled: 'Stalled', blocked: 'Blocked', fallen: 'Done' };

/** **bold** and [1] citations inside a line, as React nodes (never HTML). */
function inline(text, cite) {
  return text.split(/(\*\*[^*]+\*\*|\[\d{1,2}\])/g).map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**')) return <b key={i}>{part.slice(2, -2)}</b>;
    const n = /^\[(\d{1,2})\]$/.exec(part);
    if (n && cite?.has(Number(n[1]))) {
      const src = cite.get(Number(n[1]));
      return (
        <button key={i} className="cite" title={`${KIND[src.type] ?? src.label} · ${src.title ?? ''}`} onClick={(e) => cite.open(src, e)}>
          {n[1]}
        </button>
      );
    }
    return <Fragment key={i}>{part}</Fragment>;
  });
}

/** Tiny markdown: paragraphs, "- " bullets, "1. " numbered lines, **bold**. */
function Rich({ text, cite }) {
  const blocks = [];
  for (const raw of String(text).split('\n')) {
    const line = raw.trimEnd();
    const bullet = /^\s*[-•*]\s+(.*)$/.exec(line);
    const num = /^\s*(\d+)[.)]\s+(.*)$/.exec(line);
    const last = blocks[blocks.length - 1];
    if (bullet || num) {
      const kind = bullet ? 'ul' : 'ol';
      const item = bullet ? bullet[1] : num[2];
      if (last?.kind === kind) last.items.push(item);
      else blocks.push({ kind, items: [item] });
    } else if (line.trim()) blocks.push({ kind: 'p', text: line });
  }
  return blocks.map((b, i) =>
    b.kind === 'p' ? (
      <p key={i}>{inline(b.text, cite)}</p>
    ) : b.kind === 'ul' ? (
      <ul key={i}>{b.items.map((it, j) => <li key={j}>{inline(it, cite)}</li>)}</ul>
    ) : (
      <ol key={i}>{b.items.map((it, j) => <li key={j}>{inline(it, cite)}</li>)}</ol>
    ),
  );
}

/** The assistant: ask about your work in plain words; it can prepare changes for you to confirm. */
export default function ChatPanel({ me, byId, hasKids, onOpen, onAct, onChanged, notify, onClose }) {
  const [messages, setMessages] = useState([]);
  const [status, setStatus] = useState(null);
  const [brain, setBrain] = useState(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [busyAction, setBusyAction] = useState(null);
  const end = useRef(null);
  const input = useRef(null);

  useEffect(() => {
    api('/assistant')
      .then((r) => {
        setMessages(r.messages);
        setStatus(r.status);
      })
      .catch((err) => notify(err.message, 'error'));
    api('/brain/status')
      .then((r) => setBrain(r.brain))
      .catch(() => {});
    input.current?.focus();
  }, [notify]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end', behavior: 'smooth' });
  }, [messages, sending]);
  useEffect(() => {
    const esc = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('.fv-overlay, .modal-overlay')) return;
      onClose();
    };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);

  const send = async (msg) => {
    const m = (msg ?? text).trim();
    if (!m || sending) return;
    setText('');
    setSending(true);
    const temp = { id: `tmp${Date.now()}`, role: 'user', content: m, pending: true };
    setMessages((xs) => [...xs, temp]);
    try {
      const r = await api('/assistant/chat', { method: 'POST', body: { message: m } });
      setMessages((xs) => [...xs.filter((x) => x.id !== temp.id), ...r.messages]);
    } catch (err) {
      setMessages((xs) => xs.filter((x) => x.id !== temp.id));
      setText(m);
      notify(err.message, 'error');
    } finally {
      setSending(false);
      input.current?.focus();
    }
  };

  const mark = async (msg, i, status, dominoId) => {
    try {
      const r = await api(`/assistant/messages/${msg.id}/actions/${i}`, { method: 'PATCH', body: { status, ...(dominoId ? { dominoId } : {}) } });
      setMessages((xs) => xs.map((x) => (x.id === msg.id ? r.message : x)));
    } catch (err) {
      notify(err.message, 'error');
    }
  };

  const confirm = async (msg, i) => {
    const a = msg.actions[i];
    setBusyAction(`${msg.id}:${i}`);
    try {
      let resultId = a.dominoId;
      if (a.type === 'create') {
        const r = await api('/dominoes', {
          method: 'POST',
          body: { title: a.title, ...(a.parentId ? { parentId: a.parentId } : {}), ...(a.dueAt ? { dueAt: a.dueAt } : {}), ...(a.execSteps?.length ? { execSteps: a.execSteps } : {}) },
        });
        resultId = r.domino.id;
        if (a.assigneeId) await api(`/dominoes/${resultId}/assignees`, { method: 'PUT', body: { userIds: [a.assigneeId] } });
        notify(`Added “${a.title}”`, 'success');
        onChanged();
      } else if (a.type === 'steps') {
        await api(`/dominoes/${a.dominoId}`, { method: 'PATCH', body: { execSteps: a.execSteps } });
        notify('Steps saved', 'success');
        onChanged();
      } else if (a.type === 'log') {
        await onAct(`/dominoes/${a.dominoId}/executions`, {});
      } else if (a.type === 'start') {
        await onAct(`/dominoes/${a.dominoId}/start`);
      }
      await mark(msg, i, 'done', resultId);
    } catch (err) {
      if (a.type === 'create' || a.type === 'steps') notify(err.message, 'error'); // the others already showed a toast
    } finally {
      setBusyAction(null);
    }
  };

  const clear = async () => {
    try {
      await api('/assistant', { method: 'DELETE' });
      setMessages([]);
    } catch (err) {
      notify(err.message, 'error');
    }
  };

  const openSource = (src, e) => {
    if (src.dominoId && byId.has(src.dominoId)) onOpen(src.dominoId, e.currentTarget.getBoundingClientRect());
    else notify('That task is no longer on the board', 'info');
  };
  const citeMap = (m) => {
    if (!m.sources?.length) return null;
    const map = new Map(m.sources.map((src) => [src.n, src]));
    map.open = openSource;
    return map;
  };

  return (
    <aside className="chat" role="complementary" aria-label="Assistant">
      <header className="chat-head">
        <span className="chat-logo">
          <Sparkle size={16} />
        </span>
        <div className="chat-title">
          <b>Assistant</b>
          <span className="muted small">
            {status ? (status.mode === 'llm' ? `AI · ${status.model ?? status.provider}` : 'Built-in · add an AI key for free-form chat') : '…'}
            {brain && brain.chunks > 0 && (
              <span className="brain-badge" title={brain.mode === 'hybrid' ? `Searches by meaning (${brain.model})${brain.pending ? ` · ${brain.pending} still learning` : ''}` : 'Searches by keywords. Set an embedding model to search by meaning.'}>
                {' '}· Memory {brain.chunks.toLocaleString()} notes{brain.mode === 'hybrid' ? '' : ' (keywords)'}
              </span>
            )}
          </span>
        </div>
        <span className="spacer" />
        {messages.length > 0 && (
          <button className="icon-btn ghost sm" onClick={clear} title="Clear the conversation">
            <Trash size={15} />
          </button>
        )}
        <button className="icon-btn ghost sm" onClick={onClose} title="Close (Esc)">
          <Close size={16} />
        </button>
      </header>

      <div className="chat-body">
        {messages.length === 0 && !sending && (
          <div className="chat-empty">
            <span className="chat-orb">
              <Sparkle size={26} />
            </span>
            <h3>Hi {me.name.split(' ')[0]}, how can I help?</h3>
            <p className="muted small">Ask about your work, or tell me what to add or log. I’ll prepare it and you confirm.</p>
            <div className="chat-suggest">
              {SUGGEST.map((s) => (
                <button key={s} onClick={() => send(s)}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((m) =>
          m.role === 'user' ? (
            <div key={m.id} className={`msg me ${m.pending ? 'pending' : ''}`}>
              <div className="bubble">{m.content}</div>
              <Avatar name={me.name} src={me.avatar} size={24} />
            </div>
          ) : (
            <div key={m.id} className="msg bot">
              <span className="bot-av">
                <Sparkle size={13} />
              </span>
              <div className="bot-col">
                <div className="bubble">
                  <Rich text={m.content} cite={citeMap(m)} />
                </div>
                {m.sources?.length > 0 && (
                  <div className="chat-sources" aria-label="Sources">
                    {m.sources.map((src) => (
                      <button key={src.n} className="source-card" onClick={(e) => openSource(src, e)} title="Open the task">
                        <span className="source-n">{src.n}</span>
                        <span className="source-main">
                          <span className="source-meta">
                            {KIND[src.type] ?? src.label}
                            {src.author && src.type !== 'domino' && src.type !== 'history' ? ` · ${src.author}` : ''}
                            {src.at ? ` · ${day(src.at)}` : ''}
                          </span>
                          <b className="clip">{src.title ?? 'Workspace'}</b>
                          <span className="source-snip">{src.snippet}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                )}
                {m.note && <p className="chat-note">{m.note}</p>}
                {m.refs?.some((id) => !m.sources?.some((src) => src.dominoId === id)) && (
                  <div className="chat-refs">
                    {m.refs.filter((id) => !m.sources?.some((src) => src.dominoId === id)).map((id) => {
                      const d = byId.get(id);
                      if (!d) return null;
                      return (
                        <button key={id} className="ref-chip" onClick={(e) => onOpen(id, e.currentTarget.getBoundingClientRect())} title="Open">
                          <span className={`state-dot s-${d.state}`} title={STATE[d.state]} />
                          {hasKids.has(id) && <Folder size={11} />}
                          <span className="clip">{d.title}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
                {m.actions?.map((a, i) => (
                  <div key={i} className={`action-card st-${a.status}`}>
                    <span className="action-label">{a.label}</span>
                    {a.status === 'proposed' ? (
                      <span className="action-btns">
                        <button className="chip-btn" onClick={() => mark(m, i, 'dismissed')} disabled={busyAction === `${m.id}:${i}`}>
                          No
                        </button>
                        <button className="primary-btn" onClick={() => confirm(m, i)} disabled={busyAction === `${m.id}:${i}`}>
                          <Check size={13} /> {busyAction === `${m.id}:${i}` ? 'Working…' : 'Confirm'}
                        </button>
                      </span>
                    ) : (
                      <span className={`action-done ${a.status}`}>
                        {a.status === 'done' ? (
                          <>
                            <Check size={12} /> Done
                            {a.resultId && byId.has(a.resultId) && (
                              <button className="link-btn" onClick={() => onOpen(a.resultId)}>
                                open
                              </button>
                            )}
                          </>
                        ) : (
                          'Dismissed'
                        )}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ),
        )}
        {sending && (
          <div className="msg bot">
            <span className="bot-av">
              <Sparkle size={13} />
            </span>
            <div className="bubble typing" aria-label="Thinking">
              <i />
              <i />
              <i />
            </div>
          </div>
        )}
        <div ref={end} />
      </div>

      <form
        className="chat-input"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <textarea
          ref={input}
          rows={1}
          value={text}
          maxLength={2000}
          placeholder="Ask anything, or “add task … tomorrow”"
          onChange={(e) => {
            setText(e.target.value);
            e.target.style.height = 'auto';
            e.target.style.height = `${Math.min(140, e.target.scrollHeight)}px`;
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
        />
        <button className="chat-send" disabled={!text.trim() || sending} title="Send (Enter)">
          <Send size={16} />
        </button>
      </form>
    </aside>
  );
}

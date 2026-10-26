import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';

// A doc page on a plan: notes, specs, meeting notes. Simple Markdown (headings, lists, bold, links, checkboxes).

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
function inline(s) {
  return esc(s)
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/(^|[\s(])_(.+?)_(?=[\s).,!?]|$)/g, '$1<i>$2</i>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>')
    .replace(/(^|\s)(https?:\/\/[^\s<]+)/g, '$1<a href="$2" target="_blank" rel="noreferrer">$2</a>');
}
export function renderMarkdown(md = '') {
  const out = [];
  let list = null;
  const close = () => {
    if (list) out.push(`</${list}>`);
    list = null;
  };
  for (const raw of md.split('\n')) {
    const line = raw.replace(/\s+$/, '');
    let m;
    if ((m = /^(#{1,3})\s+(.*)$/.exec(line))) {
      close();
      out.push(`<h${m[1].length + 1}>${inline(m[2])}</h${m[1].length + 1}>`);
    } else if ((m = /^\s*[-*]\s+\[( |x)\]\s+(.*)$/i.exec(line))) {
      if (list !== 'ul') (close(), out.push('<ul class="md-check">'), (list = 'ul'));
      out.push(`<li class="${m[1].toLowerCase() === 'x' ? 'done' : ''}"><span class="md-box">${m[1].toLowerCase() === 'x' ? '✓' : ''}</span>${inline(m[2])}</li>`);
    } else if ((m = /^\s*[-*]\s+(.*)$/.exec(line))) {
      if (list !== 'ul') (close(), out.push('<ul>'), (list = 'ul'));
      out.push(`<li>${inline(m[1])}</li>`);
    } else if ((m = /^\s*\d+[.)]\s+(.*)$/.exec(line))) {
      if (list !== 'ol') (close(), out.push('<ol>'), (list = 'ol'));
      out.push(`<li>${inline(m[1])}</li>`);
    } else if (/^\s*---+\s*$/.test(line)) {
      close();
      out.push('<hr>');
    } else if (!line.trim()) {
      close();
    } else {
      close();
      out.push(`<p>${inline(line)}</p>`);
    }
  }
  close();
  return out.join('\n');
}

export default function PlanDoc({ id, notify }) {
  const [doc, setDoc] = useState(null);
  const [text, setText] = useState('');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef(null);
  const load = () =>
    api(`/dominoes/${id}/doc`)
      .then((r) => {
        setDoc(r);
        setText(r.doc);
      })
      .catch((e) => notify(e.message, 'error'));
  useEffect(() => {
    load();
    setEditing(false);
  }, [id]);
  const save = async () => {
    setBusy(true);
    try {
      const r = await api(`/dominoes/${id}/doc`, { method: 'PUT', body: { doc: text, baseUpdatedAt: doc.updatedAt } });
      setDoc({ ...doc, doc: text, updatedAt: r.updatedAt, updatedBy: 'you' });
      setEditing(false);
      notify('Doc saved', 'success');
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  if (!doc) return <p className="muted pad">Loading…</p>;
  return (
    <div className="plan-doc stack">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <span className="muted small">
          {doc.updatedAt ? `Last edited by ${doc.updatedBy ?? 'someone'} · ${new Date(doc.updatedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}` : 'Notes, specs, decisions, meeting notes: everything about this plan in one page.'}
        </span>
        {!editing ? (
          <button className="chip-btn" onClick={() => (setEditing(true), setTimeout(() => ref.current?.focus(), 0))}>
            {doc.doc ? 'Edit' : 'Write'}
          </button>
        ) : (
          <div className="row" style={{ gap: 6 }}>
            <button className="chip-btn" onClick={() => (setText(doc.doc), setEditing(false))}>
              Cancel
            </button>
            <button className="primary-btn" onClick={save} disabled={busy}>
              Save
            </button>
          </div>
        )}
      </div>
      {editing ? (
        <>
          <textarea
            ref={ref}
            className="doc-editor"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 's') {
                e.preventDefault();
                save();
              }
            }}
            placeholder={'# Goal\nWhat we are doing and why.\n\n## Decisions\n- …\n\n## To check\n- [ ] Budget approved\n- [x] Venue booked'}
          />
          <span className="muted small"># Heading · - list · - [ ] checklist · **bold** · [link](https://…) · Ctrl+S saves</span>
        </>
      ) : doc.doc ? (
        <div className="md" dangerouslySetInnerHTML={{ __html: renderMarkdown(doc.doc) }} />
      ) : (
        <div className="empty">No doc yet.</div>
      )}
    </div>
  );
}

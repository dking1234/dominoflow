import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Bolt, Close, Plus } from './Icons.jsx';

const NEXT_LEVEL = { objective: 'project', project: 'task', task: 'action', action: 'action' };
const EDGE_LABEL = { full: '→', partial: '→%→', join_all: '⇉', join_any: '⇢?', soft: '⇢' };

let tmpKey = 0;
const newKey = () => `new${Date.now().toString(36)}${(tmpKey += 1)}`;

/** Objective in, editable domino tree out. Nothing is created until "Create dominoes". */
export default function AiPlanner({ open, onClose, onCreated, notify }) {
  const [status, setStatus] = useState(null);
  const [form, setForm] = useState({ objective: '', dueAt: '', context: '' });
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null); // { draftId, provider, model, draft }
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    api('/ai/status').then(setStatus).catch(() => setStatus(null));
  }, [open]);

  if (!open) return null;

  const dueIso = form.dueAt ? new Date(`${form.dueAt}T17:00:00`).toISOString() : undefined;

  async function generate(e) {
    e?.preventDefault();
    setBusy(true);
    setError('');
    if (result) await api(`/ai/drafts/${result.draftId}/discard`, { method: 'POST' }).catch(() => {});
    try {
      const r = await api('/ai/decompose', {
        method: 'POST',
        body: { objective: form.objective.trim(), dueAt: dueIso, context: form.context.trim() || undefined },
      });
      setResult(r);
      setDraft(structuredClone(r.draft));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function accept() {
    setBusy(true);
    setError('');
    try {
      const r = await api(`/ai/drafts/${result.draftId}/accept`, { method: 'POST', body: { draft, dueAt: dueIso } });
      notify?.(`Created ${r.created} dominoes and ${r.edges} chains`, 'success');
      reset();
      onCreated?.(r.rootId);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function discard() {
    if (result) await api(`/ai/drafts/${result.draftId}/discard`, { method: 'POST' }).catch(() => {});
    setResult(null);
    setDraft(null);
  }

  function reset() {
    setResult(null);
    setDraft(null);
    setForm({ objective: '', dueAt: '', context: '' });
  }

  async function close() {
    if (result && draft) await discard();
    setError('');
    onClose();
  }

  // ---- draft editing helpers (immutable updates by key)
  const mapNode = (node, key, fn) =>
    node.key === key ? fn(node) : { ...node, children: node.children.map((c) => mapNode(c, key, fn)) };
  const removeNode = (node, key) => ({
    ...node,
    children: node.children.filter((c) => c.key !== key).map((c) => removeNode(c, key)),
  });
  const keysIn = (node, acc = new Set()) => {
    acc.add(node.key);
    node.children.forEach((c) => keysIn(c, acc));
    return acc;
  };
  const update = (key, patch) => setDraft((d) => ({ ...d, objective: mapNode(d.objective, key, (n) => ({ ...n, ...patch })) }));
  const remove = (key) =>
    setDraft((d) => {
      const objective = removeNode(d.objective, key);
      const alive = keysIn(objective);
      return { ...d, objective, edges: d.edges.filter((e) => alive.has(e.from) && alive.has(e.to)) };
    });
  const addChild = (key, level) =>
    setDraft((d) => ({
      ...d,
      objective: mapNode(d.objective, key, (n) => ({
        ...n,
        children: [...n.children, { key: newKey(), title: 'New item', level: NEXT_LEVEL[level], impact: 3, execRequired: 1, children: [] }],
      })),
    }));
  const titleOf = (key) => {
    let found = key;
    const walk = (n) => {
      if (n.key === key) found = n.title;
      n.children.forEach(walk);
    };
    walk(draft.objective);
    return found;
  };
  const count = draft ? keysIn(draft.objective).size : 0;

  return (
    <div className="modal-overlay" onMouseDown={close}>
      <div className="modal wide" onMouseDown={(e) => e.stopPropagation()}>
        <button className="icon-btn ghost modal-close" onClick={close} title="Close">
          <Close size={16} />
        </button>
        <div className="panel stack ai-planner">
          <h2>
            <Bolt size={13} /> Plan with AI
          </h2>
          {status && !draft && (
            <p className="muted small ai-status">
              {status.mode === 'template'
                ? 'Template mode: no AI provider is set. Add AI_PROVIDER to server/.env for full AI drafts.'
                : `${status.provider} · ${status.model}${status.ready ? '' : ' · missing AI_API_KEY'}`}
            </p>
          )}

          {!draft ? (
            <form className="stack" onSubmit={generate}>
              <label>
                Objective
                <input
                  placeholder="e.g. Launch the Kilimo dashboard v2 by December"
                  value={form.objective}
                  onChange={(e) => setForm({ ...form, objective: e.target.value })}
                  required
                  minLength={3}
                  autoFocus
                />
              </label>
              <label>
                Deadline
                <input type="date" value={form.dueAt} onChange={(e) => setForm({ ...form, dueAt: e.target.value })} />
              </label>
              <label>
                Context, constraints or known tasks <span className="muted">(optional, one per line)</span>
                <textarea
                  rows={5}
                  value={form.context}
                  onChange={(e) => setForm({ ...form, context: e.target.value })}
                  placeholder={'Team of 3, two weeks for QA\n- Migrate the GPS feed\n- Train regional officers'}
                />
              </label>
              {error && <div className="error">{error}</div>}
              <button className="primary" disabled={busy || form.objective.trim().length < 3}>
                {busy ? 'Drafting…' : 'Draft the dominoes'}
              </button>
            </form>
          ) : (
            <>
              <p className="muted small">
                {count} dominoes · {draft.edges.length} chains · drafted by {result.model}. Edit anything, then create.
              </p>
              {draft.notes && <p className="ai-notes">{draft.notes}</p>}
              <div className="draft-tree">
                <DraftNode node={draft.objective} depth={0} onUpdate={update} onRemove={remove} onAdd={addChild} />
              </div>
              {draft.edges.length > 0 && (
                <div className="draft-edges">
                  <div className="side-head">Chains</div>
                  {draft.edges.map((e) => (
                    <div key={`${e.from}-${e.to}`} className="draft-edge">
                      <span className="clip">{titleOf(e.from)}</span>
                      <span className="arrow" title={e.type}>
                        {e.type === 'partial' ? `→${Math.round(e.threshold * 100)}%→` : EDGE_LABEL[e.type]}
                      </span>
                      <span className="clip">{titleOf(e.to)}</span>
                      <button
                        className="icon-btn sm"
                        title="Remove chain"
                        onClick={() => setDraft((d) => ({ ...d, edges: d.edges.filter((x) => x !== e) }))}
                      >
                        <Close size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {error && <div className="error">{error}</div>}
              <div className="row">
                <button className="ghost" onClick={discard} disabled={busy}>
                  Discard
                </button>
                <button className="ghost" onClick={generate} disabled={busy}>
                  {busy ? 'Working…' : 'Redraft'}
                </button>
                <button className="primary grow" onClick={accept} disabled={busy || count === 0}>
                  {busy ? 'Creating…' : `Create ${count} dominoes`}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function DraftNode({ node, depth, onUpdate, onRemove, onAdd }) {
  const leaf = node.children.length === 0;
  return (
    <div className="draft-node" style={{ marginLeft: depth ? 18 : 0 }}>
      <div className="draft-row">
        <span className={`tag lvl-${node.level}`}>{node.level}</span>
        <input className="draft-title" value={node.title} onChange={(e) => onUpdate(node.key, { title: e.target.value })} />
        <select
          title="Impact (1-6)"
          value={node.impact}
          onChange={(e) => onUpdate(node.key, { impact: Number(e.target.value) })}
        >
          {[1, 2, 3, 4, 5, 6].map((i) => (
            <option key={i} value={i}>
              ★{i}
            </option>
          ))}
        </select>
        {leaf && (
          <input
            className="draft-num"
            type="number"
            min="1"
            title="Executions"
            value={node.execRequired}
            onChange={(e) => onUpdate(node.key, { execRequired: Math.max(1, Number(e.target.value) || 1) })}
          />
        )}
        {node.level !== 'action' && (
          <button className="icon-btn sm" title="Add a child" onClick={() => onAdd(node.key, node.level)}>
            <Plus size={13} />
          </button>
        )}
        {depth > 0 && (
          <button className="icon-btn sm" title="Remove" onClick={() => onRemove(node.key)}>
            <Close size={13} />
          </button>
        )}
      </div>
      {node.children.map((c) => (
        <DraftNode key={c.key} node={c} depth={depth + 1} onUpdate={onUpdate} onRemove={onRemove} onAdd={onAdd} />
      ))}
    </div>
  );
}

import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { Bolt, Close, Plus, Sparkle } from './Icons.jsx';

const NEXT_LEVEL = { objective: 'project', project: 'task', task: 'action', action: 'action' };
const EDGE_LABEL = { full: '→', partial: '→%→', join_all: '⇉', join_any: '⇢?', soft: '⇢' };
const CHANGE_IDEAS = ['Add a testing phase', 'Make it fit 3 weeks', 'Split the biggest task into steps', 'Remove anything optional'];

let tmpKey = 0;
const newKey = () => `new${Date.now().toString(36)}${(tmpKey += 1)}`;

/**
 * Plan a goal as a domino tree: drafted by AI or started by hand, edited by hand, or changed in words
 * ("add a testing phase"). The same draft can be opened from the chat. Nothing is created until "Create".
 */
export default function AiPlanner({ open, draftId = null, onClose, onCreated, notify }) {
  const [status, setStatus] = useState(null);
  const [form, setForm] = useState({ objective: '', dueAt: '', context: '' });
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null); // { draftId, provider, model, revisions, instructions }
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState('');
  const [change, setChange] = useState('');
  const [saved, setSaved] = useState(true);
  const saveTimer = useRef(null);

  useEffect(() => {
    if (!open) return;
    api('/ai/status').then(setStatus).catch(() => setStatus(null));
    if (draftId) {
      api(`/ai/drafts/${draftId}`)
        .then((r) => {
          if (r.status !== 'draft') {
            notify?.(r.status === 'accepted' ? 'That plan was already created' : 'That plan was discarded', 'info');
            onClose();
            return;
          }
          setResult(r);
          setDraft(r.draft);
          setForm((f) => ({ ...f, objective: r.objective, dueAt: r.dueAt ? r.dueAt.slice(0, 10) : '' }));
          setSaved(true);
        })
        .catch((err) => setError(err.message));
    }
  }, [open, draftId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Hand edits are saved as you go, so the chat and the planner always show the same plan.
  useEffect(() => {
    if (!result || !draft || saved) return undefined;
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      api(`/ai/drafts/${result.draftId}`, { method: 'PUT', body: { draft } })
        .then(() => setSaved(true))
        .catch(() => {});
    }, 700);
    return () => clearTimeout(saveTimer.current);
  }, [draft, result, saved]);

  if (!open) return null;

  const dueIso = form.dueAt ? new Date(`${form.dueAt}T17:00:00`).toISOString() : undefined;
  const edit = (fn) => {
    setDraft(fn);
    setSaved(false);
  };

  async function start(kind, e) {
    e?.preventDefault();
    setBusy(true);
    setError('');
    if (result) await api(`/ai/drafts/${result.draftId}/discard`, { method: 'POST' }).catch(() => {});
    try {
      const body = { objective: form.objective.trim(), dueAt: dueIso, context: form.context.trim() || undefined };
      const r = await api(kind === 'manual' ? '/ai/drafts' : '/ai/decompose', { method: 'POST', body });
      setResult(r);
      setDraft(structuredClone(r.draft));
      setSaved(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function reviseWith(text) {
    const instruction = (text ?? change).trim();
    if (!instruction) return;
    setBusy(true);
    setError('');
    try {
      const r = await api(`/ai/drafts/${result.draftId}/revise`, { method: 'POST', body: { instruction, draft } });
      setDraft(r.draft);
      setResult((x) => ({ ...x, revisions: (x.revisions ?? 0) + 1, instructions: [...(x.instructions ?? []), { instruction, by: r.by }] }));
      setSaved(true);
      setChange('');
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
    reset();
  }

  function reset() {
    setResult(null);
    setDraft(null);
    setChange('');
    setForm({ objective: '', dueAt: '', context: '' });
  }

  // Closing keeps the draft (it can be reopened from the chat); unsaved edits are saved first.
  async function close() {
    clearTimeout(saveTimer.current);
    if (result && draft && !saved) await api(`/ai/drafts/${result.draftId}`, { method: 'PUT', body: { draft } }).catch(() => {});
    setError('');
    reset();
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
  const update = (key, patch) => edit((d) => ({ ...d, objective: mapNode(d.objective, key, (n) => ({ ...n, ...patch })) }));
  const remove = (key) =>
    edit((d) => {
      const objective = removeNode(d.objective, key);
      const alive = keysIn(objective);
      return { ...d, objective, edges: d.edges.filter((e) => alive.has(e.from) && alive.has(e.to)) };
    });
  const addChild = (key, level) =>
    edit((d) => ({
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
  const noAi = status?.mode === 'template';

  return (
    <div className="modal-overlay" onMouseDown={close}>
      <div className="modal wide" onMouseDown={(e) => e.stopPropagation()}>
        <button className="icon-btn ghost modal-close" onClick={close} title="Close (the draft is kept)">
          <Close size={16} />
        </button>
        <div className="panel stack ai-planner">
          <h2>
            <Bolt size={13} /> Plan
          </h2>
          {status && !draft && (
            <p className="muted small ai-status">
              {noAi
                ? 'No AI model is set: “Draft with AI” uses a template. You can always start by hand.'
                : status.available === false
                  ? `AI offline: ${status.detail ?? 'the model is not answering'}. Start by hand, or try again in a moment.`
                  : `${status.provider} · ${status.model} · ready`}
            </p>
          )}

          {!draft ? (
            <form className="stack" onSubmit={(e) => start('ai', e)}>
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
                Context, constraints or known parts <span className="muted">(optional, one per line)</span>
                <textarea
                  rows={5}
                  value={form.context}
                  onChange={(e) => setForm({ ...form, context: e.target.value })}
                  placeholder={'Team of 3, two weeks for QA\n- Migrate the GPS feed\n- Train regional officers'}
                />
              </label>
              {error && <div className="error">{error}</div>}
              <div className="row">
                <button
                  type="button"
                  className="ghost"
                  disabled={busy || form.objective.trim().length < 3}
                  onClick={() => start('manual')}
                  title="Each line of context becomes a project; add the rest yourself"
                >
                  Start by hand
                </button>
                <button className="primary grow" disabled={busy || form.objective.trim().length < 3}>
                  <Sparkle size={14} /> {busy ? 'Drafting…' : 'Draft with AI'}
                </button>
              </div>
            </form>
          ) : (
            <>
              <p className="muted small">
                {count} dominoes · {draft.edges.length} chains · {result.provider === 'manual' ? 'started by hand' : `drafted by ${result.model}`}
                {result.revisions ? ` · ${result.revisions} change${result.revisions === 1 ? '' : 's'}` : ''}
                {saved ? ' · saved' : ' · saving…'}
              </p>
              {draft.notes && <p className="ai-notes">{draft.notes}</p>}

              <form
                className="plan-change"
                onSubmit={(e) => {
                  e.preventDefault();
                  reviseWith();
                }}
              >
                <Sparkle size={14} />
                <input
                  value={change}
                  onChange={(e) => setChange(e.target.value)}
                  placeholder={noAi ? 'add X under Y · remove X · rename X to Y · steps for X: a, b' : 'Tell the AI what to change, e.g. add a testing phase'}
                  disabled={busy}
                />
                <button className="chip-btn" disabled={busy || !change.trim()}>
                  {busy ? 'Changing…' : 'Change'}
                </button>
              </form>
              {!noAi && !change && (
                <div className="plan-ideas">
                  {CHANGE_IDEAS.map((idea) => (
                    <button key={idea} className="chip-btn sm" onClick={() => reviseWith(idea)} disabled={busy}>
                      {idea}
                    </button>
                  ))}
                </div>
              )}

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
                      <button className="icon-btn sm" title="Remove chain" onClick={() => edit((d) => ({ ...d, edges: d.edges.filter((x) => x !== e) }))}>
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
                <button className="ghost" onClick={() => start('ai')} disabled={busy} title="Throw this draft away and draft again from the objective">
                  Start over
                </button>
                <button className="primary grow" onClick={accept} disabled={busy || count === 0}>
                  {busy ? 'Working…' : `Create ${count} dominoes`}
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
  const [stepsOpen, setStepsOpen] = useState(false);
  const [stepsText, setStepsText] = useState((node.execSteps ?? []).join('\n'));
  const saveSteps = (text) => {
    setStepsText(text);
    const steps = text
      .split(/\n|,/)
      .map((x) => x.trim())
      .filter(Boolean)
      .slice(0, 50);
    onUpdate(node.key, steps.length ? { execSteps: steps, execRequired: Math.max(node.execRequired, steps.length) } : { execSteps: undefined });
  };
  return (
    <div className="draft-node" style={{ marginLeft: depth ? 18 : 0 }}>
      <div className="draft-row">
        <span className={`tag lvl-${node.level}`}>{node.level}</span>
        <input className="draft-title" value={node.title} onChange={(e) => onUpdate(node.key, { title: e.target.value })} />
        <select title="Impact (1-6)" value={node.impact} onChange={(e) => onUpdate(node.key, { impact: Number(e.target.value) })}>
          {[1, 2, 3, 4, 5, 6].map((i) => (
            <option key={i} value={i}>
              ★{i}
            </option>
          ))}
        </select>
        {leaf && (
          <>
            <input
              className="draft-num"
              type="number"
              min="1"
              title="Executions"
              value={node.execRequired}
              onChange={(e) => onUpdate(node.key, { execRequired: Math.max(1, Number(e.target.value) || 1, node.execSteps?.length ?? 0) })}
            />
            <button className={`chip-btn sm ${node.execSteps?.length ? 'on' : ''}`} title="Name the steps (executions)" onClick={() => setStepsOpen((o) => !o)}>
              {node.execSteps?.length ? `${node.execSteps.length} steps` : 'Steps'}
            </button>
          </>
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
      {leaf && stepsOpen && (
        <textarea
          className="draft-steps"
          rows={Math.min(8, Math.max(2, (node.execSteps?.length ?? 0) + 1))}
          placeholder={'One step per line\nDraft letter\nReview with Lee\nSend to client'}
          value={stepsText}
          onChange={(e) => saveSteps(e.target.value)}
        />
      )}
      {node.children.map((c) => (
        <DraftNode key={c.key} node={c} depth={depth + 1} onUpdate={onUpdate} onRemove={onRemove} onAdd={onAdd} />
      ))}
    </div>
  );
}

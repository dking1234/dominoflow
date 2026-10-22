import { useMemo } from 'react';
import DominoCard from './DominoCard.jsx';
import { Plus, DotsV } from './Icons.jsx';

const COLUMNS = [
  { key: 'todo', label: 'To Do', lane: 'todo', sub: 'Standing & waiting' },
  { key: 'doing', label: 'In Progress', lane: 'doing', sub: 'Being worked on' },
  { key: 'review', label: 'In Review', lane: 'review', sub: 'Awaiting sign-off or verification' },
  { key: 'done', label: 'Done', lane: 'done', sub: 'Completed' },
];

export default function BoardView({ list, edges, byId, hasKids, flash, onAct, onAddChild, onNew, nextId, nextRank, order = 'next', onAssign, critical, tools, alerts = [], seqLabel }) {
  const { waitsOn, linksOf, unlocksOf } = useMemo(() => {
    const waitsOn = new Map();
    const linksOf = new Map();
    const unlocksOf = new Map();
    const bump = (m, k) => m.set(k, (m.get(k) || 0) + 1);
    for (const e of edges) {
      if (!waitsOn.has(e.to_id)) waitsOn.set(e.to_id, []);
      waitsOn.get(e.to_id).push(e);
      bump(linksOf, e.to_id);
      bump(linksOf, e.from_id);
      bump(unlocksOf, e.from_id);
    }
    return { waitsOn, linksOf, unlocksOf };
  }, [edges]);

  const blockersFor = (d) =>
    (waitsOn.get(d.id) || [])
      .map((e) => ({ e, from: byId.get(e.from_id) }))
      .filter(({ e, from }) => from && from.state !== 'fallen' && !(e.type === 'partial' && from.progress >= e.threshold));

  const grouped = useMemo(() => {
    const g = { todo: [], doing: [], review: [], done: [] };
    for (const d of list) {
      if (d.state === 'fallen') (d.pending_review ? g.review : g.done).push(d);
      else if (d.approval_requested_at) g.review.push(d);
      else if (['tipping', 'stalled', 'blocked'].includes(d.state)) g.doing.push(d);
      else g.todo.push(d);
    }
    // `list` arrives in plan order; keep that as the tie-breaker for every mode.
    const pos = new Map(list.map((d, i) => [d.id, i]));
    const due = (d) => (d.due_at ? new Date(d.due_at).getTime() : Infinity);
    const rank = (d) => nextRank?.get(d.id) ?? Infinity;
    const cmp =
      order === 'date'
        ? (a, b) => due(a) - due(b) || rank(a) - rank(b) || pos.get(a.id) - pos.get(b.id)
        : order === 'next'
          ? (a, b) => rank(a) - rank(b) || due(a) - due(b) || pos.get(a.id) - pos.get(b.id)
          : null;
    if (cmp) for (const k of ['todo', 'doing', 'review']) g[k].sort(cmp);
    return g;
  }, [list, order, nextRank]);

  const stats = useMemo(() => {
    const blocked = list.filter((d) => d.state === 'blocked').length;
    const total = list.length;
    const done = grouped.done.length;
    return {
      total,
      todo: grouped.todo.length,
      doing: grouped.doing.length,
      blocked,
      review: grouped.review.length,
      done,
      pct: total ? Math.round((done / total) * 100) : 0,
      atrisk: alerts.length,
    };
  }, [list, grouped, alerts]);

  const tiles = [
    { label: 'To Do', value: stats.todo, tone: 'todo' },
    { label: 'In Progress', value: stats.doing, tone: 'doing' },
    { label: 'Blocked', value: stats.blocked, tone: 'blocked' },
    { label: 'In Review', value: stats.review, tone: 'review' },
    { label: 'Done', value: stats.done, tone: 'done' },
    { label: 'At Risk', value: stats.atrisk, tone: 'risk' },
  ];

  return (
    <div className="board-wrap">
      <div className="board-stats">
        {tiles.map((t) => (
          <div key={t.label} className={`stat-tile t-${t.tone}`}>
            <span className="stat-value">{t.value}</span>
            <span className="stat-label">{t.label}</span>
          </div>
        ))}
        <div className="stat-tile completion">
          <div className="comp-top">
            <span className="stat-value">{stats.pct}%</span>
            <span className="stat-label">Completed · {stats.done}/{stats.total}</span>
          </div>
          <div className="mini-meter"><div style={{ width: `${stats.pct}%` }} /></div>
        </div>
      </div>

      <div className="board-grid">
        {COLUMNS.map((col) => (
          <section key={col.key} className={`column lane-${col.lane}`}>
            <header className="col-head">
              <span className={`dot lane-${col.lane}`} />
              <span className="col-title">{col.label}</span>
              <span className="count">{grouped[col.key].length}</span>
              <span className="spacer" />
              <button className="icon-btn ghost sm" title="New domino" onClick={onNew}><Plus size={15} /></button>
              <button className="icon-btn ghost sm" title="Column options (soon)" disabled><DotsV size={15} /></button>
            </header>
            <p className="col-sub">{col.sub}</p>
            <div className="col-body">
              {col.key === 'todo' && <NewTaskCard onNew={onNew} />}
              {grouped[col.key].map((d) => (
                <DominoCard
                  key={d.id}
                  d={d}
                  hasKids={hasKids.has(d.id)}
                  blockers={blockersFor(d)}
                  flash={flash}
                  onAct={onAct}
                  onAddChild={onAddChild}
                  links={linksOf.get(d.id) || 0}
                  unlocks={unlocksOf.get(d.id) || 0}
                  isNext={d.id === nextId}
                  onAssign={onAssign}
                  critical={critical?.has(d.id)}
                  tools={tools}
                step={seqLabel?.get(d.id)}
                />
              ))}
              {grouped[col.key].length === 0 && col.key !== 'todo' && (
                <div className="col-empty">{col.key === 'done' ? 'Nothing completed yet' : 'Nothing here yet'}</div>
              )}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

function NewTaskCard({ onNew }) {
  return (
    <div className="newtask-card">
      <div className="newtask-art">
        <span className="nt-rect r1" />
        <span className="nt-rect r2" />
        <span className="nt-rect r3" />
        <span className="nt-plus"><Plus size={14} /></span>
      </div>
      <h4>New Task</h4>
      <p className="muted">Create a domino and chain it into the board. Completing it can knock down everything downstream.</p>
      <button className="addtask-btn" onClick={onNew}><Plus size={16} /> Add New Task</button>
    </div>
  );
}

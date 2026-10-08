import { useMemo } from 'react';
import DominoCard from './DominoCard.jsx';
import { Plus, DotsV } from './Icons.jsx';

const COLUMNS = [
  { key: 'todo', label: 'To Do', lane: 'todo', states: ['standing', 'locked'] },
  { key: 'doing', label: 'In Progress', lane: 'doing', states: ['tipping', 'stalled', 'blocked'] },
  { key: 'review', label: 'In Review', lane: 'done', states: ['fallen'] },
];

export default function BoardView({ list, edges, byId, hasKids, flash, onAct, onAddChild, onNew, nextId, onAssign, critical, tools }) {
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
    const g = { todo: [], doing: [], review: [] };
    for (const d of list) {
      const col = COLUMNS.find((c) => c.states.includes(d.state));
      if (col) g[col.key].push(d);
    }
    return g;
  }, [list]);

  return (
    <div className="board-grid">
      {COLUMNS.map((col) => (
        <section key={col.key} className="column">
          <header className="col-head">
            <span className={`dot lane-${col.lane}`} />
            <span className="col-title">{col.label}</span>
            <span className="count">{grouped[col.key].length}</span>
            <span className="spacer" />
            <button className="icon-btn ghost sm" title="New domino" onClick={onNew}><Plus size={15} /></button>
            <button className="icon-btn ghost sm" title="Column options (soon)" disabled><DotsV size={15} /></button>
          </header>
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
              />
            ))}
            {grouped[col.key].length === 0 && col.key !== 'todo' && <div className="col-empty">Nothing here yet</div>}
          </div>
        </section>
      ))}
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

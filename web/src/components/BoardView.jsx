import { useMemo } from 'react';
import DominoCard from './DominoCard.jsx';
import { Plus } from './Icons.jsx';

const COLUMNS = [
  { key: 'todo', label: 'Standing', lane: 'todo', states: ['standing', 'locked'] },
  { key: 'doing', label: 'In motion', lane: 'doing', states: ['tipping', 'stalled', 'blocked'] },
  { key: 'done', label: 'Fallen', lane: 'done', states: ['fallen'] },
];

export default function BoardView({ list, edges, byId, hasKids, flash, onAct, onAddChild, onNew, onAssign }) {
  const waitsOn = useMemo(() => {
    const m = new Map();
    for (const e of edges) {
      if (!m.has(e.to_id)) m.set(e.to_id, []);
      m.get(e.to_id).push(e);
    }
    return m;
  }, [edges]);

  const blockersFor = (d) =>
    (waitsOn.get(d.id) || [])
      .map((e) => ({ e, from: byId.get(e.from_id) }))
      .filter(({ e, from }) => from && from.state !== 'fallen' && !(e.type === 'partial' && from.progress >= e.threshold));

  const grouped = useMemo(() => {
    const g = { todo: [], doing: [], done: [] };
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
            <button className="icon-btn ghost sm add" title="New domino" onClick={onNew}>
              <Plus size={15} />
            </button>
          </header>
          <div className="col-body">
            {grouped[col.key].map((d) => (
              <DominoCard
                key={d.id}
                d={d}
                hasKids={hasKids.has(d.id)}
                blockers={blockersFor(d)}
                flash={flash}
                onAct={onAct}
                onAddChild={onAddChild}
                onAssign={onAssign}
              />
            ))}
            {grouped[col.key].length === 0 && <div className="col-empty">Nothing here</div>}
          </div>
        </section>
      ))}
    </div>
  );
}

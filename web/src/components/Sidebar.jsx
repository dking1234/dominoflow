import { useMemo, useState } from 'react';
import { Search, Plus, Chevron, Bolt, Star } from './Icons.jsx';

// Group states into the three board lanes so dots/counts match the board.
const LANE = {
  locked: 'todo',
  standing: 'todo',
  tipping: 'doing',
  stalled: 'doing',
  blocked: 'doing',
  fallen: 'done',
};

export default function Sidebar({ dominoes, byId, next, focusId, onFocus, onLog, onNew, query, onQuery }) {
  const { roots, kids } = useMemo(() => {
    const kids = new Map();
    const roots = [];
    for (const d of dominoes) {
      if (d.parent_id && byId.has(d.parent_id)) {
        if (!kids.has(d.parent_id)) kids.set(d.parent_id, []);
        kids.get(d.parent_id).push(d);
      } else roots.push(d);
    }
    return { roots, kids };
  }, [dominoes, byId]);

  const descendants = (id) => {
    let n = 0;
    for (const k of kids.get(id) || []) n += 1 + descendants(k.id);
    return n;
  };

  return (
    <aside className="sidebar">
      <div className="search">
        <Search size={16} />
        <input placeholder="Search dominoes" value={query} onChange={(e) => onQuery(e.target.value)} />
      </div>

      {next.length > 0 && (
        <div className="side-sec">
          <div className="side-head">
            <Bolt size={13} /> Push next
          </div>
          <ul className="side-next">
            {next.slice(0, 4).map((n, i) => (
              <li key={n.id} className={i === 0 ? 'power' : ''}>
                <button className="side-next-title" onClick={() => onFocus(n.id)} title={n.reason}>
                  <span className="dot" style={{ background: 'var(--accent)' }} />
                  <span className="clip">{n.title}</span>
                  <span className="score">{n.score}</span>
                </button>
                <button className="mini" onClick={() => onLog(n.id).catch(() => {})} title="Log an execution">
                  +1
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="side-sec grow">
        <div className="side-head">
          <Star size={13} /> Workspace
        </div>
        <button className={`tree-row all ${!focusId ? 'on' : ''}`} onClick={() => onFocus(null)}>
          <span className="clip">All dominoes</span>
          <span className="count">{dominoes.length}</span>
        </button>
        <div className="tree-scroll">
          {roots.map((r) => (
            <TreeNode
              key={r.id}
              node={r}
              depth={0}
              kids={kids}
              count={descendants}
              focusId={focusId}
              onFocus={onFocus}
            />
          ))}
          {roots.length === 0 && <p className="muted small pad">No dominoes yet. Add your first one below.</p>}
        </div>
      </div>

      <button className="new-btn" onClick={onNew}>
        <Plus size={16} /> New domino
      </button>
    </aside>
  );
}

function TreeNode({ node, depth, kids, count, focusId, onFocus }) {
  const [open, setOpen] = useState(depth < 1);
  const children = kids.get(node.id) || [];
  const n = count(node.id);
  return (
    <>
      <div className={`tree-row ${focusId === node.id ? 'on' : ''}`} style={{ paddingLeft: 10 + depth * 14 }}>
        {children.length > 0 ? (
          <button className={`twisty ${open ? 'open' : ''}`} onClick={() => setOpen((o) => !o)}>
            <Chevron size={13} />
          </button>
        ) : (
          <span className="twisty-spacer" />
        )}
        <button className="tree-label" onClick={() => onFocus(node.id)}>
          <span className={`dot lane-${LANE[node.state]}`} />
          <span className="clip">{node.title}</span>
        </button>
        {n > 0 && <span className="count">{n}</span>}
      </div>
      {open && children.map((c) => <TreeNode key={c.id} node={c} depth={depth + 1} kids={kids} count={count} focusId={focusId} onFocus={onFocus} />)}
    </>
  );
}

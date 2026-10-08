import { useMemo, useState } from 'react';
import { Search, Plus, Chevron, ChevronDown, Folder, Archive, Trash } from './Icons.jsx';

const LANE = {
  locked: 'todo',
  standing: 'todo',
  tipping: 'doing',
  stalled: 'doing',
  blocked: 'doing',
  fallen: 'done',
};
const LEVELS = ['objective', 'project', 'task', 'action'];

export default function Sidebar({
  header,
  personal = false,
  dominoes,
  byId,
  focusId,
  onFocus,
  onNew,
  query,
  onQuery,
  scope,
  onScope,
  levelFilter,
  onLevelFilter,
  showFallen,
  onToggleFallen,
}) {
  const [openRecent, setOpenRecent] = useState(true);
  const [openCats, setOpenCats] = useState(true);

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

  const levelCounts = useMemo(() => {
    const c = { objective: 0, project: 0, task: 0, action: 0 };
    for (const d of dominoes) c[d.level] = (c[d.level] || 0) + 1;
    return c;
  }, [dominoes]);

  return (
    <aside className="sidebar">
      {header}

      {!personal && (
        <div className="scope-toggle" title="Everything in this workspace, or only what's yours">
          <button className={scope === 'team' ? 'on' : ''} onClick={() => onScope('team')}>Everyone</button>
          <button className={scope === 'personal' ? 'on' : ''} onClick={() => onScope('personal')}>Mine</button>
        </div>
      )}

      <div className="search">
        <Search size={16} />
        <input placeholder="Search task" value={query} onChange={(e) => onQuery(e.target.value)} />
        <kbd>⌘ S</kbd>
      </div>

      <div className="side-scroll">
        <div className="side-sec">
          <button className="side-head collapsible" onClick={() => setOpenRecent((o) => !o)}>
            <Chevron size={13} className={`caret ${openRecent ? 'open' : ''}`} /> Recent
          </button>
          {openRecent && (
            <>
              <button className={`tree-row all ${!focusId ? 'on' : ''}`} onClick={() => onFocus(null)}>
                <Folder size={15} />
                <span className="clip">All dominoes</span>
                <span className="count">{dominoes.length}</span>
              </button>
              {roots.map((r) => (
                <TreeNode key={r.id} node={r} depth={0} kids={kids} count={descendants} focusId={focusId} onFocus={onFocus} />
              ))}
              {roots.length === 0 && <p className="muted small pad">No dominoes yet. Add your first below.</p>}
            </>
          )}
        </div>

        <div className="side-sec">
          <button className="side-head collapsible" onClick={() => setOpenCats((o) => !o)}>
            <Chevron size={13} className={`caret ${openCats ? 'open' : ''}`} /> Categories
          </button>
          {openCats &&
            LEVELS.map((lvl) => (
              <button
                key={lvl}
                className={`tree-row cat ${levelFilter === lvl ? 'on' : ''}`}
                onClick={() => onLevelFilter(levelFilter === lvl ? null : lvl)}
              >
                <span className="hash" style={{ color: `var(--lvl-${lvl})` }}>#</span>
                <span className="clip cap">{lvl}</span>
                {levelCounts[lvl] > 0 && <span className={`count badge lvl-${lvl}`}>{levelCounts[lvl]}</span>}
              </button>
            ))}
        </div>

        <div className="side-sec foot-sec">
          <button className={`tree-row ${showFallen ? 'on' : ''}`} onClick={onToggleFallen} title="Show or hide fallen dominoes">
            <Archive size={15} />
            <span className="clip">{showFallen ? 'Hide fallen' : 'Archived (fallen)'}</span>
          </button>
          <button className="tree-row disabled" disabled title="Bulk delete (soon)">
            <Trash size={15} />
            <span className="clip">Delete dominoes</span>
          </button>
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
      <div className={`tree-row ${focusId === node.id ? 'on' : ''}`} style={{ paddingLeft: 8 + depth * 14 }}>
        {children.length > 0 ? (
          <button className={`twisty ${open ? 'open' : ''}`} onClick={() => setOpen((o) => !o)}>
            <Chevron size={12} />
          </button>
        ) : (
          <span className="twisty-spacer" />
        )}
        <button className="tree-label" onClick={() => onFocus(node.id)}>
          {depth === 0 ? <span className="hash">#</span> : <span className={`dot lane-${LANE[node.state]}`} />}
          <span className="clip">{node.title}</span>
        </button>
        {n > 0 && <span className={`count badge lane-${LANE[node.state]}`}>{n}</span>}
      </div>
      {open && children.map((c) => <TreeNode key={c.id} node={c} depth={depth + 1} kids={kids} count={count} focusId={focusId} onFocus={onFocus} />)}
    </>
  );
}

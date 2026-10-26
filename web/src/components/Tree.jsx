import { useEffect, useMemo, useState } from 'react';
import { prioOf } from '../priority.js';
import Avatar from './Avatar.jsx';
import { Plus, Check, Flag, ChevronDown, Folder, Comment, Paperclip, Filter, Close, Search } from './Icons.jsx';

const STATE = { locked: 'Waiting', standing: 'To do', tipping: 'In progress', fallen: 'Done', blocked: 'Blocked', stalled: 'Stalled' };
const PRIO = (d) => {
  const p = prioOf(d);
  return { k: p.key, l: p.label, n: p.n };
};
const COLS = [
  { key: 'title', label: 'Name' },
  { key: 'state', label: 'Status' },
  { key: 'who', label: 'Assignee' },
  { key: 'progress', label: 'Progress' },
  { key: 'exec', label: 'Steps' },
  { key: 'prio', label: 'Priority' },
  { key: 'due', label: 'Due' },
  { key: 'act', label: '' },
];
const ORDER = { locked: 0, standing: 1, stalled: 2, tipping: 3, blocked: 4, fallen: 5 };
const who = (d) => d.assignees?.[0] ?? (d.owner_name ? { name: d.owner_name, avatar: d.owner_avatar } : null);
const SORT = {
  title: (d) => d.title.toLowerCase(),
  state: (d) => (d.approval_requested_at ? 4.5 : ORDER[d.state] ?? 9),
  who: (d) => (who(d)?.name ?? '~').toLowerCase(),
  progress: (d) => d.progress ?? 0,
  exec: (d) => d.exec_done / Math.max(1, d.exec_required),
  prio: (d) => PRIO(d).n * 10 + d.impact,
  due: (d) => (d.due_at ? Date.parse(d.due_at) : Infinity),
};

// ---------------------------------------------------------------- filters
// Every facet's options come from the rows in the table, with counts.
const DAY = 864e5;
const STATUS_LABEL = { ...STATE, signoff: 'Sign-off', verify: 'To verify' };
const LEVEL_LABEL = { objective: 'Objective', project: 'Project', task: 'Task', action: 'Action' };
const DUE_LABEL = { overdue: 'Overdue', today: 'Today', week: 'Next 7 days', later: 'Later', none: 'No date' };
const statusOf = (d) => (d.approval_requested_at ? 'signoff' : d.pending_review ? 'verify' : d.state);
const peopleOf = (d) => (d.assignees?.length ? d.assignees.map((a) => [a.id, a.name]) : d.owner_id ? [[d.owner_id, d.owner_name ?? 'Owner']] : [['none', 'Nobody']]);
function dueOf(d) {
  if (!d.due_at) return 'none';
  const t = Date.parse(d.due_at);
  const now = Date.now();
  if (t < now && d.state !== 'fallen') return 'overdue';
  const end = new Date();
  end.setHours(23, 59, 59, 999);
  if (t <= end.getTime()) return 'today';
  return t <= now + 7 * DAY ? 'week' : 'later';
}
const FACETS = [
  { key: 'status', label: 'Status', values: (d) => [[statusOf(d), STATUS_LABEL[statusOf(d)] ?? statusOf(d)]] },
  { key: 'who', label: 'Assignee', values: peopleOf },
  { key: 'level', label: 'Type', values: (d) => [[d.level, LEVEL_LABEL[d.level] ?? d.level]] },
  { key: 'prio', label: 'Priority', values: (d) => [[PRIO(d).k, PRIO(d).l]] },
  { key: 'due', label: 'Due', values: (d) => [[dueOf(d), DUE_LABEL[dueOf(d)]]] },
  { key: 'team', label: 'Team', values: (d) => [[d.team_name ?? 'none', d.team_name ?? 'No team']] },
];
const FACET_ORDER = {
  status: ['locked', 'standing', 'tipping', 'stalled', 'blocked', 'signoff', 'verify', 'fallen'],
  level: ['objective', 'project', 'task', 'action'],
  prio: ['urgent', 'high', 'normal', 'low'],
  due: ['overdue', 'today', 'week', 'later', 'none'],
};
const FILTER_KEY = 'df.list.filters';
const loadFilters = () => {
  try {
    return JSON.parse(localStorage.getItem(FILTER_KEY)) ?? {};
  } catch {
    return {};
  }
};

/** A facet button with a checkbox menu of the values present in the table. */
function FacetMenu({ facet, options, selected, onChange }) {
  const [open, setOpen] = useState(false);
  const n = selected?.length ?? 0;
  return (
    <div className="facet">
      <button className={`facet-btn ${n ? 'on' : ''}`} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {facet.label}
        {n > 0 && <span className="facet-n">{n}</span>}
        <ChevronDown size={12} />
      </button>
      {open && (
        <>
          <div className="menu-backdrop" onClick={() => setOpen(false)} />
          <div className="facet-menu" role="menu">
            {options.map(([value, label, count]) => {
              const on = selected?.includes(value);
              return (
                <label key={value} className={`facet-opt ${on ? 'on' : ''}`}>
                  <input
                    type="checkbox"
                    checked={!!on}
                    onChange={() => onChange(on ? selected.filter((v) => v !== value) : [...(selected ?? []), value])}
                  />
                  {facet.key === 'status' && <span className={`state-dot s-${value === 'signoff' ? 'tipping' : value === 'verify' ? 'fallen' : value}`} />}
                  {facet.key === 'prio' && <span className={`prio-dot p-${value}`} />}
                  <span className="facet-label">{label}</span>
                  <span className="facet-count">{count}</span>
                </label>
              );
            })}
            {n > 0 && (
              <button className="facet-clear" onClick={() => onChange([])}>
                Clear {facet.label.toLowerCase()}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/**
 * List view as a table. Unsorted it keeps the plan's tree (folders expand and collapse);
 * sorting by a column flattens it. A row opens the file viewer.
 */
export default function Tree({ list, byId, fullById, edges, hasKids, flash, onAct, onAddChild, onAssign, onOpen, seqLabel }) {
  const [sort, setSort] = useState(null); // { key, dir }
  const [closed, setClosed] = useState(() => new Set());
  const [filters, setFilters] = useState(loadFilters); // { facetKey: [values] }
  const [q, setQ] = useState('');
  useEffect(() => {
    try {
      localStorage.setItem(FILTER_KEY, JSON.stringify(filters));
    } catch {}
  }, [filters]);

  // Options (with counts) for each facet, from the rows the table has.
  const options = useMemo(() => {
    const out = {};
    for (const f of FACETS) {
      const m = new Map();
      for (const d of list) for (const [v, l] of f.values(d)) m.set(v, [v, l, (m.get(v)?.[2] ?? 0) + 1]);
      const order = FACET_ORDER[f.key];
      out[f.key] = [...m.values()].sort((a, b) => (order ? order.indexOf(a[0]) - order.indexOf(b[0]) : a[1].localeCompare(b[1])));
    }
    return out;
  }, [list]);
  // Hide facets with a single value (nothing to choose), but keep any that are in use.
  const facets = FACETS.filter((f) => options[f.key].length > 1 || filters[f.key]?.length);
  const active = Object.entries(filters).filter(([k, v]) => v?.length && FACETS.some((f) => f.key === k));
  const query = q.trim().toLowerCase();
  const filtering = active.length > 0 || query.length > 0;
  const matches = useMemo(() => {
    if (!filtering) return list;
    return list.filter(
      (d) =>
        active.every(([k, vals]) => FACETS.find((f) => f.key === k).values(d).some(([v]) => vals.includes(v))) &&
        (!query || d.title.toLowerCase().includes(query) || (d.description ?? '').toLowerCase().includes(query)),
    );
  }, [list, filtering, active, query]);

  const { roots, kids, waitsOn } = useMemo(() => {
    const kids = new Map();
    const roots = [];
    for (const d of list) {
      if (d.parent_id && byId.has(d.parent_id)) {
        if (!kids.has(d.parent_id)) kids.set(d.parent_id, []);
        kids.get(d.parent_id).push(d);
      } else roots.push(d);
    }
    const waitsOn = new Map();
    for (const e of edges) {
      if (!waitsOn.has(e.to_id)) waitsOn.set(e.to_id, []);
      waitsOn.get(e.to_id).push(e);
    }
    return { roots, kids, waitsOn };
  }, [list, byId, edges]);

  const rows = useMemo(() => {
    if (filtering && !sort) return matches.map((d) => ({ d, depth: 0 })); // plan order, flat
    if (sort) {
      const f = SORT[sort.key];
      return [...matches]
        .sort((a, b) => {
          const x = f(a);
          const y = f(b);
          return (x < y ? -1 : x > y ? 1 : 0) * sort.dir;
        })
        .map((d) => ({ d, depth: 0 }));
    }
    const out = [];
    const walk = (d, depth) => {
      out.push({ d, depth });
      if (!closed.has(d.id)) for (const k of kids.get(d.id) || []) walk(k, depth + 1);
    };
    roots.forEach((d) => walk(d, 0));
    return out;
  }, [sort, matches, filtering, roots, kids, closed]);

  const toggle = (id) =>
    setClosed((s) => {
      const n = new Set(s);
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });
  const sortBy = (key) => setSort((s) => (!s || s.key !== key ? { key, dir: 1 } : s.dir === 1 ? { key, dir: -1 } : null));

  const setFacet = (key, vals) => setFilters((f) => ({ ...f, [key]: vals }));
  const labelOf = (key, v) => options[key]?.find((o) => o[0] === v)?.[1] ?? v;

  return (
    <div className="list-wrap">
      <div className="filter-bar">
        <span className="filter-ico">
          <Filter size={14} />
        </span>
        <label className="filter-search">
          <Search size={13} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter rows…" aria-label="Filter rows by text" />
        </label>
        {facets.map((f) => (
          <FacetMenu key={f.key} facet={f} options={options[f.key]} selected={filters[f.key]} onChange={(v) => setFacet(f.key, v)} />
        ))}
        <span className="spacer" />
        <span className="muted small">{filtering ? `${matches.length} of ${list.length}` : `${list.length} rows`}</span>
      </div>
      {filtering && (
        <div className="filter-chips">
          {active.flatMap(([k, vals]) =>
            vals.map((v) => (
              <button key={`${k}:${v}`} className="fchip" onClick={() => setFacet(k, vals.filter((x) => x !== v))} title="Remove this filter">
                <span className="muted">{FACETS.find((f) => f.key === k).label}:</span> {labelOf(k, v)}
                <Close size={11} />
              </button>
            )),
          )}
          {query && (
            <button className="fchip" onClick={() => setQ('')}>
              <span className="muted">Text:</span> “{q.trim()}” <Close size={11} />
            </button>
          )}
          <button
            className="link-btn small"
            onClick={() => {
              setFilters({});
              setQ('');
            }}
          >
            Clear all
          </button>
        </div>
      )}
    <div className="table-wrap">
      <table className="dtable">
        <thead>
          <tr>
            {COLS.map((c) => (
              <th key={c.key} className={`c-${c.key}`} aria-sort={sort?.key === c.key ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
                {SORT[c.key] ? (
                  <button className="th-btn" onClick={() => sortBy(c.key)} title="Sort (click again to reverse, a third time for plan order)">
                    {c.label}
                    <span className={`sort-ind ${sort?.key === c.key ? (sort.dir === 1 ? 'asc' : 'desc') : ''}`}>
                      <ChevronDown size={12} />
                    </span>
                  </button>
                ) : (
                  c.label
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ d, depth }) => (
            <Row
              key={d.id}
              d={d}
              depth={depth}
              tree={!sort && !filtering}
              folder={hasKids.has(d.id)}
              open={!closed.has(d.id)}
              onToggle={() => toggle(d.id)}
              step={seqLabel?.get(d.id)}
              waits={waitsOn.get(d.id) || []}
              fullById={fullById}
              flash={flash}
              onAct={onAct}
              onAddChild={onAddChild}
              onAssign={onAssign}
              onOpen={onOpen}
            />
          ))}
        </tbody>
      </table>
      {rows.length === 0 && <p className="muted pad table-empty">No rows match these filters.</p>}
      {sort && (
        <button className="link-btn small" onClick={() => setSort(null)}>
          Back to plan order
        </button>
      )}
    </div>
    </div>
  );
}

function Row({ d, depth, tree, folder, open, onToggle, step, waits, fullById, flash, onAct, onAddChild, onAssign, onOpen }) {
  const run = (path, body) => onAct(`/dominoes/${d.id}${path}`, body).catch(() => {});
  const fx = flash.fell.has(d.id) ? 'fx-fall' : flash.unlocked.has(d.id) ? 'fx-unlock' : '';
  const blockers = waits
    .map((e) => ({ e, from: fullById.get(e.from_id) }))
    .filter(({ e, from }) => from && from.state !== 'fallen' && !(e.type === 'partial' && from.progress >= e.threshold));
  const due = d.due_at ? new Date(d.due_at) : null;
  const overdue = due && d.state !== 'fallen' && due < new Date();
  const pct = Math.round((d.progress ?? 0) * 100);
  const p = who(d);
  const prio = PRIO(d);
  const workable = !folder && !d.approval_requested_at && ['standing', 'tipping', 'stalled'].includes(d.state);
  const open_ = (e) => !e.target.closest('button, a, input, select') && onOpen?.(d.id, e.currentTarget.getBoundingClientRect());

  return (
    <tr className={`s-${d.state} ${fx}`} onClick={open_} onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && open_(e)} tabIndex={0}>
      <td className="c-title">
        <div className="name" style={{ paddingLeft: tree ? depth * 14 : 0 }}>
          {tree && folder ? (
            <button className={`twisty ${open ? 'open' : ''}`} onClick={onToggle} title={open ? 'Collapse' : 'Expand'}>
              <ChevronDown size={13} />
            </button>
          ) : (
            <span className="twisty-gap" />
          )}
          <span className="ftype">{folder ? <Folder size={11} /> : null}.{d.level}</span>
          {step && <span className="step-chip">{step}</span>}
          <span className="name-text">
            <span className="t-line">
              <span className="t">{d.title}</span>
              <span className="muted small talk">
          {d.comment_count > 0 && (
            <>
              <Comment size={12} /> {d.comment_count}
            </>
          )}
          {d.attachment_count > 0 && (
            <>
              <Paperclip size={12} /> {d.attachment_count}
            </>
          )}
        </span>
            </span>
            {blockers.length > 0 && <span className="muted small waits-on">waits on {blockers.map(({ from }) => from.title).join(', ')}</span>}
          </span>
        </div>
      </td>
      <td className="c-state">
        <span className="st">
          <span className={`state-dot s-${d.state}`} />
          {d.approval_requested_at ? 'Sign-off' : d.pending_review ? 'To verify' : STATE[d.state]}
        </span>
      </td>
      <td className="c-who">
        {p ? (
          <button className="who-btn" onClick={() => onAssign && d.state !== 'fallen' && onAssign(d)} disabled={!onAssign || d.state === 'fallen'} title={onAssign ? 'Assign' : p.name}>
            <Avatar name={p.name} src={p.avatar} size={22} />
            <span className="clip">{p.name}</span>
            {d.assignees?.length > 1 && <span className="muted small">+{d.assignees.length - 1}</span>}
          </button>
        ) : (
          <span className="muted">—</span>
        )}
      </td>
      <td className="c-progress">
        <span className="tbar">
          <span style={{ width: `${pct}%` }} />
        </span>
        <span className="muted small">{pct}%</span>
      </td>
      <td className="c-exec">{folder ? <span className="muted">—</span> : `${d.exec_done}/${d.exec_required}`}</td>
      <td className="c-prio">
        <span className={`prio p-${prio.k}`}>{prio.l}</span>
      </td>
      <td className={`c-due ${overdue ? 'overdue' : ''}`}>{due ? due.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : <span className="muted">—</span>}</td>
      <td className="c-act">
        <div className="acts">
          {workable && (
            <button className="chip-btn primary" onClick={() => run('/executions', {})} title="Log execution">
              <Check size={13} /> +1
            </button>
          )}
          {d.state === 'blocked' && (
            <button className="chip-btn" onClick={() => run('/unblock')}>
              Unblock
            </button>
          )}
          {d.state === 'fallen' && d.pending_review && (
            <button className="chip-btn" onClick={() => run('/verify')}>
              <Flag size={13} /> Verify
            </button>
          )}
          {folder && d.state !== 'fallen' && (
            <button className="icon-btn ghost sm" title="Add inside" onClick={() => onAddChild(d.id)}>
              <Plus size={14} />
            </button>
          )}
        </div>
      </td>
    </tr>
  );
}

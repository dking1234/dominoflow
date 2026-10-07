import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { api, auth } from './api.js';
import AuthScreen from './components/AuthScreen.jsx';
import Rail from './components/Rail.jsx';
import Sidebar from './components/Sidebar.jsx';
import BoardView from './components/BoardView.jsx';
import Tree from './components/Tree.jsx';
import RightPanel from './components/RightPanel.jsx';
import CreateModal from './components/CreateModal.jsx';
import AiPlanner from './components/AiPlanner.jsx';
import AssignModal from './components/AssignModal.jsx';
import TeamView from './components/TeamView.jsx';
import Avatar from './components/Avatar.jsx';
import { Columns, List as ListIcon, Filter, Bolt } from './components/Icons.jsx';

export default function App() {
  const [user, setUser] = useState(null);
  const [checking, setChecking] = useState(Boolean(auth.token));

  useEffect(() => {
    if (!auth.token) return;
    api('/auth/me')
      .then((r) => setUser(r.user))
      .catch(() => auth.set(null))
      .finally(() => setChecking(false));
  }, []);

  if (checking) return <div className="splash">Loading…</div>;
  if (!user) return <AuthScreen onAuth={(token, u) => (auth.set(token), setUser(u))} />;
  return <Board user={user} onLogout={() => (auth.set(null), setUser(null))} />;
}

function Board({ user, onLogout }) {
  const [dominoes, setDominoes] = useState([]);
  const [edges, setEdges] = useState([]);
  const [next, setNext] = useState([]);
  const [rewards, setRewards] = useState(null);
  const [events, setEvents] = useState([]);
  const [users, setUsers] = useState([]);
  const [alerts, setAlerts] = useState([]);
  const [teams, setTeams] = useState([]);
  const [warnings, setWarnings] = useState([]);
  const [assignFor, setAssignFor] = useState(null);
  const [aiOpen, setAiOpen] = useState(false);
  const [rpTab, setRpTab] = useState('activity');
  const [scanning, setScanning] = useState(false);
  const [flash, setFlash] = useState({ fell: new Set(), unlocked: new Set() });
  const [toast, setToast] = useState(null);

  const [view, setView] = useState('board');
  const [query, setQuery] = useState('');
  const [focusId, setFocusId] = useState(null);
  const [hideFallen, setHideFallen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [addUnder, setAddUnder] = useState(null);
  const toastTimer = useRef();

  const notify = useCallback((text, kind = 'info') => {
    clearTimeout(toastTimer.current);
    setToast({ text, kind });
    toastTimer.current = setTimeout(() => setToast(null), 3500);
  }, []);

  const refresh = useCallback(async () => {
    const [d, e, n, r, ev, u, rk] = await Promise.all([
      api('/dominoes'),
      api('/edges'),
      api('/me/next'),
      api('/rewards/me'),
      api('/events?limit=25'),
      api('/users'),
      api('/risks').catch(() => ({ alerts: [] })),
    ]);
    setAlerts(rk.alerts);
    const [tm, wl] = await Promise.all([
      api('/teams').catch(() => ({ teams: [] })),
      api('/insights/workload').catch(() => ({ warnings: [] })),
    ]);
    setTeams(tm.teams);
    setWarnings(wl.warnings);
    setDominoes(d.dominoes);
    setEdges(e.edges);
    setNext(n.next);
    setRewards(r);
    setEvents(ev.events);
    setUsers(u.users);
  }, []);

  const highlight = useCallback((fell = [], unlocked = []) => {
    if (!fell.length && !unlocked.length) return;
    setFlash({ fell: new Set(fell), unlocked: new Set(unlocked) });
    setTimeout(() => setFlash({ fell: new Set(), unlocked: new Set() }), 2200);
  }, []);

  useEffect(() => {
    refresh().catch((err) => notify(err.message, 'error'));
    const socket = io({ auth: { token: auth.token } });
    socket.on('board.changed', (p) => {
      highlight(p.fell, p.unlocked);
      refresh().catch(() => {});
    });
    return () => socket.disconnect();
  }, [refresh, highlight, notify]);

  const act = useCallback(
    async (path, body, method = 'POST') => {
      try {
        const out = await api(path, { method, body });
        if (out?.fell?.length || out?.unlocked?.length) {
          highlight(out.fell, out.unlocked);
          const pts = (out.credits || []).filter((c) => c.userId === user.id).reduce((s, c) => s + c.points, 0);
          const parts = [];
          if (out.fell.length) parts.push(`${out.fell.length} fell`);
          if (out.unlocked.length) parts.push(`${out.unlocked.length} unlocked`);
          if (pts) parts.push(`${pts > 0 ? '+' : ''}${pts} pts`);
          notify(`Cascade: ${parts.join(' · ')}`, 'success');
        }
        await refresh();
        return out;
      } catch (err) {
        notify(err.message, 'error');
        throw err;
      }
    },
    [highlight, notify, refresh, user.id],
  );

  const byId = useMemo(() => new Map(dominoes.map((d) => [d.id, d])), [dominoes]);

  const { hasKids, kids } = useMemo(() => {
    const kids = new Map();
    for (const d of dominoes) {
      if (d.parent_id && byId.has(d.parent_id)) {
        if (!kids.has(d.parent_id)) kids.set(d.parent_id, []);
        kids.get(d.parent_id).push(d);
      }
    }
    return { hasKids: new Set(kids.keys()), kids };
  }, [dominoes, byId]);

  const subtree = useMemo(() => {
    if (!focusId || !byId.has(focusId)) return null;
    const set = new Set([focusId]);
    const walk = (id) => {
      for (const k of kids.get(id) || []) {
        set.add(k.id);
        walk(k.id);
      }
    };
    walk(focusId);
    return set;
  }, [focusId, byId, kids]);

  const q = query.trim().toLowerCase();
  const list = useMemo(
    () =>
      dominoes.filter((d) => {
        if (hideFallen && d.state === 'fallen') return false;
        if (subtree && !subtree.has(d.id)) return false;
        if (q && !d.title.toLowerCase().includes(q)) return false;
        return true;
      }),
    [dominoes, hideFallen, subtree, q],
  );
  const listById = useMemo(() => new Map(list.map((d) => [d.id, d])), [list]);

  const counts = useMemo(() => {
    const c = { standing: 0, doing: 0, fallen: 0 };
    for (const d of list) {
      if (d.state === 'fallen') c.fallen++;
      else if (['tipping', 'stalled', 'blocked'].includes(d.state)) c.doing++;
      else c.standing++;
    }
    return c;
  }, [list]);

  const focusNode = focusId ? byId.get(focusId) : null;
  const crumbs = useMemo(() => {
    const path = [];
    let cur = focusNode;
    while (cur) {
      path.unshift(cur);
      cur = cur.parent_id ? byId.get(cur.parent_id) : null;
    }
    return path;
  }, [focusNode, byId]);

  const scanRisks = async () => {
    setScanning(true);
    try {
      const r = await api('/risks/scan', { method: 'POST' });
      setAlerts(r.alerts);
      notify(r.raised.length ? `${r.raised.length} new risk${r.raised.length === 1 ? '' : 's'} found` : 'No new risks', r.raised.length ? 'error' : 'success');
      await refresh();
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      setScanning(false);
    }
  };

  const openCreate = (parent = null) => {
    setAddUnder(parent);
    setCreateOpen(true);
  };

  return (
    <div className="shell">
      <Rail
        view={view}
        onView={setView}
        onLogout={onLogout}
        onPlan={() => setAiOpen(true)}
        riskCount={alerts.length}
        onRisks={() => setRpTab('risks')}
      />

      <Sidebar
        dominoes={dominoes}
        byId={byId}
        next={next}
        focusId={focusId}
        onFocus={setFocusId}
        onLog={(id) => act(`/dominoes/${id}/executions`, {})}
        onNew={() => openCreate(null)}
        query={query}
        onQuery={setQuery}
      />

      {view === 'team' ? (
        <main className="main">
          <header className="topbar">
            <div className="topbar-title">
              <h1>Team</h1>
              <div className="crumbs">
                <span className="muted small">People, teams, invites and who is carrying the most.</span>
              </div>
            </div>
            <div className="topbar-right">
              <Avatar name={user.name} size={30} title={user.name} />
            </div>
          </header>
          <div className="main-scroll">
            <TeamView me={user} users={users} teams={teams} warnings={warnings} onChanged={refresh} notify={notify} />
          </div>
        </main>
      ) : (
      <main className="main">
        <header className="topbar">
          <div className="topbar-title">
            <h1>{focusNode ? focusNode.title : 'All dominoes'}</h1>
            <div className="crumbs">
              {focusNode ? (
                crumbs.map((c, i) => (
                  <span key={c.id}>
                    {i > 0 && <span className="sep">›</span>}
                    <button className="crumb" onClick={() => setFocusId(c.id)}>
                      {c.title}
                    </button>
                  </span>
                ))
              ) : (
                <span className="muted small">Push the domino that knocks down the most.</span>
              )}
            </div>
          </div>
          <div className="topbar-right">
            <div className="legend">
              <span className="legend-chip"><span className="dot lane-todo" /> {counts.standing} standing</span>
              <span className="legend-chip"><span className="dot lane-doing" /> {counts.doing} in motion</span>
              <span className="legend-chip"><span className="dot lane-done" /> {counts.fallen} fallen</span>
            </div>
            <Avatar name={user.name} size={30} title={user.name} />
          </div>
        </header>

        <div className="toolbar">
          <div className="view-toggle">
            <button className={view === 'board' ? 'on' : ''} onClick={() => setView('board')}>
              <Columns size={15} /> Board
            </button>
            <button className={view === 'list' ? 'on' : ''} onClick={() => setView('list')}>
              <ListIcon size={15} /> List
            </button>
          </div>
          <div className="toolbar-right">
            <button className={`filter-btn ${hideFallen ? 'on' : ''}`} onClick={() => setHideFallen((h) => !h)}>
              <Filter size={14} /> {hideFallen ? 'Show fallen' : 'Hide fallen'}
            </button>
            <button className="ai-btn" onClick={() => setAiOpen(true)}>
              <Bolt size={14} /> Plan with AI
            </button>
          </div>
        </div>

        <div className="main-scroll">
          {list.length === 0 ? (
            <div className="empty">
              <p>{dominoes.length === 0 ? 'No dominoes yet.' : 'Nothing matches this view.'}</p>
              <p className="muted">
                {dominoes.length === 0
                  ? 'Start with an objective, then break it into projects and tasks.'
                  : 'Try clearing the search or filter.'}
              </p>
              <button className="chip-btn primary" onClick={() => openCreate(focusId)}>
                New domino
              </button>
            </div>
          ) : view === 'board' ? (
            <BoardView
              list={list}
              edges={edges}
              byId={byId}
              hasKids={hasKids}
              flash={flash}
              onAct={act}
              onAddChild={(id) => openCreate(id)}
              onNew={() => openCreate(focusId)}
              onAssign={setAssignFor}
            />
          ) : (
            <Tree
              list={list}
              byId={listById}
              fullById={byId}
              edges={edges}
              hasKids={hasKids}
              flash={flash}
              onAct={act}
              onAddChild={(id) => openCreate(id)}
              onAssign={setAssignFor}
            />
          )}
        </div>
      </main>
      )}

      <RightPanel
        events={events}
        rewards={rewards}
        dominoes={dominoes}
        edges={edges}
        byId={byId}
        onAdd={(body) => act('/edges', body)}
        onRemove={(id) => act(`/edges/${id}`, undefined, 'DELETE')}
        alerts={alerts}
        onFocus={setFocusId}
        onScan={scanRisks}
        scanning={scanning}
        tab={rpTab}
        onTab={setRpTab}
      />

      <AiPlanner
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        notify={notify}
        onCreated={(rootId) => {
          setAiOpen(false);
          refresh().catch(() => {});
          setFocusId(rootId);
        }}
      />

      {assignFor && (
        <AssignModal
          domino={assignFor}
          users={users}
          me={user}
          notify={notify}
          onClose={() => setAssignFor(null)}
          onSaved={() => refresh().catch(() => {})}
        />
      )}

      <CreateModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        dominoes={dominoes}
        users={users}
        teams={teams}
        parentId={addUnder}
        onClearParent={() => setAddUnder(null)}
        onCreate={(body) => act('/dominoes', body).then(() => { setAddUnder(null); setCreateOpen(false); })}
      />

      {toast && <div className={`toast ${toast.kind}`}>{toast.text}</div>}
    </div>
  );
}

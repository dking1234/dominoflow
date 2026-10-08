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
import ForecastStrip from './components/ForecastStrip.jsx';
import ForecastsView from './components/ForecastsView.jsx';
import ReplanModal from './components/ReplanModal.jsx';
import Avatar from './components/Avatar.jsx';
import FallCelebration from './components/FallCelebration.jsx';
import { Pencil, Lock, Star, Calendar, ChevronDown, Plus, Bell, Sparkle } from './components/Icons.jsx';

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
  const [replanFor, setReplanFor] = useState(null);
  const [critical, setCritical] = useState(() => new Set());
  const [showCritical, setShowCritical] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [flash, setFlash] = useState({ fell: new Set(), unlocked: new Set() });
  const [toast, setToast] = useState(null);
  const [celebrate, setCelebrate] = useState(null);
  const closeCelebrate = useCallback(() => setCelebrate(null), []);

  const [theme, setTheme] = useState(() => {
    try {
      return localStorage.getItem('df.theme') || 'dark';
    } catch {
      return 'dark';
    }
  });
  const [view, setView] = useState('board');
  const [query, setQuery] = useState('');
  const [focusId, setFocusId] = useState(null);
  const [hideFallen, setHideFallen] = useState(false);
  const [scope, setScope] = useState('team');
  const [levelFilter, setLevelFilter] = useState(null);
  const [privateOn, setPrivateOn] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);
  const [addUnder, setAddUnder] = useState(null);
  const [aiOpen, setAiOpen] = useState(false);
  const [rpOpen, setRpOpen] = useState(false);
  const [rpTab, setRpTab] = useState('activity');
  const [scanning, setScanning] = useState(false);
  const toastTimer = useRef();
  const byIdRef = useRef(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('df.theme', theme);
    } catch {
      /* storage unavailable */
    }
  }, [theme]);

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
    setDominoes(d.dominoes);
    setEdges(e.edges);
    setNext(n.next);
    setRewards(r);
    setEvents(ev.events);
    setUsers(u.users);
    const [tm, wl] = await Promise.all([
      api('/teams').catch(() => ({ teams: [] })),
      api('/insights/workload').catch(() => ({ warnings: [] })),
    ]);
    setTeams(tm.teams);
    setWarnings(wl.warnings);
    setRefreshKey((k) => k + 1);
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
          if (out.fell.length) {
            // A top-level domino (a whole plan) falling gets the full-screen finale.
            const plan = out.fell.map((id) => byIdRef.current?.get(id)).find((d) => d && !d.parent_id);
            setCelebrate({
              id: Date.now(),
              fell: out.fell.length,
              unlocked: out.unlocked?.length || 0,
              points: pts,
              title: byIdRef.current?.get(out.fell[0])?.title,
              finale: plan ? { title: plan.title } : null,
            });
          }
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
  byIdRef.current = byId;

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
  const mine = (d) => d.owner_id === user.id || d.owner_name === user.name;
  const list = useMemo(
    () =>
      dominoes.filter((d) => {
        if (hideFallen && d.state === 'fallen') return false;
        if (subtree && !subtree.has(d.id)) return false;
        if (scope === 'personal' && !mine(d)) return false;
        if (levelFilter && d.level !== levelFilter) return false;
        if (q && !d.title.toLowerCase().includes(q)) return false;
        return true;
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dominoes, hideFallen, subtree, scope, levelFilter, q],
  );
  const listById = useMemo(() => new Map(list.map((d) => [d.id, d])), [list]);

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

  const lastUpdate = events[0]?.created_at ? new Date(events[0].created_at) : null;
  const nextId = next[0]?.id ?? null;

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
  const openDrawer = (tab) => {
    setRpTab(tab);
    setRpOpen(true);
  };

  return (
    <div className="shell">
      <Rail
        view={view}
        onView={setView}
        onLogout={onLogout}
        onPlan={() => setAiOpen(true)}
        riskCount={alerts.length}
        onRisks={() => openDrawer('risks')}
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
      />

      <Sidebar
        dominoes={dominoes}
        byId={byId}
        focusId={focusId}
        onFocus={setFocusId}
        onNew={() => openCreate(null)}
        query={query}
        onQuery={setQuery}
        scope={scope}
        onScope={setScope}
        levelFilter={levelFilter}
        onLevelFilter={setLevelFilter}
        showFallen={!hideFallen}
        onToggleFallen={() => setHideFallen((h) => !h)}
      />

      <main className="main">
        <header className="topbar">
          <div className="crumbbar">
            <nav className="crumbs">
              <span className="muted">Projects</span>
              {crumbs.map((c) => (
                <span key={c.id}>
                  <span className="sep">›</span>
                  <button className="crumb" onClick={() => setFocusId(c.id)}>
                    {c.title}
                  </button>
                </span>
              ))}
            </nav>
            <span className="last-update">
              <span className="live-dot" />{' '}
              {lastUpdate
                ? `Last update ${lastUpdate.toLocaleString('en-US', { month: 'short', day: 'numeric' })} · ${lastUpdate.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}`
                : 'No activity yet'}
            </span>
          </div>

          <div className="titlebar">
            <div className="title-left">
              <h1>{view === 'team' ? 'Team' : view === 'forecasts' ? 'Forecasts' : focusNode ? focusNode.title : 'All dominoes'}</h1>
              <button className="icon-btn ghost" title="Rename (soon)" disabled>
                <Pencil size={15} />
              </button>
            </div>

            <div className="title-mid">
              <div className="avatar-stack">
                {users.slice(0, 5).map((u) => (
                  <Avatar key={u.id} name={u.name} size={28} />
                ))}
                {users.length > 5 && <span className="avatar more">+{users.length - 5}</span>}
              </div>
              <button className={`private ${privateOn ? 'on' : ''}`} onClick={() => setPrivateOn((p) => !p)} title="Visibility (demo)">
                <Lock size={13} /> Private
                <span className={`switch ${privateOn ? 'on' : ''}`}>
                  <span className="knob" />
                </span>
              </button>
            </div>

            <div className="title-right">
              <button className="icon-btn" title="Calendar (soon)" disabled>
                <Calendar size={16} />
              </button>
              <button className="board-dd" onClick={() => setView((v) => (v === 'board' ? 'list' : 'board'))} title="Switch view">
                {view === 'board' ? 'Board' : 'List'} <ChevronDown size={14} />
              </button>
              <button className={`icon-btn star ${hideFallen ? 'on' : ''}`} onClick={() => setHideFallen((h) => !h)} title={hideFallen ? 'Show fallen' : 'Hide fallen'}>
                <Star size={16} />
              </button>
              <button className="primary-btn" onClick={() => openCreate(focusId)}>
                <Plus size={15} /> New domino
              </button>
              <button className="icon-btn" onClick={() => openDrawer('activity')} title="Activity & risks">
                <Bell size={16} />
              </button>
            </div>
          </div>
        </header>

        <div className="main-scroll">
          {view === 'team' ? (
            <TeamView me={user} users={users} teams={teams} warnings={warnings} onChanged={refresh} notify={notify} />
          ) : view === 'forecasts' ? (
            <ForecastsView
              refreshKey={refreshKey}
              onOpen={(id) => {
                setFocusId(id);
                setView('board');
              }}
              onReplan={(id, title) => setReplanFor({ id, title })}
            />
          ) : (
          <>
          {focusNode && hasKids.has(focusNode.id) && (
            <ForecastStrip
              dominoId={focusNode.id}
              refreshKey={refreshKey}
              onReplan={(id) => setReplanFor({ id, title: byId.get(id)?.title })}
              showCritical={showCritical}
              onToggleCritical={() => setShowCritical((v) => !v)}
              onCritical={setCritical}
            />
          )}
          {list.length === 0 ? (
            <div className="empty">
              <p>{dominoes.length === 0 ? 'No dominoes yet.' : 'Nothing matches this view.'}</p>
              <p className="muted">
                {dominoes.length === 0
                  ? 'Start with an objective, then break it into projects and tasks — or plan one with AI.'
                  : 'Try clearing the search, category or scope filter.'}
              </p>
              <div className="row" style={{ justifyContent: 'center' }}>
                <button className="primary-btn" onClick={() => openCreate(focusId)}>
                  <Plus size={15} /> New domino
                </button>
                <button className="chip-btn" onClick={() => setAiOpen(true)}>
                  <Sparkle size={14} /> Plan with AI
                </button>
              </div>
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
              nextId={nextId}
              onAssign={setAssignFor}
              critical={showCritical && focusNode ? critical : null}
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
          </>
          )}
        </div>
      </main>

      <button className="fab" onClick={() => setAiOpen(true)} title="Plan with AI">
        <Sparkle size={22} />
      </button>

      <RightPanel
        open={rpOpen}
        onClose={() => setRpOpen(false)}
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
        onReplan={(id) => setReplanFor({ id, title: byId.get(id)?.title })}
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

      {replanFor && (
        <ReplanModal
          rootId={replanFor.id}
          title={replanFor.title}
          notify={notify}
          onClose={() => setReplanFor(null)}
          onApplied={() => refresh().catch(() => {})}
        />
      )}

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

      <FallCelebration data={celebrate} onClose={closeCelebrate} />

      {toast && <div className={`toast ${toast.kind}`}>{toast.text}</div>}
    </div>
  );
}

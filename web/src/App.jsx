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
import WorkspaceSwitcher from './components/WorkspaceSwitcher.jsx';
import MoveMenu from './components/MoveMenu.jsx';
import InviteBanner from './components/InviteBanner.jsx';
import DesktopUpdateBanner from './components/DesktopUpdateBanner.jsx';
import UpdateBar from './components/UpdateBar.jsx';
import SettingsView from './components/SettingsView.jsx';
import AnnouncementBar from './components/AnnouncementBar.jsx';
import GoalsView from './components/GoalsView.jsx';
import HelpView from './components/HelpView.jsx';
import TodayView from './components/TodayView.jsx';
import { RecapCard, NotesModal } from './components/Recap.jsx';
import AgentView from './components/AgentView.jsx';
import ReviewView from './components/ReviewView.jsx';
import FocusMode from './components/FocusMode.jsx';
import ScheduleModal from './components/ScheduleModal.jsx';
import DominoDetail from './components/DominoDetail.jsx';
import ProfileModal from './components/ProfileModal.jsx';
import Dashboard from './components/Dashboard.jsx';
import ChatPanel from './components/ChatPanel.jsx';
import ReportView from './components/ReportView.jsx';
import NotificationSettings from './components/NotificationSettings.jsx';
import { listenForOpen } from './push.js';
import { inSequence, sequence } from './sequence.js';
import { Pencil, Lock, Star, Calendar, ChevronDown, Plus, Bell, Sparkle, Users } from './components/Icons.jsx';

export default function App() {
  const [user, setUser] = useState(null);
  const [workspaces, setWorkspaces] = useState([]);
  const [checking, setChecking] = useState(Boolean(auth.token));

  useEffect(() => {
    if (!auth.token) return;
    api('/auth/me')
      .then((r) => {
        setUser(r.user);
        setWorkspaces(r.workspaces || []);
      })
      .catch(() => auth.set(null))
      .finally(() => setChecking(false));
  }, []);

  // Keep the account's time zone in step with this device (daily plans and habits roll over at local midnight).
  useEffect(() => {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (user && tz && user.timezone && user.timezone !== tz) {
      api('/auth/me', { method: 'PATCH', body: { timezone: tz } })
        .then((r) => setUser((u) => ({ ...u, timezone: r.user.timezone })))
        .catch(() => {});
    }
  }, [user]);

  /** A sign-in, workspace switch or invite acceptance: swap the token and reload the board for that workspace. */
  const opened = useCallback((out) => {
    auth.set(out.token);
    setUser(out.user);
    if (out.workspaces) setWorkspaces(out.workspaces);
  }, []);

  if (checking) return <div className="splash">Loading…</div>;
  if (!user) return <AuthScreen onAuth={(token, u, ws) => opened({ token, user: u, workspaces: ws })} />;
  return (
    <Board
      key={user.workspace?.id ?? user.orgId}
      user={user}
      workspaces={workspaces}
      onOpened={opened}
      onProfileSaved={(patch) => setUser((u) => ({ ...u, ...patch }))}
      onLogout={() => {
        // End this device's session on the server too, not just in this browser.
        api('/account/logout', { method: 'POST' }).catch(() => {});
        setTimeout(() => (auth.set(null), setUser(null)), 50);
      }}
    />
  );
}

function Board({ user, workspaces, onOpened, onProfileSaved, onLogout }) {
  const personal = user.workspace?.kind === 'personal';
  // Guests (people outside the team) only see the plans shared with them; most tools are hidden.
  const guest = user.role === 'guest';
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
  const [agentCount, setAgentCount] = useState(0);
  const canLead = agentCount >= 0; // the server answers /agent only for admins and leads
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
  // A personal workspace opens on Today; team workspaces on the board.
  const [view, setView] = useState(personal ? 'today' : 'board');
  const [notifs, setNotifs] = useState({ notifications: [], unread: 0 });
  useEffect(() => {
    window.dfDesktop?.badge?.(notifs.unread);
  }, [notifs.unread]);
  const [focusFor, setFocusFor] = useState(null);
  const [scheduleFor, setScheduleFor] = useState(null);
  // The open file (domino viewer). Deep-linkable as #/d/<id>; `origin` is the card it opened from.
  const [detail, setDetail] = useState(() => {
    const m = /^#\/d\/([0-9a-f-]{36})$/.exec(window.location.hash);
    return m ? { id: m[1], origin: null } : null;
  });
  const detailId = detail?.id ?? null;
  const setHash = (id) => {
    try {
      window.history.replaceState(null, '', id ? `#/d/${id}` : window.location.pathname + window.location.search);
    } catch {}
  };
  const setDetailId = (id, origin = null) => {
    setDetail(id ? { id, origin } : null);
    setHash(id);
  };
  const [profileOpen, setProfileOpen] = useState(false);
  // Opening a task from a notification: a clicked browser notification, or a #/d/<id> link.
  useEffect(() => {
    const open = (id) => setDetail({ id, origin: null });
    const onHash = () => {
      const m = /^#\/d\/([0-9a-f-]{36})$/.exec(window.location.hash);
      if (m) open(m[1]);
    };
    window.addEventListener('hashchange', onHash);
    const stop = listenForOpen(open);
    return () => {
      window.removeEventListener('hashchange', onHash);
      stop();
    };
  }, []);
  const lastView = useRef('board'); // where the assistant page goes back to
  const [notifOpen, setNotifOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [focusId, setFocusId] = useState(null);
  const [hideFallen, setHideFallen] = useState(false);
  const [order, setOrderState] = useState(() => {
    try {
      return localStorage.getItem('df.order') === 'plan' ? 'plan' : 'next';
    } catch {
      return 'next';
    }
  });
  const setOrder = (o) => {
    setOrderState(o);
    try {
      localStorage.setItem('df.order', o);
    } catch {}
  };
  const [live, setLive] = useState(true);
  const [scope, setScope] = useState('team');
  const [levelFilter, setLevelFilter] = useState(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [notesFor, setNotesFor] = useState(undefined); // undefined = closed, null = no plan picked, id = that plan
  const [addUnder, setAddUnder] = useState(null);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiDraftId, setAiDraftId] = useState(null); // a plan draft opened from the chat
  const [planTick, setPlanTick] = useState(0);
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
  // A message left by the sign-in screen (welcome back, backup code used, …).
  useEffect(() => {
    try {
      const m = sessionStorage.getItem('df.flash');
      if (m) {
        sessionStorage.removeItem('df.flash');
        setTimeout(() => notify(m, 'info'), 600);
      }
    } catch {
      /* storage unavailable */
    }
  }, [notify]);

  const refresh = useCallback(async () => {
    const [d, e, n, r, ev, u, rk] = await Promise.all([
      api('/dominoes'),
      api('/edges'),
      api('/me/next'),
      api('/rewards/me'),
      api('/events?limit=25').catch(() => ({ events: [] })), // closed to guests
      api('/users'),
      api('/risks').catch(() => ({ alerts: [] })),
    ]);
    setAlerts(rk.alerts);
    // Everything (board lanes, list, sidebar) shows work in sequence order, never shuffled.
    setDominoes(inSequence(d.dominoes, sequence(d.dominoes, e.edges).index));
    setEdges(e.edges);
    setNext(n.next);
    setRewards(r);
    setEvents(ev.events);
    setUsers(u.users);
    const [tm, wl, nt, ag] = await Promise.all([
      api('/teams').catch(() => ({ teams: [] })),
      api('/insights/workload').catch(() => ({ warnings: [] })),
      api('/notifications').catch(() => ({ notifications: [], unread: 0 })),
      api('/agent').catch(() => null), // admins and leads only
    ]);
    setAgentCount(ag ? ag.proposals.filter((p) => p.status === 'proposed').length : -1);
    setNotifs(nt);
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
    // A function, so a reconnect always uses the newest token (after a password change or sign-out-everywhere).
    const socket = io({ auth: (cb) => cb({ token: auth.token }) });
    let connectedOnce = false;
    socket.on('connect', () => {
      setLive(true);
      // Catch up on anything that changed while the connection was down.
      if (connectedOnce) {
        refresh().catch(() => {});
        window.dispatchEvent(new Event('df:reconnected'));
      }
      connectedOnce = true;
    });
    socket.on('disconnect', () => setLive(false));
    socket.on('connect_error', (err) => {
      setLive(false);
      if (err?.message === 'unauthorized') onLogout();
    });
    socket.on('board.changed', (p) => {
      highlight(p.fell, p.unlocked);
      refresh().catch(() => {});
    });
    // Reminders: in-app toast + inbox, and a system notification when the tab is in the background.
    socket.on('notification', (n) => {
      if (n.org_id !== user.orgId) return;
      setNotifs((x) => ({ notifications: [n, ...x.notifications].slice(0, 40), unread: x.unread + 1 }));
      notify(n.title, 'info');
      try {
        // In the desktop app: a native notification (click opens the task) and the unread count on the taskbar icon.
        if (window.dfDesktop) {
          if (!document.hasFocus()) window.dfDesktop.notify({ title: n.title, body: n.body ?? '', dominoId: n.domino_id ?? null });
        } else if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
          new Notification(n.title, { body: n.body ?? 'DominoFlow', tag: `df-${n.id}` });
        }
      } catch {
        /* notifications unavailable */
      }
    });
    return () => socket.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refresh, highlight, notify, user.orgId]);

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
  const seqLabel = useMemo(() => sequence(dominoes, edges).label, [dominoes, edges]);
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
  // Mine = assigned to me, or I own it.
  const mine = (d) => d.assignees?.some((a) => a.id === user.id) || d.owner_id === user.id;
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
  const nextRank = useMemo(() => new Map(next.map((n, i) => [n.id, i])), [next]);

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

  const onAssign = personal ? undefined : setAssignFor; // nobody to assign to in a personal workspace
  const openOnBoard = (id) => {
    setFocusId(byId.get(id)?.parent_id ?? id);
    setView('board');
  };
  const tools = {
    notes: (id) => setNotesFor(id ?? null),
    open: (id, origin) => setDetailId(id, origin),
    focus: (d) => setFocusFor({ ...d, parent_title: d.parent_id ? byId.get(d.parent_id)?.title : null }),
    schedule: (d, kids) => setScheduleFor({ d, hasKids: kids }),
    pick: async (d) => {
      try {
        const t = await api('/today');
        const ids = t.picks.map((p) => p.id);
        if (ids.includes(d.id)) return notify('Already on today', 'info');
        if (ids.length >= 3) return notify('Today already has three. Remove one first.', 'error');
        await api('/today', { method: 'PUT', body: { dominoIds: [...ids, d.id] } });
        notify(`Added to today (${ids.length + 1}/3)`, 'success');
        setRefreshKey((k) => k + 1);
      } catch (err) {
        notify(err.message, 'error');
      }
    },
  };
  const readAll = async () => {
    await api('/notifications/read', { method: 'POST', body: {} }).catch(() => {});
    setNotifs((x) => ({ notifications: x.notifications.map((n) => ({ ...n, read_at: n.read_at ?? new Date().toISOString() })), unread: 0 }));
  };
  const saveSchedule = async (d, body) => {
    await act(`/dominoes/${d.id}`, body, 'PATCH');
    if (body.remindAt && 'Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {});
    }
    notify(body.recurrence ? 'Habit saved' : body.remindAt ? 'Reminder set' : 'Saved', 'success');
  };
  const isPlan = focusNode && !focusNode.parent_id;

  return (
    <div className="shell">
      <Rail
        user={user}
        chatOpen={view === 'chat'}
        onChat={() => {
          if (view === 'chat') return setView(lastView.current);
          lastView.current = view;
          setView('chat');
        }}
        onProfile={() => setProfileOpen(true)}
        personal={personal}
        view={view}
        onView={setView}
        onLogout={onLogout}
        onPlan={() => setAiOpen(true)}
        agentCount={canLead && !guest ? agentCount : null}
        guest={guest}
        riskCount={alerts.length}
        unread={notifs.unread}
        onRisks={() => openDrawer(notifs.unread ? 'inbox' : alerts.length ? 'risks' : 'inbox')}
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
      />

      <Sidebar
        header={<WorkspaceSwitcher user={user} workspaces={workspaces} onOpened={onOpened} notify={notify} />}
        personal={personal}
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
            <span className="last-update" title={live ? 'Live: changes from others appear instantly' : 'Reconnecting to the server…'}>
              <span className={`live-dot ${live ? '' : 'off'}`} />{' '}
              {!live && <b className="reconnecting">Reconnecting… </b>}
              {lastUpdate
                ? `Last update ${lastUpdate.toLocaleString('en-US', { month: 'short', day: 'numeric' })} · ${lastUpdate.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}`
                : 'No activity yet'}
            </span>
          </div>

          <div className="titlebar">
            <div className="title-left">
              <h1>{view === 'today' ? 'Today' : view === 'review' ? 'Weekly review' : view === 'team' && !personal ? 'Team' : view === 'forecasts' ? 'Forecasts' : view === 'reports' ? (personal ? 'Personal report' : 'Team report') : view === 'agent' ? 'Chief of staff' : view === 'chat' ? 'Assistant' : view === 'settings' ? 'Settings' : view === 'goals' ? 'Goals & portfolio' : view === 'help' ? 'Help' : focusNode ? focusNode.title : 'All dominoes'}</h1>
              {['board', 'list'].includes(view) && (
                <button className="icon-btn ghost" title="Rename (soon)" disabled>
                  <Pencil size={15} />
                </button>
              )}
            </div>

            <div className="title-mid">
              {personal ? (
                <span className="private on" title="Personal workspace: only you can see these dominoes">
                  <Lock size={13} /> Private · only you
                </span>
              ) : (
                <>
                  <div className="avatar-stack">
                    {users.slice(0, 5).map((u) => (
                      <Avatar key={u.id} name={u.name} src={u.avatar} size={28} />
                    ))}
                    {users.length > 5 && <span className="avatar more">+{users.length - 5}</span>}
                  </div>
                  <span className="private" title={`Everyone in ${user.workspace?.name ?? 'this workspace'} can see these dominoes`}>
                    <Users size={13} /> Shared · {users.length} {users.length === 1 ? 'member' : 'members'}
                  </span>
                </>
              )}
            </div>

            <div className="title-right">
              {isPlan && ['board', 'list'].includes(view) && (
                <MoveMenu
                  plan={focusNode}
                  user={user}
                  workspaces={workspaces}
                  notify={notify}
                  onMoved={() => {
                    setFocusId(null);
                    refresh().catch(() => {});
                    api('/workspaces').then((r) => onOpened({ token: auth.token, user, workspaces: r.workspaces })).catch(() => {});
                  }}
                />
              )}
              <button className="icon-btn" title="Calendar (soon)" disabled>
                <Calendar size={16} />
              </button>
              {['board', 'list'].includes(view) && (
                <>
                  <button className="board-dd" onClick={() => setView((v) => (v === 'board' ? 'list' : 'board'))} title="Switch view">
                    {view === 'board' ? 'Board' : 'List'} <ChevronDown size={14} />
                  </button>
                  {view === 'board' && (
                    <select className="board-dd order-select" value={order} onChange={(e) => setOrder(e.target.value)} title="What comes first in each column">
                      <option value="next">Next: deadline, then oldest</option>
                      <option value="plan">Plan order</option>
                    </select>
                  )}
                  <button className={`icon-btn star ${hideFallen ? 'on' : ''}`} onClick={() => setHideFallen((h) => !h)} title={hideFallen ? 'Show fallen' : 'Hide fallen'}>
                    <Star size={16} />
                  </button>
                </>
              )}
              <button className="primary-btn" onClick={() => openCreate(focusId)}>
                <Plus size={15} /> New domino
              </button>
              <button className="icon-btn" onClick={() => openDrawer('activity')} title="Activity & risks">
                <Bell size={16} />
              </button>
            </div>
          </div>
        </header>

        <InviteBanner user={user} onOpened={onOpened} notify={notify} />
        <DesktopUpdateBanner />
        <UpdateBar />
        <AnnouncementBar text={user.announcement} />
        <div className="main-scroll">
          {view === 'today' ? (
            <>
              {dominoes.length > 0 && (
                <Dashboard
                  list={scope === 'personal' ? dominoes.filter(mine) : dominoes}
                  hasKids={hasKids}
                  alerts={alerts}
                  users={users}
                  mine={scope === 'personal'}
                  onOpen={tools.open}
                />
              )}
              {!guest && <RecapCard personal={personal} refreshKey={refreshKey} onOpen={tools.open} onNotes={() => tools.notes(null)} />}
              <TodayView refreshKey={refreshKey} onAct={act} onFocusMode={tools.focus} onOpen={openOnBoard} notify={notify} />
            </>
          ) : view === 'review' ? (
            <ReviewView refreshKey={refreshKey} onOpen={openOnBoard} notify={notify} />
          ) : view === 'team' && !personal ? (
            <TeamView me={user} users={users} teams={teams} warnings={warnings} dominoes={dominoes} hasKids={hasKids} onOpen={tools.open} onChanged={refresh} notify={notify} />
          ) : view === 'chat' ? (
            <ChatPanel
              page
              me={user}
              byId={byId}
              hasKids={hasKids}
              onOpen={tools.open}
              onAct={act}
              onChanged={() => refresh().catch(() => {})}
              notify={notify}
              onClose={() => setView(lastView.current === 'chat' ? 'board' : lastView.current)}
              planTick={planTick}
              onPlan={(id) => {
                setAiDraftId(id);
                setAiOpen(true);
              }}
            />
          ) : view === 'agent' && canLead ? (
            <AgentView users={users} refreshKey={refreshKey} onOpen={tools.open} onChanged={refresh} notify={notify} />
          ) : view === 'help' ? (
            <HelpView user={user} personal={personal} onGo={setView} />
          ) : view === 'goals' && !guest ? (
            <GoalsView me={user} onOpen={tools.open} notify={notify} />
          ) : view === 'settings' ? (
            <SettingsView
              user={user}
              personal={personal}
              onProfile={() => setProfileOpen(true)}
              onNotifications={() => setNotifOpen(true)}
              onSaved={onProfileSaved}
              onOpened={onOpened}
              onTeam={() => setView('team')}
              onSignedOut={() => (auth.set(null), window.location.reload())}
              notify={notify}
            />
          ) : view === 'reports' ? (
            <ReportView key={user.orgId} teams={teams} onOpen={tools.open} notify={notify} personal={personal} />
          ) : view === 'forecasts' ? (
            <ForecastsView
              onReport={() => setView('reports')}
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
              nextRank={nextRank}
              order={order}
              onAssign={onAssign}
              critical={showCritical && focusNode ? critical : null}
              tools={tools}
              alerts={alerts}
              seqLabel={seqLabel}
            />
          ) : (
            <Tree
              seqLabel={seqLabel}
              list={list}
              byId={listById}
              fullById={byId}
              edges={edges}
              hasKids={hasKids}
              flash={flash}
              onAct={act}
              onAddChild={(id) => openCreate(id)}
              onAssign={onAssign}
              onOpen={setDetailId}
            />
          )}
          </>
          )}
        </div>
      </main>

      <button className={`fab ${view === 'chat' || guest ? 'hidden' : ''}`} onClick={() => setAiOpen(true)} title="Plan with AI">
        <Sparkle size={22} />
      </button>

      <RightPanel
        onSettings={() => {
          setRpOpen(false);
          setNotifOpen(true);
        }}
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
        notifications={notifs.notifications}
        unread={notifs.unread}
        onReadAll={readAll}
        onOpen={setDetailId}
      />

      {focusFor && <FocusMode domino={focusFor} onAct={act} onClose={() => setFocusFor(null)} notify={notify} />}
      {notifOpen && <NotificationSettings me={user} notify={notify} onClose={() => setNotifOpen(false)} />}
      {profileOpen && (
        <ProfileModal
          user={user}
          notify={notify}
          onNotifications={() => {
            setProfileOpen(false);
            setNotifOpen(true);
          }}
          onClose={() => setProfileOpen(false)}
          onSaved={(patch) => {
            onProfileSaved(patch);
            refresh().catch(() => {});
          }}
        />
      )}
      {detailId && (
        <DominoDetail
          id={detailId}
          origin={detail.origin}
          me={user}
          users={users}
          personal={personal}
          byId={byId}
          kids={kids}
          hasKids={hasKids}
          tools={tools}
          onAssign={onAssign}
          onAddChild={(id) => openCreate(id)}
          liveTick={refreshKey}
          onAct={act}
          onChanged={() => refresh().catch(() => {})}
          onNavigate={setHash}
          onClose={() => setDetailId(null)}
          notify={notify}
        />
      )}
      {scheduleFor && (
        <ScheduleModal
          domino={byId.get(scheduleFor.d.id) ?? scheduleFor.d}
          hasKids={scheduleFor.hasKids}
          onSave={(body) => saveSchedule(scheduleFor.d, body)}
          onClose={() => setScheduleFor(null)}
        />
      )}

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
        draftId={aiDraftId}
        onClose={() => {
          setAiOpen(false);
          setAiDraftId(null);
          setPlanTick((t) => t + 1);
        }}
        notify={notify}
        onCreated={(rootId) => {
          setAiOpen(false);
          setAiDraftId(null);
          setPlanTick((t) => t + 1);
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
        notify={notify}
        onTemplateUsed={(id) => {
          setCreateOpen(false);
          refresh().catch(() => {});
          setTimeout(() => tools.open(id), 300);
        }}
      />

      <NotesModal
        open={notesFor !== undefined}
        parentId={notesFor}
        plans={dominoes.filter((d) => !d.parent_id && d.state !== 'fallen')}
        users={users}
        me={user}
        notify={notify}
        onClose={() => setNotesFor(undefined)}
        onDone={(id) => {
          setNotesFor(undefined);
          refresh().catch(() => {});
          setTimeout(() => tools.open(id), 300);
        }}
      />

      <FallCelebration data={celebrate} onClose={closeCelebrate} />

      {toast && <div className={`toast ${toast.kind}`}>{toast.text}</div>}
    </div>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { api, auth } from './api.js';
import AuthScreen from './components/AuthScreen.jsx';
import Header from './components/Header.jsx';
import NextBest from './components/NextBest.jsx';
import CreateForm from './components/CreateForm.jsx';
import Tree from './components/Tree.jsx';
import EdgePanel from './components/EdgePanel.jsx';
import Feed from './components/Feed.jsx';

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
  const [flash, setFlash] = useState({ fell: new Set(), unlocked: new Set() });
  const [toast, setToast] = useState(null);
  const [addUnder, setAddUnder] = useState(null);
  const toastTimer = useRef();

  const notify = useCallback((text, kind = 'info') => {
    clearTimeout(toastTimer.current);
    setToast({ text, kind });
    toastTimer.current = setTimeout(() => setToast(null), 3500);
  }, []);

  const refresh = useCallback(async () => {
    const [d, e, n, r, ev, u] = await Promise.all([
      api('/dominoes'),
      api('/edges'),
      api('/me/next'),
      api('/rewards/me'),
      api('/events?limit=25'),
      api('/users'),
    ]);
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

  /** Run an action, then report what cascaded. */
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

  return (
    <div className="app">
      <Header user={user} rewards={rewards} onLogout={onLogout} />
      <main className="layout">
        <aside className="col left">
          <NextBest items={next} onLog={(id) => act(`/dominoes/${id}/executions`, {})} />
          <CreateForm
            dominoes={dominoes}
            users={users}
            parentId={addUnder}
            onClearParent={() => setAddUnder(null)}
            onCreate={(body) => act('/dominoes', body).then(() => setAddUnder(null))}
          />
        </aside>
        <section className="col center">
          <Tree
            dominoes={dominoes}
            edges={edges}
            byId={byId}
            flash={flash}
            onAct={act}
            onAddChild={(id) => setAddUnder(id)}
          />
        </section>
        <aside className="col right">
          <EdgePanel
            dominoes={dominoes}
            edges={edges}
            byId={byId}
            onAdd={(body) => act('/edges', body)}
            onRemove={(id) => act(`/edges/${id}`, undefined, 'DELETE')}
          />
          <Feed events={events} />
        </aside>
      </main>
      {toast && <div className={`toast ${toast.kind}`}>{toast.text}</div>}
    </div>
  );
}

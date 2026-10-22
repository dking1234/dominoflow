import { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, StyleSheet, ActivityIndicator, AppState } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { api, connectLive, loadSession, onUnauthorized, signOut } from './src/api';
import LoginScreen from './src/screens/LoginScreen';
import NextScreen from './src/screens/NextScreen';
import TodayScreen from './src/screens/TodayScreen';
import MeScreen from './src/screens/MeScreen';
import TeamScreen from './src/screens/TeamScreen';
import { InboxScreen, ActivityScreen } from './src/screens/FeedScreens';
import { colors } from './src/theme';
import Avatar from './src/components/Avatar';

const TABS = [
  { key: 'today', label: 'Today' },
  { key: 'next', label: 'Next' },
  { key: 'team', label: 'Team', teamOnly: true },
  { key: 'inbox', label: 'Inbox' },
  { key: 'activity', label: 'Activity' },
  { key: 'me', label: 'Me' },
];
// Live updates arrive over the socket; this slower poll is only a safety net while it is down.
const FALLBACK_POLL_MS = 30000;

export default function App() {
  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
        <Root />
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

function Root() {
  const [boot, setBoot] = useState({ loading: true, server: null });
  const [me, setMe] = useState(null);
  const [tab, setTab] = useState('today');
  const [tick, setTick] = useState(0);
  const [badge, setBadge] = useState(0);
  const [live, setLive] = useState(false);
  const [toast, setToast] = useState(null);
  const toastTimer = useRef();
  const bump = useCallback(() => setTick((t) => t + 1), []);

  const notify = useCallback((text, kind = 'info') => {
    clearTimeout(toastTimer.current);
    setToast({ text, kind });
    toastTimer.current = setTimeout(() => setToast(null), 3500);
  }, []);

  /** Toast for what a single action knocked down. */
  const onCascade = useCallback(
    (out) => {
      const pts = (out?.credits ?? []).filter((c) => c.userId === me?.id).reduce((s, c) => s + c.points, 0);
      const parts = [];
      if (out?.fell?.length) parts.push(`${out.fell.length} fell`);
      if (out?.unlocked?.length) parts.push(`${out.unlocked.length} unlocked`);
      if (pts) parts.push(`+${pts} pts`);
      if (parts.length) notify(`Cascade: ${parts.join(' · ')}`, 'success');
    },
    [me?.id, notify],
  );

  // Restore a saved session, and return to sign-in whenever the server rejects the token.
  useEffect(() => {
    onUnauthorized(() => {
      setMe(null);
      notify('Your session ended. Please sign in again.', 'error');
    });
    (async () => {
      const s = await loadSession();
      if (s.server && s.token) {
        try {
          setMe((await api('/auth/me')).user);
        } catch {
          /* token expired or server unreachable: show login */
        }
      }
      setBoot({ loading: false, server: s.server });
    })();
  }, [notify]);

  // Realtime: reconnect whenever the person or workspace changes.
  useEffect(() => {
    if (!me) return undefined;
    return connectLive({
      onChange: bump,
      onStatus: setLive,
      onNotification: (n) => {
        if (n.org_id && n.org_id !== me.orgId) return;
        notify(n.title, 'info');
        bump();
      },
    });
  }, [me, bump, notify]);

  // Refresh when the app returns to the foreground, and poll only while the live link is down.
  useEffect(() => {
    if (!me) return undefined;
    const sub = AppState.addEventListener('change', (s) => s === 'active' && bump());
    const timer = live ? null : setInterval(bump, FALLBACK_POLL_MS);
    return () => {
      sub.remove();
      if (timer) clearInterval(timer);
    };
  }, [me, live, bump]);

  useEffect(() => {
    if (!me) return;
    Promise.all([api('/risks'), api('/notifications')])
      .then(([r, n]) => setBadge(r.alerts.length + n.unread))
      .catch(() => {});
  }, [me, tick]);

  if (boot.loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.accent} />
      </View>
    );
  }
  if (!me) {
    return (
      <LoginScreen
        initialServer={boot.server}
        onSignedIn={(u, server) => {
          setBoot((b) => ({ ...b, server: server ?? b.server }));
          setTab('today');
          setMe(u);
        }}
      />
    );
  }

  const isTeam = me.workspace?.kind === 'team';
  return (
    <View style={{ flex: 1 }}>
      <View style={styles.header}>
        <Text style={styles.brand}>▚ DominoFlow</Text>
        <View style={styles.headRight}>
          <View style={[styles.liveDot, { backgroundColor: live ? colors.fallen : colors.tipping }]} />
          <Text style={styles.muted} numberOfLines={1}>
            {me.workspace?.name ?? me.name}
          </Text>
          <Pressable onPress={() => setTab('me')} hitSlop={8} accessibilityLabel="Your profile">
            <Avatar name={me.name} src={me.avatar} size={26} />
          </Pressable>
        </View>
      </View>
      <View style={{ flex: 1 }}>
        {tab === 'today' && <TodayScreen me={me} notify={notify} tick={tick} onCascade={onCascade} />}
        {tab === 'next' && <NextScreen me={me} notify={notify} tick={tick} />}
        {tab === 'team' && isTeam && <TeamScreen me={me} notify={notify} tick={tick} />}
        {tab === 'inbox' && <InboxScreen notify={notify} tick={tick} onCount={setBadge} />}
        {tab === 'activity' && <ActivityScreen notify={notify} tick={tick} />}
        {tab === 'me' && (
          <MeScreen
            me={me}
            live={live}
            notify={notify}
            tick={tick}
            onProfile={(patch) => setMe((u) => ({ ...u, ...patch }))}
            onSwitched={(u) => {
              setMe(u);
              if (u.workspace?.kind !== 'team') setTab((t) => (t === 'team' ? 'today' : t));
              bump();
            }}
            onSignOut={async () => {
              await signOut();
              setMe(null);
            }}
          />
        )}
      </View>
      {toast && (
        <View style={[styles.toast, toast.kind === 'error' && { borderColor: colors.blocked }, toast.kind === 'success' && { borderColor: colors.fallen }]}>
          <Text style={styles.toastText}>{toast.text}</Text>
        </View>
      )}
      <View style={styles.tabs}>
        {TABS.filter((t) => !t.teamOnly || isTeam).map((t) => (
          <Pressable key={t.key} style={styles.tab} onPress={() => setTab(t.key)} accessibilityRole="tab" accessibilityState={{ selected: tab === t.key }}>
            <Text style={[styles.tabText, tab === t.key && styles.tabOn]}>{t.label}</Text>
            {t.key === 'inbox' && badge > 0 && (
              <View style={styles.badge}>
                <Text style={styles.badgeText}>{badge > 9 ? '9+' : badge}</Text>
              </View>
            )}
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomColor: colors.line,
    borderBottomWidth: 1,
  },
  brand: { color: colors.accent, fontWeight: '800', fontSize: 17 },
  muted: { color: colors.muted, fontSize: 13, maxWidth: 180 },
  headRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  liveDot: { width: 8, height: 8, borderRadius: 4 },
  tabs: { flexDirection: 'row', borderTopColor: colors.line, borderTopWidth: 1, backgroundColor: colors.panel },
  tab: { flex: 1, alignItems: 'center', paddingVertical: 14, flexDirection: 'row', justifyContent: 'center', gap: 4 },
  tabText: { color: colors.muted, fontSize: 13, fontWeight: '600' },
  tabOn: { color: colors.accent },
  badge: { backgroundColor: colors.blocked, borderRadius: 9, minWidth: 18, paddingHorizontal: 5, alignItems: 'center' },
  badgeText: { color: '#fff', fontSize: 11, fontWeight: '700' },
  toast: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 64,
    backgroundColor: colors.panel,
    borderColor: colors.line,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
  },
  toastText: { color: colors.text, fontSize: 14 },
});

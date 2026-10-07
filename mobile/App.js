import { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, StyleSheet, ActivityIndicator, AppState } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { api, loadSession, signOut } from './src/api';
import LoginScreen from './src/screens/LoginScreen';
import NextScreen from './src/screens/NextScreen';
import { RisksScreen, ActivityScreen } from './src/screens/FeedScreens';
import { colors } from './src/theme';

const TABS = [
  { key: 'next', label: 'Next' },
  { key: 'risks', label: 'Risks' },
  { key: 'activity', label: 'Activity' },
  { key: 'me', label: 'Me' },
];
const POLL_MS = 20000;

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
  const [tab, setTab] = useState('next');
  const [tick, setTick] = useState(0);
  const [riskCount, setRiskCount] = useState(0);
  const [toast, setToast] = useState(null);
  const toastTimer = useRef();

  const notify = useCallback((text, kind = 'info') => {
    clearTimeout(toastTimer.current);
    setToast({ text, kind });
    toastTimer.current = setTimeout(() => setToast(null), 3500);
  }, []);

  // Restore a saved session.
  useEffect(() => {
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
  }, []);

  // Refresh every 20 s while open, and when the app comes back to the foreground.
  useEffect(() => {
    if (!me) return undefined;
    const timer = setInterval(() => setTick((t) => t + 1), POLL_MS);
    const sub = AppState.addEventListener('change', (s) => s === 'active' && setTick((t) => t + 1));
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [me]);

  useEffect(() => {
    if (me) api('/risks').then((r) => setRiskCount(r.alerts.length)).catch(() => {});
  }, [me, tick]);

  if (boot.loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.accent} />
      </View>
    );
  }
  if (!me) return <LoginScreen initialServer={boot.server} onSignedIn={setMe} />;

  return (
    <View style={{ flex: 1 }}>
      <View style={styles.header}>
        <Text style={styles.brand}>▚ DominoFlow</Text>
        <Text style={styles.muted}>{me.name}</Text>
      </View>
      <View style={{ flex: 1 }}>
        {tab === 'next' && <NextScreen me={me} notify={notify} tick={tick} />}
        {tab === 'risks' && <RisksScreen notify={notify} tick={tick} onCount={setRiskCount} />}
        {tab === 'activity' && <ActivityScreen notify={notify} tick={tick} />}
        {tab === 'me' && (
          <View style={styles.me}>
            <Text style={styles.meName}>{me.name}</Text>
            <Text style={styles.muted}>
              {me.email} · {me.role}
            </Text>
            <Text style={[styles.muted, { marginTop: 8 }]}>Server: {boot.server ?? 'saved on sign-in'}</Text>
            <Pressable
              style={styles.signOut}
              onPress={async () => {
                await signOut();
                setMe(null);
                setBoot((b) => ({ ...b, server: b.server }));
              }}
            >
              <Text style={styles.signOutText}>Sign out</Text>
            </Pressable>
          </View>
        )}
      </View>
      {toast && (
        <View style={[styles.toast, toast.kind === 'error' && { borderColor: colors.blocked }, toast.kind === 'success' && { borderColor: colors.fallen }]}>
          <Text style={styles.toastText}>{toast.text}</Text>
        </View>
      )}
      <View style={styles.tabs}>
        {TABS.map((t) => (
          <Pressable key={t.key} style={styles.tab} onPress={() => setTab(t.key)} accessibilityRole="tab" accessibilityState={{ selected: tab === t.key }}>
            <Text style={[styles.tabText, tab === t.key && styles.tabOn]}>{t.label}</Text>
            {t.key === 'risks' && riskCount > 0 && (
              <View style={styles.badge}>
                <Text style={styles.badgeText}>{riskCount > 9 ? '9+' : riskCount}</Text>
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
  muted: { color: colors.muted, fontSize: 13 },
  me: { padding: 20, gap: 2 },
  meName: { color: colors.text, fontSize: 22, fontWeight: '700' },
  signOut: { marginTop: 24, borderColor: colors.line, borderWidth: 1, borderRadius: 10, paddingVertical: 12, alignItems: 'center' },
  signOutText: { color: colors.text, fontSize: 15 },
  tabs: { flexDirection: 'row', borderTopColor: colors.line, borderTopWidth: 1, backgroundColor: colors.panel },
  tab: { flex: 1, alignItems: 'center', paddingVertical: 14, flexDirection: 'row', justifyContent: 'center', gap: 6 },
  tabText: { color: colors.muted, fontSize: 14, fontWeight: '600' },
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

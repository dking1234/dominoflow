import { useCallback, useEffect, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, RefreshControl, Pressable } from 'react-native';
import { api } from '../api';
import { colors, severityColor } from '../theme';

const KIND = { stalled: 'Stalled', drifting: 'Over estimate', overdue: 'Overdue' };
const VERB = {
  'domino.created': 'placed',
  'domino.started': 'started',
  'domino.execution': 'logged work on',
  'domino.fell': 'knocked down',
  'domino.blocked': 'blocked',
  'domino.unblocked': 'unblocked',
  'domino.reopened': 'reopened',
  'domino.verified': 'verified',
  'domino.assigned': 'assigned',
  'edge.created': 'chained into',
};
const SYSTEM = {
  'domino.unlocked': 'Unlocked',
  'domino.locked': 'Locked',
  'domino.stalled': 'Stalled',
  'risk.stalled': 'Risk · stalled:',
  'risk.drifting': 'Risk · over estimate:',
  'risk.overdue': 'Risk · overdue:',
  'risk.resolved': 'Risk cleared on',
};

function usePull(load, notify, tick) {
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => {
    load().catch((e) => notify(e.message, 'error'));
  }, [load, tick, notify]);
  const onRefresh = async () => {
    setRefreshing(true);
    await load().catch((e) => notify(e.message, 'error'));
    setRefreshing(false);
  };
  return <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} />;
}

/** Inbox: reminders and other notifications for me, then the open risks in this workspace. */
export function InboxScreen({ notify, tick, onCount }) {
  const [alerts, setAlerts] = useState([]);
  const [inbox, setInbox] = useState({ notifications: [], unread: 0 });
  const load = useCallback(async () => {
    const [r, n] = await Promise.all([api('/risks'), api('/notifications')]);
    setAlerts(r.alerts);
    setInbox(n);
    onCount?.(r.alerts.length + n.unread);
  }, [onCount]);
  const markRead = async () => {
    try {
      await api('/notifications/read', { method: 'POST', body: {} });
      await load();
    } catch (e) {
      notify(e.message, 'error');
    }
  };
  const refresh = usePull(load, notify, tick);
  const scan = async () => {
    try {
      const r = await api('/risks/scan', { method: 'POST' });
      setAlerts(r.alerts);
      onCount?.(r.alerts.length);
      notify(r.raised.length ? `${r.raised.length} new risk(s)` : 'No new risks', 'success');
    } catch (e) {
      notify(e.message, 'error');
    }
  };
  return (
    <ScrollView contentContainerStyle={styles.wrap} refreshControl={refresh}>
      <View style={styles.head}>
        <Text style={styles.h2}>{inbox.unread ? `${inbox.unread} unread` : 'Notifications'}</Text>
        {inbox.unread > 0 && (
          <Pressable onPress={markRead} style={styles.ghost}>
            <Text style={styles.ghostText}>Mark all read</Text>
          </Pressable>
        )}
      </View>
      {inbox.notifications.length === 0 && <Text style={styles.muted}>Reminders and alerts for you show up here.</Text>}
      {inbox.notifications.slice(0, 15).map((n) => (
        <View key={n.id} style={[styles.row, !n.read_at && styles.unread]}>
          <Text style={[styles.text, !n.read_at && { fontWeight: '700' }]}>{n.title}</Text>
          {!!n.body && <Text style={styles.muted}>{n.body}</Text>}
          <Text style={styles.muted}>{ago(n.created_at)}</Text>
        </View>
      ))}
      <View style={[styles.head, { marginTop: 14 }]}>
        <Text style={styles.h2}>{alerts.length ? `${alerts.length} open risks` : 'No open risks'}</Text>
        <Pressable onPress={scan} style={styles.ghost}>
          <Text style={styles.ghostText}>Scan now</Text>
        </Pressable>
      </View>
      {alerts.map((a) => (
        <View key={a.id} style={styles.card}>
          <View style={[styles.dot, { backgroundColor: severityColor[a.severity] }]} />
          <View style={{ flex: 1, gap: 3 }}>
            <Text style={styles.title}>
              <Text style={{ color: severityColor[a.severity], fontWeight: '700' }}>{KIND[a.kind]} </Text>
              {a.title}
            </Text>
            <Text style={styles.muted}>{a.message}</Text>
            {a.affected?.length > 0 && (
              <Text style={styles.muted}>Holding up: {a.affected.map((x) => x.title).join(', ')}</Text>
            )}
            {a.owner_name && <Text style={styles.muted}>Owner: {a.owner_name}</Text>}
          </View>
        </View>
      ))}
    </ScrollView>
  );
}

export function ActivityScreen({ notify, tick }) {
  const [events, setEvents] = useState([]);
  const load = useCallback(async () => setEvents((await api('/events?limit=40')).events), []);
  const refresh = usePull(load, notify, tick);
  const shown = events.filter((e) => e.type !== 'domino.progress');
  return (
    <ScrollView contentContainerStyle={styles.wrap} refreshControl={refresh}>
      {shown.map((e) => (
        <View key={e.id} style={styles.row}>
          <Text style={styles.text}>
            {SYSTEM[e.type] ?? (
              <>
                <Text style={{ fontWeight: '700' }}>{e.actor_name ?? 'Someone'}</Text> {VERB[e.type] ?? e.type}
              </>
            )}{' '}
            <Text style={{ fontWeight: '700' }}>{e.title ?? 'a domino'}</Text>
            {e.type === 'domino.execution' && e.payload ? ` (${e.payload.execDone}/${e.payload.execRequired})` : ''}
          </Text>
          <Text style={styles.muted}>{ago(e.created_at)}</Text>
        </View>
      ))}
      {shown.length === 0 && <Text style={styles.muted}>No activity yet.</Text>}
    </ScrollView>
  );
}

function ago(ts) {
  const s = Math.max(0, (Date.now() - new Date(ts).getTime()) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

const styles = StyleSheet.create({
  wrap: { padding: 16, gap: 10, paddingBottom: 32 },
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  h2: { color: colors.muted, fontSize: 12, fontWeight: '700', letterSpacing: 1, textTransform: 'uppercase' },
  ghost: { borderColor: colors.line, borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 6 },
  ghostText: { color: colors.text, fontSize: 13 },
  card: { flexDirection: 'row', gap: 10, backgroundColor: colors.card, borderColor: colors.line, borderWidth: 1, borderRadius: 12, padding: 12 },
  dot: { width: 9, height: 9, borderRadius: 5, marginTop: 5 },
  title: { color: colors.text, fontSize: 15, fontWeight: '600' },
  text: { color: colors.text, fontSize: 14, lineHeight: 20 },
  muted: { color: colors.muted, fontSize: 12 },
  row: { paddingVertical: 10, borderBottomColor: colors.line, borderBottomWidth: 1, gap: 2 },
  unread: { borderLeftColor: colors.accent, borderLeftWidth: 3, paddingLeft: 10 },
});

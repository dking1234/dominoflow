import { useCallback, useEffect, useState } from 'react';
import { View, Text, Pressable, StyleSheet, ScrollView, RefreshControl } from 'react-native';
import { api } from '../api';
import DominoTile from '../components/DominoTile';
import CardPerson from '../components/CardPerson';
import ExecSteps from '../components/ExecSteps';
import { colors, stateColor } from '../theme';

const ACTIVE = ['standing', 'tipping', 'stalled'];

/** Home: what to push next, and everything on my plate. */
export default function NextScreen({ me, notify, tick }) {
  const [next, setNext] = useState([]);
  const [mine, setMine] = useState([]);
  const [review, setReview] = useState([]);
  const [rewards, setRewards] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState(null);

  const load = useCallback(async () => {
    const [n, d, r] = await Promise.all([api('/me/next'), api('/dominoes'), api('/rewards/me')]);
    setNext(n.next);
    setRewards(r);
    setMine(
      d.dominoes
        .filter((x) => x.child_count === 0 && x.state !== 'fallen')
        .filter((x) => (x.assignees.length ? x.assignees.some((a) => a.id === me.id) : x.owner_id === me.id))
        // Deadline first (soonest first); without one, first in, first out.
        .sort((a, b) => (a.due_at ? Date.parse(a.due_at) : Infinity) - (b.due_at ? Date.parse(b.due_at) : Infinity) || Number(a.seq) - Number(b.seq)),
    );
    setReview(d.dominoes.filter((x) => x.state === 'fallen' && x.pending_review));
  }, [me.id]);

  useEffect(() => {
    load().catch((e) => notify(e.message, 'error'));
  }, [load, tick, notify]);

  const refresh = async () => {
    setRefreshing(true);
    await load().catch((e) => notify(e.message, 'error'));
    setRefreshing(false);
  };

  const act = async (id, path) => {
    setBusyId(id);
    try {
      const out = await api(`/dominoes/${id}${path}`, { method: 'POST', body: {} });
      const pts = (out?.credits ?? []).filter((c) => c.userId === me.id).reduce((s, c) => s + c.points, 0);
      const parts = [];
      if (out?.fell?.length) parts.push(`${out.fell.length} fell`);
      if (out?.unlocked?.length) parts.push(`${out.unlocked.length} unlocked`);
      if (pts) parts.push(`+${pts} pts`);
      if (parts.length) notify(`Cascade: ${parts.join(' · ')}`, 'success');
      await load();
    } catch (e) {
      notify(e.message, 'error');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={styles.wrap}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.accent} />}
    >
      {rewards && (
        <View style={styles.rewards}>
          <View>
            <Text style={styles.points}>{rewards.points}</Text>
            <Text style={styles.muted}>points · level {rewards.level}</Text>
          </View>
          <View style={{ alignItems: 'flex-end' }}>
            <Text style={styles.momentum}>×{rewards.momentum.toFixed(1)}</Text>
            <Text style={styles.muted}>{rewards.streak}-day streak</Text>
          </View>
        </View>
      )}

      <Text style={styles.h2}>Push next</Text>
      {next.length === 0 && <Text style={styles.muted}>Nothing standing for you right now.</Text>}
      {next.map((n, i) => (
        <View key={n.id} style={[styles.card, i === 0 && styles.power]}>
          <View style={{ flex: 1 }}>
            <Text style={styles.cardTitle}>{n.title}</Text>
            <Text style={styles.muted}>{n.reason}</Text>
          </View>
          <View style={{ alignItems: 'flex-end', gap: 6 }}>
            <Text style={styles.score}>{n.score}</Text>
            <Pressable style={styles.plus} onPress={() => act(n.id, '/executions')} disabled={busyId === n.id}>
              <Text style={styles.plusText}>{busyId === n.id ? '…' : '+1'}</Text>
            </Pressable>
          </View>
        </View>
      ))}

      <Text style={styles.h2}>My dominoes ({mine.length})</Text>
      {mine.length === 0 && <Text style={styles.muted}>Nothing assigned to you.</Text>}
      {mine.map((d) => {
        const due = d.due_at ? new Date(d.due_at) : null;
        const overdue = due && due < new Date();
        return (
          <View key={d.id} style={[styles.cardCol, { borderLeftColor: stateColor(d.state), borderLeftWidth: 3 }]}>
            <CardPerson d={d} />
            <View style={styles.cardRow}>
            <DominoTile top={d.exec_required} topDone={d.exec_done} bottom={d.impact} state={d.state} />
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={styles.cardTitle}>{d.title}</Text>
              <Text style={styles.muted}>
                {d.state} · {d.exec_done}/{d.exec_required}
                {due ? ` · due ${due.toLocaleDateString()}` : ''}
                {overdue ? ' · overdue' : ''}
              </Text>
              <View style={styles.progress}>
                <View style={[styles.progressFill, { width: `${Math.round(d.progress * 100)}%` }]} />
              </View>
            </View>
            <View style={{ gap: 6, alignItems: 'flex-end' }}>
              {ACTIVE.includes(d.state) && (
                <Pressable style={styles.plus} onPress={() => act(d.id, '/executions')} disabled={busyId === d.id}>
                  <Text style={styles.plusText}>{busyId === d.id ? '…' : '+1'}</Text>
                </Pressable>
              )}
              {d.state === 'standing' && (
                <Pressable style={styles.ghost} onPress={() => act(d.id, '/start')} disabled={busyId === d.id}>
                  <Text style={styles.ghostText}>Start</Text>
                </Pressable>
              )}
              {d.state === 'blocked' && (
                <Pressable style={styles.ghost} onPress={() => act(d.id, '/unblock')} disabled={busyId === d.id}>
                  <Text style={styles.ghostText}>Unblock</Text>
                </Pressable>
              )}
            </View>
            </View>
            <ExecSteps d={d} canWork={ACTIVE.includes(d.state) && !d.approval_requested_at} busy={busyId === d.id} onLog={() => act(d.id, '/executions')} />
          </View>
        );
      })}

      {review.length > 0 && <Text style={styles.h2}>Awaiting verification ({review.length})</Text>}
      {review.map((d) => (
        <View key={d.id} style={[styles.card, { borderLeftColor: colors.tipping, borderLeftWidth: 3 }]}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={styles.cardTitle}>{d.title}</Text>
            <Text style={styles.muted}>Fell · impact {d.impact} · points held until someone confirms</Text>
          </View>
          <Pressable style={styles.ghost} onPress={() => act(d.id, '/verify')} disabled={busyId === d.id}>
            <Text style={styles.ghostText}>{busyId === d.id ? '…' : 'Verify'}</Text>
          </Pressable>
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  wrap: { padding: 16, gap: 10, paddingBottom: 32 },
  rewards: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: colors.card,
    borderColor: colors.line,
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
  },
  points: { color: colors.text, fontSize: 28, fontWeight: '800' },
  momentum: { color: colors.accent, fontSize: 18, fontWeight: '700' },
  h2: { color: colors.muted, fontSize: 12, fontWeight: '700', letterSpacing: 1, textTransform: 'uppercase', marginTop: 12 },
  muted: { color: colors.muted, fontSize: 12 },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: colors.card,
    borderColor: colors.line,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
  },
  cardCol: { gap: 10, backgroundColor: colors.card, borderColor: colors.line, borderWidth: 1, borderRadius: 12, padding: 12 },
  cardRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  power: { borderColor: colors.accent },
  cardTitle: { color: colors.text, fontSize: 15, fontWeight: '600' },
  score: { color: colors.accent, fontWeight: '700' },
  plus: { backgroundColor: colors.accent, borderRadius: 10, paddingHorizontal: 16, paddingVertical: 10, minWidth: 52, alignItems: 'center' },
  plusText: { color: colors.accentInk, fontWeight: '800', fontSize: 15 },
  ghost: { borderColor: colors.line, borderWidth: 1, borderRadius: 9, paddingHorizontal: 12, paddingVertical: 7 },
  ghostText: { color: colors.text, fontSize: 13, fontWeight: '600' },
  progress: { height: 4, backgroundColor: colors.line, borderRadius: 3, overflow: 'hidden' },
  progressFill: { height: '100%', backgroundColor: colors.accent },
});

import { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text, Pressable, StyleSheet, ScrollView, RefreshControl } from 'react-native';
import { api } from '../api';
import Avatar from '../components/Avatar';
import { colors, stateColor } from '../theme';

const STATE = { locked: 'Waiting', standing: 'To do', tipping: 'In progress', stalled: 'Stalled', blocked: 'Blocked', fallen: 'Done' };
const due = (d) => (d.due_at ? Date.parse(d.due_at) : Infinity);

/** Team: everyone in the workspace and the tasks on each of them. */
export default function TeamScreen({ me, notify, tick }) {
  const [users, setUsers] = useState([]);
  const [dominoes, setDominoes] = useState([]);
  const [open, setOpen] = useState({});
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    const [u, d] = await Promise.all([api('/users'), api('/dominoes')]);
    setUsers(u.users);
    setDominoes(d.dominoes);
  }, []);
  useEffect(() => {
    load().catch((e) => notify(e.message, 'error'));
  }, [load, tick, notify]);

  const refresh = async () => {
    setRefreshing(true);
    await load().catch((e) => notify(e.message, 'error'));
    setRefreshing(false);
  };

  // Tasks assigned to each person, or owned by them when nobody is assigned. Plans roll up from steps.
  const work = useMemo(() => {
    const m = new Map();
    const add = (id, d) => (m.get(id) ?? m.set(id, []).get(id)).push(d);
    for (const d of dominoes) {
      if (d.child_count > 0) continue;
      if (d.assignees?.length) for (const a of d.assignees) add(a.id, d);
      else if (d.owner_id) add(d.owner_id, d);
    }
    return m;
  }, [dominoes]);

  return (
    <ScrollView contentContainerStyle={styles.wrap} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.accent} />}>
      <Text style={styles.h2}>People · {users.length}</Text>
      {users.map((u) => {
        const tasks = work.get(u.id) ?? [];
        const todo = tasks.filter((d) => d.state !== 'fallen').sort((a, b) => due(a) - due(b) || Number(a.seq) - Number(b.seq));
        const done = tasks.length - todo.length;
        const all = open[u.id];
        const shown = all ? todo : todo.slice(0, 4);
        return (
          <View key={u.id} style={styles.card}>
            <View style={styles.head}>
              <Avatar name={u.name} src={u.avatar} size={40} />
              <View style={{ flex: 1 }}>
                <Text style={styles.name}>
                  {u.name}
                  {u.id === me.id ? <Text style={styles.muted}> (you)</Text> : null}
                </Text>
                <Text style={styles.muted}>
                  {u.role} · {todo.length} open{done ? ` · ${done} done` : ''}
                </Text>
              </View>
            </View>
            {todo.length === 0 && <Text style={styles.muted}>No open tasks</Text>}
            {shown.map((d) => {
              const overdue = d.due_at && Date.parse(d.due_at) < Date.now();
              const st = d.approval_requested_at ? 'Sign-off' : STATE[d.state] ?? d.state;
              return (
                <View key={d.id} style={styles.task}>
                  <View style={[styles.pill, { borderColor: stateColor(d.state) }]}>
                    <Text style={[styles.pillText, { color: stateColor(d.state) }]}>{st}</Text>
                  </View>
                  <Text style={styles.taskTitle} numberOfLines={1}>
                    {d.title}
                  </Text>
                  {d.exec_required > 1 && (
                    <Text style={styles.muted}>
                      {d.exec_done}/{d.exec_required}
                    </Text>
                  )}
                  {d.due_at && (
                    <Text style={[styles.muted, overdue && { color: colors.blocked }]}>
                      {new Date(d.due_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                    </Text>
                  )}
                </View>
              );
            })}
            {todo.length > 4 && (
              <Pressable onPress={() => setOpen((o) => ({ ...o, [u.id]: !all }))} hitSlop={6}>
                <Text style={styles.more}>{all ? 'Show fewer' : `Show all ${todo.length}`}</Text>
              </Pressable>
            )}
          </View>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  wrap: { padding: 16, gap: 10, paddingBottom: 32 },
  h2: { color: colors.muted, fontSize: 12, fontWeight: '700', letterSpacing: 1, textTransform: 'uppercase' },
  muted: { color: colors.muted, fontSize: 12 },
  card: { backgroundColor: colors.card, borderColor: colors.line, borderWidth: 1, borderRadius: 12, padding: 12, gap: 6 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 4 },
  name: { color: colors.text, fontSize: 15, fontWeight: '700' },
  task: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.card2, borderRadius: 8, paddingHorizontal: 9, paddingVertical: 7 },
  taskTitle: { flex: 1, color: colors.text, fontSize: 13 },
  pill: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 7, paddingVertical: 1 },
  pillText: { fontSize: 10.5, fontWeight: '700' },
  more: { color: colors.muted, fontSize: 12, textDecorationLine: 'underline', paddingTop: 2 },
});

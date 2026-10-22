import { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, StyleSheet, ScrollView, RefreshControl, Modal, Vibration } from 'react-native';
import { api } from '../api';
import ExecSteps from '../components/ExecSteps';
import { colors, stateColor } from '../theme';

const MAX = 3;
const FOCUS_CHOICES = [15, 25, 50];

/** Today: up to three picks, suggestions to fill them, habits, and a focus timer. Mirrors the web Today view. */
export default function TodayScreen({ me, notify, tick, onCascade }) {
  const [t, setT] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(null);
  const [focus, setFocus] = useState(null); // { domino, minutes }

  const load = useCallback(async () => setT(await api('/today')), []);
  useEffect(() => {
    load().catch((e) => notify(e.message, 'error'));
  }, [load, tick, notify]);

  const refresh = async () => {
    setRefreshing(true);
    await load().catch((e) => notify(e.message, 'error'));
    setRefreshing(false);
  };

  const setPicks = async (ids) => {
    setBusy('picks');
    try {
      setT(await api('/today', { method: 'PUT', body: { dominoIds: ids } }));
    } catch (e) {
      notify(e.message, 'error');
    } finally {
      setBusy(null);
    }
  };

  const act = async (id, path) => {
    setBusy(id);
    try {
      const out = await api(`/dominoes/${id}${path}`, { method: 'POST', body: {} });
      onCascade(out);
      await load();
    } catch (e) {
      notify(e.message, 'error');
    } finally {
      setBusy(null);
    }
  };

  if (!t) return <View style={{ flex: 1 }} />;
  const pickIds = t.picks.map((d) => d.id);
  const full = pickIds.length >= MAX;
  const habitsDone = t.habits.filter((h) => h.doneNow).length;

  return (
    <>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={styles.wrap}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.accent} />}
      >
        <Text style={styles.kicker}>{new Date(`${t.day}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</Text>
        <View style={styles.headRow}>
          <Text style={styles.h1}>Pick up to three</Text>
          <View style={styles.ring}>
            <Text style={styles.ringText}>
              {t.done}/{Math.max(t.picks.length, MAX)}
            </Text>
          </View>
        </View>
        <View style={styles.stats}>
          <Stat value={`${t.done}/${t.picks.length}`} label="picks done" color={colors.accent} />
          <Stat value={`${habitsDone}/${t.habits.length}`} label="habits" color={colors.stalled} />
        </View>

        {Array.from({ length: MAX }, (_, i) => {
          const d = t.picks[i];
          if (!d) {
            return (
              <View key={`empty-${i}`} style={styles.slotEmpty}>
                <Text style={styles.muted}>{i + 1}. Pick from the suggestions below</Text>
              </View>
            );
          }
          const fallen = d.state === 'fallen';
          return (
            <View key={d.id} style={[styles.pickCol, { borderLeftColor: stateColor(d.state), borderLeftWidth: 3 }, fallen && { opacity: 0.6 }]}>
            <View style={styles.pickRow}>
              <View style={{ flex: 1, gap: 3 }}>
                <Text style={[styles.title, fallen && styles.struck]}>{d.title}</Text>
                <Text style={styles.muted}>
                  {d.parent_title ? `${d.parent_title} · ` : ''}
                  {d.exec_done}/{d.exec_required} · {d.state}
                </Text>
              </View>
              {!fallen && (
                <View style={styles.actions}>
                  <Pressable style={styles.ghost} onPress={() => setFocus({ domino: d, minutes: 25 })}>
                    <Text style={styles.ghostText}>Focus</Text>
                  </Pressable>
                  <Pressable style={styles.plus} onPress={() => act(d.id, '/executions')} disabled={busy === d.id}>
                    <Text style={styles.plusText}>{busy === d.id ? '…' : '+1'}</Text>
                  </Pressable>
                </View>
              )}
              <Pressable onPress={() => setPicks(pickIds.filter((x) => x !== d.id))} hitSlop={10} disabled={busy === 'picks'}>
                <Text style={styles.remove}>×</Text>
              </Pressable>
            </View>
            <ExecSteps d={d} canWork={['standing', 'tipping', 'stalled'].includes(d.state)} busy={busy === d.id} onLog={() => act(d.id, '/executions')} />
            </View>
          );
        })}

        {t.carryOver.length > 0 && (
          <>
            <Text style={styles.h2}>Carry over</Text>
            {t.carryOver.map((d) => (
              <PickRow key={d.id} d={d} note="picked earlier this week" disabled={full || busy === 'picks'} onAdd={() => setPicks([...pickIds, d.id])} />
            ))}
          </>
        )}

        <Text style={styles.h2}>Suggested</Text>
        {t.suggestions.length === 0 && <Text style={styles.muted}>Nothing standing right now.</Text>}
        {t.suggestions.map((d) => (
          <PickRow key={d.id} d={d} note={d.reason} disabled={full || busy === 'picks'} onAdd={() => setPicks([...pickIds, d.id])} />
        ))}

        <Text style={styles.h2}>Habits</Text>
        {t.habits.length === 0 && (
          <Text style={styles.muted}>No habits yet. On the web, create a domino and set Repeats to daily, weekdays or weekly.</Text>
        )}
        {t.habits.map((h) => (
          <View key={h.id} style={styles.card}>
            <Pressable
              style={[styles.check, h.doneNow && styles.checkOn]}
              onPress={() => !h.doneNow && act(h.id, '/executions')}
              disabled={h.doneNow || busy === h.id}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: h.doneNow }}
            >
              <Text style={styles.checkText}>{h.doneNow ? '✓' : ''}</Text>
            </Pressable>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={styles.title}>{h.title}</Text>
              <View style={styles.strip}>
                {h.history.map((p) => (
                  <View key={p.period} style={[styles.pip, p.done && styles.pipOn]} />
                ))}
              </View>
            </View>
            <View style={{ alignItems: 'flex-end' }}>
              <Text style={styles.streak}>{h.streak}</Text>
              <Text style={styles.muted}>{h.recurrence === 'weekly' ? 'wk' : 'day'} streak</Text>
            </View>
          </View>
        ))}
      </ScrollView>
      {focus && (
        <FocusTimer
          domino={focus.domino}
          onClose={() => setFocus(null)}
          onDone={async (minutes, completed) => {
            try {
              const r = await api('/focus-sessions', { method: 'POST', body: { dominoId: focus.domino.id, minutes, completed } });
              notify(`Focus logged · ${r.last24hMinutes} min in the last 24h`, 'success');
            } catch (e) {
              notify(e.message, 'error');
            }
            setFocus(null);
          }}
          onExecution={() => act(focus.domino.id, '/executions')}
        />
      )}
    </>
  );
}

function Stat({ value, label, color }) {
  return (
    <View style={[styles.stat, { borderLeftColor: color }]}>
      <Text style={[styles.statValue, { color }]}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

function PickRow({ d, note, disabled, onAdd }) {
  return (
    <View style={styles.card}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={styles.title}>{d.title}</Text>
        {!!note && <Text style={styles.muted}>{note}</Text>}
      </View>
      <Pressable style={[styles.ghost, disabled && { opacity: 0.4 }]} onPress={onAdd} disabled={disabled}>
        <Text style={styles.ghostText}>+ Today</Text>
      </Pressable>
    </View>
  );
}

/** A countdown that logs a focus session when it ends (or the minutes so far if stopped early). */
function FocusTimer({ domino, onClose, onDone, onExecution }) {
  const [minutes, setMinutes] = useState(25);
  const [startedAt, setStartedAt] = useState(null);
  const [now, setNow] = useState(Date.now());
  const finished = useRef(false);

  useEffect(() => {
    if (!startedAt) return undefined;
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [startedAt]);

  const total = minutes * 60;
  const elapsed = startedAt ? Math.min(total, Math.floor((now - startedAt) / 1000)) : 0;
  const left = total - elapsed;

  useEffect(() => {
    if (startedAt && left <= 0 && !finished.current) {
      finished.current = true;
      Vibration.vibrate([0, 300, 150, 300]);
      onDone(minutes, true);
    }
  }, [left, startedAt, minutes, onDone]);

  const mm = String(Math.floor(left / 60)).padStart(2, '0');
  const ss = String(left % 60).padStart(2, '0');

  return (
    <Modal visible animationType="fade" transparent onRequestClose={onClose}>
      <View style={styles.focusBg}>
        <Text style={styles.kicker}>FOCUS</Text>
        <Text style={styles.focusTitle}>{domino.title}</Text>
        <Text style={styles.clock}>
          {mm}:{ss}
        </Text>
        {!startedAt ? (
          <>
            <View style={styles.actions}>
              {FOCUS_CHOICES.map((m) => (
                <Pressable key={m} style={[styles.ghost, minutes === m && { borderColor: colors.accent }]} onPress={() => setMinutes(m)}>
                  <Text style={[styles.ghostText, minutes === m && { color: colors.accent }]}>{m} min</Text>
                </Pressable>
              ))}
            </View>
            <Pressable style={[styles.plus, styles.wide]} onPress={() => setStartedAt(Date.now())}>
              <Text style={styles.plusText}>Start</Text>
            </Pressable>
            <Pressable onPress={onClose} style={styles.textBtn}>
              <Text style={styles.muted}>Cancel</Text>
            </Pressable>
          </>
        ) : (
          <>
            <Pressable style={[styles.plus, styles.wide]} onPress={onExecution}>
              <Text style={styles.plusText}>Log +1 execution</Text>
            </Pressable>
            <Pressable
              style={styles.textBtn}
              onPress={() => {
                finished.current = true;
                const done = Math.floor(elapsed / 60);
                if (done >= 1) onDone(done, false);
                else onClose();
              }}
            >
              <Text style={styles.muted}>Stop{elapsed >= 60 ? ` and log ${Math.floor(elapsed / 60)} min` : ''}</Text>
            </Pressable>
          </>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  pickCol: { gap: 10, backgroundColor: colors.card, borderColor: colors.line, borderWidth: 1, borderRadius: 12, padding: 12 },
  pickRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  wrap: { padding: 16, gap: 10, paddingBottom: 32 },
  kicker: { color: colors.tipping, fontSize: 12, fontWeight: '700', letterSpacing: 1.2, textTransform: 'uppercase' },
  headRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  h1: { color: colors.text, fontSize: 22, fontWeight: '700' },
  ring: { width: 56, height: 56, borderRadius: 28, borderWidth: 4, borderColor: colors.line, alignItems: 'center', justifyContent: 'center' },
  ringText: { color: colors.text, fontWeight: '800' },
  stats: { flexDirection: 'row', gap: 10 },
  stat: { flex: 1, backgroundColor: colors.card, borderColor: colors.line, borderWidth: 1, borderLeftWidth: 3, borderRadius: 12, padding: 12 },
  statValue: { fontSize: 20, fontWeight: '800' },
  statLabel: { color: colors.muted, fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.6 },
  h2: { color: colors.muted, fontSize: 12, fontWeight: '700', letterSpacing: 1, textTransform: 'uppercase', marginTop: 12 },
  muted: { color: colors.muted, fontSize: 12 },
  slotEmpty: { borderColor: colors.line, borderWidth: 1, borderStyle: 'dashed', borderRadius: 12, padding: 16, alignItems: 'center' },
  card: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.card, borderColor: colors.line, borderWidth: 1, borderRadius: 12, padding: 12 },
  title: { color: colors.text, fontSize: 15, fontWeight: '600' },
  struck: { textDecorationLine: 'line-through' },
  actions: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  ghost: { borderColor: colors.line, borderWidth: 1, borderRadius: 9, paddingHorizontal: 12, paddingVertical: 8 },
  ghostText: { color: colors.text, fontSize: 13, fontWeight: '600' },
  plus: { backgroundColor: colors.accent, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 9, minWidth: 48, alignItems: 'center' },
  plusText: { color: colors.accentInk, fontWeight: '800', fontSize: 15 },
  remove: { color: colors.muted, fontSize: 22, paddingHorizontal: 2 },
  check: { width: 28, height: 28, borderRadius: 8, borderWidth: 2, borderColor: colors.line, alignItems: 'center', justifyContent: 'center' },
  checkOn: { backgroundColor: colors.fallen, borderColor: colors.fallen },
  checkText: { color: colors.bg, fontWeight: '900' },
  strip: { flexDirection: 'row', gap: 3 },
  pip: { width: 9, height: 9, borderRadius: 2, backgroundColor: colors.line },
  pipOn: { backgroundColor: colors.fallen },
  streak: { color: colors.tipping, fontSize: 18, fontWeight: '800' },
  focusBg: { flex: 1, backgroundColor: 'rgba(8,9,12,0.97)', alignItems: 'center', justifyContent: 'center', padding: 24, gap: 18 },
  focusTitle: { color: colors.text, fontSize: 20, fontWeight: '700', textAlign: 'center' },
  clock: { color: colors.text, fontSize: 64, fontWeight: '200', fontVariant: ['tabular-nums'] },
  wide: { alignSelf: 'stretch', paddingVertical: 14 },
  textBtn: { padding: 8 },
});

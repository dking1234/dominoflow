import { useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { colors } from '../theme';

const shortDate = (t) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** Each execution of a multi-execution domino: what it is, who did it and when, and what's next. */
export default function ExecSteps({ d, canWork, busy, onLog }) {
  const [all, setAll] = useState(false);
  const total = d.exec_required;
  if (!total || total < 2) return null;
  const done = Math.min(d.exec_done, total);
  const steps = d.exec_steps ?? [];
  const logs = d.executions ?? [];
  const rows = Array.from({ length: total }, (_, i) => {
    const log = i < done ? logs[i] : null;
    return { i, done: i < done, label: log?.note || steps[i] || `Execution ${i + 1}`, log };
  });
  const from = all ? 0 : Math.max(0, done - 2);
  const to = all ? total : Math.min(total, done + 3);

  return (
    <View style={styles.box}>
      <Text style={styles.head}>
        Executions · {done}/{total}
      </Text>
      {from > 0 && (
        <Pressable onPress={() => setAll(true)} hitSlop={6}>
          <Text style={styles.more}>✓ {from} earlier done</Text>
        </Pressable>
      )}
      {rows.slice(from, to).map((r) => {
        const isNext = r.i === done;
        return (
          <View key={r.i} style={[styles.row, isNext && styles.nextRow]}>
            <View style={[styles.check, r.done && styles.checkDone, isNext && styles.checkNext]}>
              <Text style={[styles.checkText, r.done && { color: '#fff' }, isNext && { color: colors.tipping }]}>{r.done ? '✓' : r.i + 1}</Text>
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[styles.label, r.done && styles.labelDone]} numberOfLines={1}>
                {r.label}
              </Text>
              {r.log && (
                <Text style={styles.meta}>
                  {[r.log.by, shortDate(r.log.at)].filter(Boolean).join(' · ')}
                </Text>
              )}
            </View>
            {isNext && canWork && (
              <Pressable style={styles.doneBtn} onPress={onLog} disabled={busy} hitSlop={6}>
                <Text style={styles.doneText}>{busy ? '…' : 'Done'}</Text>
              </Pressable>
            )}
          </View>
        );
      })}
      {to < total && (
        <Pressable onPress={() => setAll(true)} hitSlop={6}>
          <Text style={styles.more}>+{total - to} more</Text>
        </Pressable>
      )}
      {all && total > 5 && (
        <Pressable onPress={() => setAll(false)} hitSlop={6}>
          <Text style={styles.more}>Show less</Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { backgroundColor: colors.card2, borderColor: colors.line, borderWidth: 1, borderRadius: 10, padding: 8, gap: 2 },
  head: { color: colors.muted, fontSize: 11, fontWeight: '700', letterSpacing: 0.6, textTransform: 'uppercase', marginBottom: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4, paddingHorizontal: 4, borderRadius: 6 },
  nextRow: { backgroundColor: 'rgba(242,179,61,0.12)' },
  check: { width: 20, height: 20, borderRadius: 5, borderWidth: 1, borderColor: colors.line, alignItems: 'center', justifyContent: 'center' },
  checkDone: { backgroundColor: colors.fallen, borderColor: colors.fallen },
  checkNext: { borderColor: colors.tipping },
  checkText: { color: colors.muted, fontSize: 10, fontWeight: '700' },
  label: { color: colors.text, fontSize: 13 },
  labelDone: { color: colors.muted, textDecorationLine: 'line-through' },
  meta: { color: colors.muted, fontSize: 10.5 },
  doneBtn: { borderColor: colors.tipping, borderWidth: 1, borderRadius: 7, paddingHorizontal: 12, paddingVertical: 6 },
  doneText: { color: colors.tipping, fontWeight: '700', fontSize: 12 },
  more: { color: colors.muted, fontSize: 12, paddingVertical: 3, paddingHorizontal: 4 },
});

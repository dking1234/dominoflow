import { View, Text, StyleSheet } from 'react-native';
import { colors } from '../theme';

// Pip positions on a 3×3 grid for faces 1–6.
const FACES = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };

function Face({ count, filled = count }) {
  if (count > 6) {
    return (
      <View style={styles.face}>
        <Text style={styles.faceText}>
          {filled}/{count}
        </Text>
      </View>
    );
  }
  const cells = FACES[count] ?? [];
  return (
    <View style={[styles.face, styles.grid]}>
      {Array.from({ length: 9 }, (_, i) => {
        const order = cells.indexOf(i);
        return (
          <View key={i} style={styles.cell}>
            {order !== -1 && <View style={[styles.pip, order >= filled && styles.hollow]} />}
          </View>
        );
      })}
    </View>
  );
}

/** Top half = executions (filled = done), bottom half = impact. */
export default function DominoTile({ top, topDone, bottom, state }) {
  return (
    <View style={[styles.tile, state === 'locked' && { opacity: 0.45 }, state === 'fallen' && { transform: [{ rotate: '-12deg' }] }]}>
      <Face count={top} filled={topDone} />
      <View style={styles.bar} />
      <Face count={bottom} />
    </View>
  );
}

const styles = StyleSheet.create({
  tile: { width: 36, height: 68, backgroundColor: colors.tile, borderRadius: 7, padding: 3 },
  face: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', padding: 1 },
  cell: { width: '33.33%', height: '33.33%', alignItems: 'center', justifyContent: 'center' },
  pip: { width: 5, height: 5, borderRadius: 3, backgroundColor: colors.tileInk },
  hollow: { backgroundColor: 'transparent', borderWidth: 1, borderColor: 'rgba(0,0,0,0.35)' },
  bar: { height: 2, backgroundColor: 'rgba(0,0,0,0.25)', marginHorizontal: 3 },
  faceText: { fontSize: 10, color: colors.tileInk, fontWeight: '600' },
});

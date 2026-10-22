import { useState } from 'react';
import { View, Text, Image, StyleSheet } from 'react-native';
import { currentServer } from '../api';
import { colors } from '../theme';

const HUES = ['#4f8cff', '#f2b33d', '#34c37a', '#c084fc', '#ef5b5b', '#22d3ee', '#fb923c'];
const initials = (name = '?') =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('') || '?';
const hue = (name = '') => HUES[[...name].reduce((s, c) => s + c.charCodeAt(0), 0) % HUES.length];

/** A profile photo (served by the API), or coloured initials when there is none. */
export default function Avatar({ name, src, size = 32, ring = true }) {
  const [broken, setBroken] = useState(false);
  const box = { width: size, height: size, borderRadius: size / 2 };
  const uri = src && !broken ? (/^https?:/.test(src) ? src : `${currentServer()}${src}`) : null;
  return (
    <View style={[styles.base, box, ring && styles.ring, !uri && { backgroundColor: hue(name) }]}>
      {uri ? (
        <Image source={{ uri }} style={box} onError={() => setBroken(true)} accessibilityLabel={name} />
      ) : (
        <Text style={[styles.text, { fontSize: Math.max(9, size * 0.38) }]}>{initials(name)}</Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  base: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  ring: { borderWidth: 1.5, borderColor: colors.line },
  text: { color: '#fff', fontWeight: '700' },
});

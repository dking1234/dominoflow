import { useCallback, useEffect, useState } from 'react';
import { View, Text, Pressable, StyleSheet, ScrollView, RefreshControl, ActivityIndicator } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { api, currentServer, health, saveSession, uploadAvatar } from '../api';
import Avatar from '../components/Avatar';
import { registerPhone } from '../push';
import { colors } from '../theme';

/** Me: rewards, workspaces (switch between personal and team), connection status, sign out. */
export default function MeScreen({ me, live, notify, tick, onSwitched, onProfile, onSignOut }) {
  const [rewards, setRewards] = useState(null);
  const [workspaces, setWorkspaces] = useState([]);
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    const [r, w, h] = await Promise.all([api('/rewards/me'), api('/workspaces'), health()]);
    setRewards(r);
    setWorkspaces(w.workspaces);
    setStatus(h);
  }, []);
  useEffect(() => {
    load().catch((e) => notify(e.message, 'error'));
  }, [load, tick, notify]);

  const refresh = async () => {
    setRefreshing(true);
    await load().catch((e) => notify(e.message, 'error'));
    setRefreshing(false);
  };

  // Pick a photo, crop it square, shrink it to 256 px, upload it.
  const changePhoto = async () => {
    try {
      const pick = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], quality: 1 });
      if (pick.canceled || !pick.assets?.length) return;
      setBusy('photo');
      const ref = await ImageManipulator.manipulate(pick.assets[0].uri).resize({ width: 256, height: 256 }).renderAsync();
      const img = await ref.saveAsync({ format: SaveFormat.JPEG, compress: 0.85 });
      const avatar = await uploadAvatar(img.uri);
      onProfile({ avatar });
      notify('Photo updated', 'success');
    } catch (e) {
      notify(e.message || 'Could not use that photo', 'error');
    } finally {
      setBusy(null);
    }
  };

  const removePhoto = async () => {
    setBusy('photo');
    try {
      await api('/me/avatar', { method: 'DELETE' });
      onProfile({ avatar: null });
    } catch (e) {
      notify(e.message, 'error');
    } finally {
      setBusy(null);
    }
  };

  const switchTo = async (ws) => {
    if (ws.id === me.orgId) return;
    setBusy(ws.id);
    try {
      // A token belongs to one workspace, so switching hands back a new one.
      const r = await api(`/workspaces/${ws.id}/switch`, { method: 'POST' });
      await saveSession({ token: r.token });
      onSwitched(r.user);
      notify(`Switched to ${r.user.workspace?.name ?? ws.name}`, 'success');
    } catch (e) {
      notify(e.message, 'error');
    } finally {
      setBusy(null);
    }
  };

  return (
    <ScrollView
      contentContainerStyle={styles.wrap}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.accent} />}
    >
      <View style={styles.profile}>
        <Avatar name={me.name} src={me.avatar} size={72} />
        <View style={{ flex: 1, gap: 6 }}>
          <Text style={styles.name}>{me.name}</Text>
          <Text style={styles.muted}>
            {me.email} · {me.role}
          </Text>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Pressable style={styles.photoBtn} onPress={changePhoto} disabled={!!busy}>
              <Text style={styles.photoBtnText}>{busy === 'photo' ? 'Uploading…' : me.avatar ? 'Change photo' : 'Add photo'}</Text>
            </Pressable>
            {me.avatar && (
              <Pressable style={styles.photoGhost} onPress={removePhoto} disabled={!!busy}>
                <Text style={styles.muted}>Remove</Text>
              </Pressable>
            )}
          </View>
        </View>
      </View>

      {rewards && (
        <View style={styles.grid}>
          <Tile value={rewards.points} label={`points · level ${rewards.level}`} color={colors.fallen} />
          <Tile value={`${rewards.streak}d`} label={`streak · ×${rewards.momentum.toFixed(1)}`} color={colors.tipping} />
          <Tile value={rewards.falls} label="dominoes fallen" color={colors.standing} />
          <Tile value={rewards.pending ?? 0} label="points awaiting verify" color={colors.stalled} />
        </View>
      )}

      <Text style={styles.h2}>Notifications</Text>
      <View style={styles.card}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={styles.title}>Phone notifications</Text>
          <Text style={styles.muted}>Reminders, mentions, sign-offs and risks on this phone. Email and WhatsApp are set in DominoFlow on the web.</Text>
        </View>
        <Pressable
          style={styles.photoBtn}
          disabled={busy === 'push'}
          onPress={async () => {
            setBusy('push');
            try {
              await registerPhone();
              notify('Phone notifications on', 'success');
            } catch (e) {
              notify(e.message, 'error');
            } finally {
              setBusy(null);
            }
          }}
        >
          <Text style={styles.photoBtnText}>{busy === 'push' ? '…' : 'Turn on'}</Text>
        </Pressable>
      </View>

      <Text style={styles.h2}>Workspaces</Text>
      {workspaces.map((ws) => {
        const on = ws.id === me.orgId;
        return (
          <Pressable key={ws.id} style={[styles.card, on && { borderColor: colors.accent }]} onPress={() => switchTo(ws)} disabled={on || !!busy}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={styles.title}>{ws.name}</Text>
              <Text style={styles.muted}>
                {ws.kind === 'personal' ? 'Personal · only you' : `Team · ${ws.role} · ${ws.member_count} member${ws.member_count === 1 ? '' : 's'}`} ·{' '}
                {ws.open_dominoes} open
              </Text>
            </View>
            {busy === ws.id ? <ActivityIndicator color={colors.accent} /> : <Text style={on ? styles.current : styles.muted}>{on ? 'Current' : 'Open'}</Text>}
          </Pressable>
        );
      })}

      <Text style={styles.h2}>Connection</Text>
      <View style={styles.card}>
        <View style={{ flex: 1, gap: 4 }}>
          <Row label="Server" value={currentServer() ?? '—'} />
          <Row label="API" value={status ? (status.ok ? 'reachable' : status.error ?? 'problem') : 'checking…'} ok={status?.ok} />
          <Row label="Database" value={status?.db ? (status.db.ok ? `ok · ${status.db.latencyMs} ms` : status.db.error) : '—'} ok={status?.db?.ok} />
          <Row label="Live updates" value={live ? 'connected' : 'reconnecting…'} ok={live} />
        </View>
      </View>

      <Pressable style={styles.signOut} onPress={onSignOut}>
        <Text style={styles.signOutText}>Sign out</Text>
      </Pressable>
    </ScrollView>
  );
}

function Tile({ value, label, color }) {
  return (
    <View style={[styles.tile, { borderLeftColor: color }]}>
      <Text style={[styles.tileValue, { color }]}>{value}</Text>
      <Text style={styles.tileLabel}>{label}</Text>
    </View>
  );
}

function Row({ label, value, ok }) {
  return (
    <View style={styles.row}>
      <Text style={styles.muted}>{label}</Text>
      <Text style={[styles.value, ok === true && { color: colors.fallen }, ok === false && { color: colors.blocked }]} numberOfLines={2}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { padding: 20, gap: 10, paddingBottom: 40 },
  name: { color: colors.text, fontSize: 22, fontWeight: '700' },
  profile: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  photoBtn: { backgroundColor: colors.accent, borderRadius: 9, paddingHorizontal: 12, paddingVertical: 7 },
  photoBtnText: { color: colors.accentInk, fontWeight: '700', fontSize: 13 },
  photoGhost: { borderColor: colors.line, borderWidth: 1, borderRadius: 9, paddingHorizontal: 12, paddingVertical: 7 },
  muted: { color: colors.muted, fontSize: 12 },
  h2: { color: colors.muted, fontSize: 12, fontWeight: '700', letterSpacing: 1, textTransform: 'uppercase', marginTop: 14 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 8 },
  tile: { flexBasis: '47%', flexGrow: 1, backgroundColor: colors.card, borderColor: colors.line, borderWidth: 1, borderLeftWidth: 3, borderRadius: 12, padding: 12 },
  tileValue: { fontSize: 22, fontWeight: '800' },
  tileLabel: { color: colors.muted, fontSize: 11 },
  card: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.card, borderColor: colors.line, borderWidth: 1, borderRadius: 12, padding: 12 },
  title: { color: colors.text, fontSize: 15, fontWeight: '600' },
  current: { color: colors.accent, fontWeight: '700', fontSize: 12 },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  value: { color: colors.text, fontSize: 12, flexShrink: 1, textAlign: 'right' },
  signOut: { marginTop: 24, borderColor: colors.line, borderWidth: 1, borderRadius: 10, paddingVertical: 12, alignItems: 'center' },
  signOutText: { color: colors.text, fontSize: 15 },
});

import { useState } from 'react';
import { View, Text, TextInput, Pressable, StyleSheet, ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView } from 'react-native';
import { api, normalizeServer, saveSession } from '../api';
import DominoTile from '../components/DominoTile';
import { colors } from '../theme';

export default function LoginScreen({ initialServer, onSignedIn }) {
  const [server, setServer] = useState(initialServer || '');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function signIn() {
    setBusy(true);
    setError('');
    try {
      const base = normalizeServer(server);
      if (!base) throw new Error('Enter the address of the computer running DominoFlow.');
      const r = await api('/auth/login', { method: 'POST', body: { email: email.trim(), password }, server: base });
      await saveSession({ server: base, token: r.token });
      onSignedIn(r.user, base);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.wrap} keyboardShouldPersistTaps="handled">
        <View style={styles.brand}>
          <DominoTile top={2} topDone={2} bottom={5} state="standing" />
          <View>
            <Text style={styles.title}>DominoFlow</Text>
            <Text style={styles.muted}>Push the domino that knocks down the most.</Text>
          </View>
        </View>

        <Text style={styles.label}>Server</Text>
        <TextInput
          style={styles.input}
          value={server}
          onChangeText={setServer}
          placeholder="192.168.1.20"
          placeholderTextColor={colors.muted}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
        />
        <Text style={styles.hint}>
          The IP address of the computer running npm run dev (run ipconfig on Windows). Port 4000 is added for you.
        </Text>

        <Text style={styles.label}>Email</Text>
        <TextInput
          style={styles.input}
          value={email}
          onChangeText={setEmail}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="email-address"
          textContentType="username"
        />
        <Text style={styles.label}>Password</Text>
        <TextInput style={styles.input} value={password} onChangeText={setPassword} secureTextEntry textContentType="password" />

        {!!error && <Text style={styles.error}>{error}</Text>}
        <Pressable style={({ pressed }) => [styles.button, pressed && { opacity: 0.85 }]} onPress={signIn} disabled={busy}>
          {busy ? <ActivityIndicator color={colors.accentInk} /> : <Text style={styles.buttonText}>Sign in</Text>}
        </Pressable>
        <Text style={styles.hint}>New here? Ask your lead for an invite link and create your account on the web first.</Text>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  wrap: { padding: 24, paddingTop: 48, gap: 6 },
  brand: { flexDirection: 'row', gap: 14, alignItems: 'center', marginBottom: 28 },
  title: { color: colors.text, fontSize: 24, fontWeight: '700' },
  muted: { color: colors.muted },
  label: { color: colors.muted, fontSize: 12, marginTop: 12 },
  hint: { color: colors.muted, fontSize: 12, marginTop: 4 },
  input: {
    backgroundColor: colors.card2,
    borderColor: colors.line,
    borderWidth: 1,
    borderRadius: 10,
    color: colors.text,
    paddingHorizontal: 12,
    paddingVertical: 11,
    fontSize: 15,
  },
  error: { color: colors.blocked, marginTop: 12 },
  button: { backgroundColor: colors.accent, borderRadius: 12, paddingVertical: 14, alignItems: 'center', marginTop: 20 },
  buttonText: { color: colors.accentInk, fontWeight: '700', fontSize: 16 },
});

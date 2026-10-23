// Phone notifications: ask permission, get this phone's Expo push token, and register it with DominoFlow.
// Works in a development build (Expo Go on Android has no remote push since SDK 53).
import { Platform } from 'react-native';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { api } from './api';

// Show notifications while the app is open, too.
Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
});

export async function registerPhone() {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('default', { name: 'DominoFlow', importance: Notifications.AndroidImportance.HIGH });
  }
  const { status } = await Notifications.requestPermissionsAsync();
  if (status !== 'granted') throw new Error('Notifications are off for DominoFlow in the phone settings.');
  const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
  if (!projectId) {
    throw new Error('Phone notifications need an EAS project id: run "npx eas-cli init" in the mobile folder, then make a development build.');
  }
  let token;
  try {
    token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
  } catch (e) {
    throw new Error(`Couldn't get a push token (${e.message}). Use a development build of the app.`);
  }
  await api('/me/push', { method: 'POST', body: { kind: 'expo', endpoint: token, label: Constants.deviceName ?? Platform.OS } });
  return token;
}

/** Called when someone taps a DominoFlow notification. */
export function onNotificationTap(fn) {
  const sub = Notifications.addNotificationResponseReceivedListener((r) => fn(r.notification.request.content.data ?? {}));
  return () => sub.remove();
}

# DominoFlow mobile (Expo)

Phone companion for DominoFlow: what to push next, your dominoes with one-tap **+1**, risks and activity.

## Run it on your phone

1. Install **Expo Go** from the Play Store / App Store.
2. On the computer, keep the server running from the project root: `npm run dev`.
3. Find the computer's Wi-Fi IP address (Windows: `ipconfig`, look for *IPv4 Address*, e.g. `192.168.1.20`).
4. Allow port 4000 through Windows Firewall the first time (Windows asks when Node starts; choose *Private networks*).
5. In this folder:

   ```bash
   npm install
   npx expo start
   ```

6. Scan the QR code with Expo Go (Android) or the Camera app (iPhone). Phone and computer must be on the same Wi-Fi.
7. Sign in with the computer's IP as the server (port 4000 is added for you) and your DominoFlow email and password.

New users join through an invite link on the web first, then sign in here.

## Notes

- The app refreshes every 20 seconds and when you return to it; pull down to refresh at any time.
- Server address and sign-in token are kept in the phone's secure storage (`expo-secure-store`).
- Add packages with `npx expo install <name>` so versions match the Expo SDK.

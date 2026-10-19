# DominoFlow mobile (Expo)

Phone companion for DominoFlow:

- **Today**: pick up to three dominoes, tick off habits, run a focus timer that logs the session.
- **Next**: what to push next, your dominoes with one-tap **+1**, Start / Unblock, and anything awaiting verification.
- **Inbox**: reminders and notifications, plus open risks.
- **Activity**: what happened in the workspace.
- **Me**: points and streak, switch between your personal and team workspaces, connection status.

## Run it on your phone

1. Install **Expo Go** from the Play Store / App Store.
2. On the computer, keep the server running from the project root: `npm run dev`.
3. Find the computer's Wi-Fi IP address (Windows: `ipconfig`, look for *IPv4 Address*, e.g. `192.168.1.20`).
4. Allow port 4000 through Windows Firewall the first time (Windows asks when Node starts; choose *Private networks*).
5. In this folder:

   ```bash
   npm install                # also installs socket.io-client for live updates
   npx expo start
   ```

6. Scan the QR code with Expo Go (Android) or the Camera app (iPhone). Phone and computer must be on the same Wi-Fi.
7. Sign in with the computer's IP as the server (port 4000 is added for you) and your DominoFlow email and password.

New users join through an invite link on the web first, then sign in here.

## Notes

- Updates arrive live over the same socket.io connection the web app uses (the dot in the header is green while connected). If the link drops it polls every 30 seconds until it reconnects; pull down to refresh at any time.
- Can't connect? Run `npm run doctor` on the computer: it prints the exact server address to type here and checks the firewall.
- Server address and sign-in token are kept in the phone's secure storage (`expo-secure-store`).
- Add packages with `npx expo install <name>` so versions match the Expo SDK.

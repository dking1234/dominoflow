// The only bridge between the DominoFlow web page and the desktop: notifications, the unread badge,
// and the "change server" screen. Nothing else from Node is exposed to the page.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('dfDesktop', {
  version: process.versions.electron,
  appVersion: ipcRenderer.sendSync('df:app-version'),
  checkForUpdates: () => ipcRenderer.invoke('df:check-updates'),
  notify: (n) => ipcRenderer.send('df:notify', { title: String(n?.title ?? ''), body: String(n?.body ?? ''), dominoId: n?.dominoId ?? null }),
  badge: (count) => ipcRenderer.send('df:badge', Number(count) || 0),
  // Used by the setup screen.
  getServer: () => ipcRenderer.invoke('df:get-server'),
  connect: (url) => ipcRenderer.invoke('df:connect', String(url ?? '')),
});

// DominoFlow desktop: a window onto your DominoFlow server (the same app the team opens in a browser),
// plus native notifications, an unread badge, and a screen to choose which server to connect to.
const { app, BrowserWindow, Menu, Notification, dialog, ipcMain, nativeImage, net, shell } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const CONFIG = () => path.join(app.getPath('userData'), 'config.json');
const ICON = path.join(__dirname, 'build', 'icon.png');
let win = null;
let serverUrl = null;

// ---------------------------------------------------------------- settings

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}
/** Saved choice first, then DF_SERVER_URL, then the address baked into this build (server.json). */
function savedServer() {
  return readJson(CONFIG()).serverUrl || process.env.DF_SERVER_URL || readJson(path.join(__dirname, 'server.json')).serverUrl || '';
}
function saveSettings(patch) {
  const next = { ...readJson(CONFIG()), ...patch };
  fs.mkdirSync(path.dirname(CONFIG()), { recursive: true });
  fs.writeFileSync(CONFIG(), JSON.stringify(next, null, 2));
}

// ---------------------------------------------------------------- finding the server

/**
 * "192.168.1.20" → http://192.168.1.20 and http://192.168.1.20:4000.
 * "team.ngrok-free.app" (a domain name, no port) → https first, then http.
 */
function candidates(input) {
  let raw = String(input || '').trim().replace(/\/+$/, '');
  if (!raw) return [];
  const hadScheme = /^https?:\/\//i.test(raw);
  if (!hadScheme) raw = `http://${raw}`;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return [];
  }
  const p = u.pathname.replace(/\/+$/, '');
  const isLocal = /^(\d+\.){3}\d+$/.test(u.hostname) || u.hostname === 'localhost' || !u.hostname.includes('.');
  if (!hadScheme && !isLocal && !u.port) return [`https://${u.host}${p}`, `http://${u.host}${p}`];
  const list = [`${u.protocol}//${u.host}${p}`];
  if (!u.port && u.protocol === 'http:') list.push(`${u.protocol}//${u.hostname}:4000${p}`);
  return list;
}

// ngrok's free plan shows a "You are about to visit" page before HTML; this header skips it (the app only).
const NGROK = /(^|\.)ngrok(-free)?\.(app|dev|io)$/i;
const isNgrok = (url) => {
  try {
    return NGROK.test(new URL(url).hostname);
  } catch {
    return false;
  }
};
const extraHeaders = (url) => (isNgrok(url) ? { 'ngrok-skip-browser-warning': 'dominoflow' } : {});

async function probe(base) {
  const get = (p) => net.fetch(`${base}${p}`, { signal: AbortSignal.timeout(8000), cache: 'no-store', headers: extraHeaders(base) });
  let health;
  try {
    health = await get('/health');
  } catch (err) {
    return { ok: false, why: `nothing answered at ${base} (${err.cause?.code || err.message})` };
  }
  const body = await health.json().catch(() => null);
  if (isNgrok(base) && health.status >= 400 && !body) return { ok: false, why: `the ngrok tunnel ${base} is offline. On the server computer start it again (ngrok http 4000 ...)` };
  if (!body || !('ok' in body)) return { ok: false, why: `${base} answered, but it is not a DominoFlow server` };
  if (!body.ok) return { ok: false, why: `the server at ${base} is running but cannot reach its database` };
  const page = await get('/').catch(() => null);
  const html = page && page.ok && (page.headers.get('content-type') || '').includes('text/html');
  if (!html) return { ok: false, why: `the server at ${base} is running, but the web app is not built. On the server run: npm run serve` };
  return { ok: true };
}

async function connect(input) {
  const list = candidates(input);
  if (!list.length) return { ok: false, why: 'type the server address, for example 192.168.1.20:4000' };
  let last = null;
  for (const base of list) {
    last = await probe(base);
    if (last.ok) {
      serverUrl = base;
      saveSettings({ serverUrl: base });
      openApp();
      return { ok: true, url: base };
    }
  }
  return last;
}

// ---------------------------------------------------------------- windows

function showSetup(error = '') {
  win.loadFile(path.join(__dirname, 'setup.html'), { query: { error, server: serverUrl || savedServer() } });
}

let updateTimer = null;
function openApp() {
  win.loadURL(serverUrl);
  // Look for a new version a few seconds after opening, then every 4 hours.
  setTimeout(() => checkForUpdate(), 8000);
  if (!updateTimer) updateTimer = setInterval(() => checkForUpdate(), 4 * 60 * 60 * 1000);
}

function createWindow() {
  const s = readJson(CONFIG()).bounds || {};
  win = new BrowserWindow({
    width: s.width || 1360,
    height: s.height || 860,
    x: s.x,
    y: s.y,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: 'DominoFlow',
    icon: ICON,
    backgroundColor: '#14161c',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true },
  });
  if (s.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());

  const remember = () => {
    if (!win || win.isDestroyed()) return;
    saveSettings({ bounds: { ...(win.isMaximized() ? s : win.getNormalBounds()), maximized: win.isMaximized() } });
  };
  win.on('close', remember);

  // Links to other sites open in the normal browser; the DominoFlow server stays in the app.
  const inApp = (url) => serverUrl && url.startsWith(serverUrl);
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (inApp(url)) return { action: 'allow' };
    if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith('file:') || inApp(url)) return;
    e.preventDefault();
    if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
  });
  // The server went away (stopped, wrong Wi-Fi): show the setup screen with the reason, not a blank page.
  win.webContents.on('did-fail-load', (_e, code, desc, url, isMain) => {
    if (!isMain || code === -3 || url.startsWith('file:')) return; // -3 = navigation aborted (normal)
    showSetup(`Could not open ${serverUrl} (${desc}). Is the server running and is this computer on the same network?`);
  });
  win.webContents.session.webRequest.onBeforeSendHeaders((details, cb) => {
    cb({ requestHeaders: { ...details.requestHeaders, ...extraHeaders(details.url) } });
  });
  // Allow notifications and the microphone (voice input) for the DominoFlow server only.
  win.webContents.session.setPermissionRequestHandler((wc, perm, cb) => {
    cb(inApp(wc.getURL()) && ['notifications', 'media', 'clipboard-sanitized-write', 'fullscreen'].includes(perm));
  });

  serverUrl = savedServer() ? candidates(savedServer())[0] : null;
  if (!serverUrl) return showSetup();
  probe(serverUrl).then(async (r) => {
    if (r.ok) return openApp();
    // The saved address stopped working (e.g. an old ngrok link): try the address built into this version.
    const baked = readJson(path.join(__dirname, 'server.json')).serverUrl;
    const bakedUrl = baked ? candidates(baked)[0] : null;
    if (bakedUrl && bakedUrl !== serverUrl && (await probe(bakedUrl)).ok) {
      serverUrl = bakedUrl;
      saveSettings({ serverUrl });
      return openApp();
    }
    showSetup(r.why);
  });
}

// ---------------------------------------------------------------- notifications and badge

ipcMain.on('df:notify', (e, n) => {
  if (!Notification.isSupported()) return;
  const note = new Notification({ title: n.title || 'DominoFlow', body: n.body || '', icon: ICON, silent: false });
  note.on('click', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    if (n.dominoId) win.webContents.executeJavaScript(`location.hash = ${JSON.stringify(`#/d/${n.dominoId}`)}`).catch(() => {});
  });
  note.show();
  if (!win?.isFocused()) win?.flashFrame(true);
});

const badgeDot = nativeImage.createFromPath(path.join(__dirname, 'build', 'badge.png'));
ipcMain.on('df:badge', (_e, count) => {
  if (process.platform === 'win32') win?.setOverlayIcon(count > 0 ? badgeDot : null, count > 0 ? `${count} unread` : '');
  else app.setBadgeCount(count);
});

// ---------------------------------------------------------------- updates (pushed from the server)
// The server hosts desktop-releases/latest.json {version, file, sha256, notes} and the .exe it names.

const newer = (a, b) => {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
};
let updating = false;

async function latestRelease() {
  const r = await net.fetch(`${serverUrl}/desktop/latest.json`, { cache: 'no-store', headers: extraHeaders(serverUrl), signal: AbortSignal.timeout(8000) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`the server answered ${r.status}`);
  return r.json();
}

async function checkForUpdate({ manual = false } = {}) {
  if (!serverUrl || updating || !win) return;
  const say = (message, detail = '') => manual && dialog.showMessageBox(win, { type: 'info', title: 'Updates', message, detail, icon: ICON });
  let info;
  try {
    info = await latestRelease();
  } catch (err) {
    return say('Could not check for updates', err.message);
  }
  if (info && process.platform === 'darwin') info = info.mac?.[process.arch] ? { ...info, ...info.mac[process.arch], version: info.mac.version || info.version } : null;
  if (!info?.version || !info.file) return say('No desktop updates are published on this server yet.');
  if (!newer(info.version, app.getVersion())) return say(`You have the latest version (${app.getVersion()}).`);
  if (!manual && readJson(CONFIG()).skipVersion === info.version) return;
  const { response } = await dialog.showMessageBox(win, {
    type: 'info',
    title: 'Update available',
    message: `DominoFlow ${info.version} is available`,
    detail: `You have ${app.getVersion()}.${info.notes ? `\n\nWhat's new:\n${info.notes}` : ''}\n\nThe app restarts after the download.`,
    buttons: info.required ? ['Update now'] : ['Update now', 'Later', 'Skip this version'],
    defaultId: 0,
    cancelId: info.required ? 0 : 1,
    icon: ICON,
  });
  if (response === 2) return saveSettings({ skipVersion: info.version });
  if (response !== 0) return;
  try {
    await downloadAndRestart(info);
  } catch (err) {
    updating = false;
    win?.setProgressBar(-1);
    dialog.showMessageBox(win, { type: 'error', title: 'Update failed', message: 'The update could not be installed', detail: `${err.message}\n\nYou can keep using this version.` });
  }
}

async function downloadAndRestart(info) {
  updating = true;
  const url = new URL(info.file, `${serverUrl}/desktop/`).toString();
  const portable = process.env.PORTABLE_EXECUTABLE_FILE; // set when running the portable .exe
  const dir = portable ? path.dirname(portable) : app.getPath('downloads');
  const dest = path.join(dir, path.basename(info.file));
  const part = `${dest}.part`;
  const r = await net.fetch(url, { headers: extraHeaders(url) });
  if (!r.ok || !r.body) throw new Error(`download failed (${r.status})`);
  const total = Number(r.headers.get('content-length')) || info.size || 0;
  const hash = crypto.createHash('sha256');
  const out = fs.createWriteStream(part);
  let got = 0;
  for await (const chunk of r.body) {
    const buf = Buffer.from(chunk);
    hash.update(buf);
    got += buf.length;
    if (!out.write(buf)) await new Promise((ok) => out.once('drain', ok));
    if (total) win?.setProgressBar(got / total);
  }
  await new Promise((ok, bad) => out.end((e) => (e ? bad(e) : ok())));
  win?.setProgressBar(-1);
  const sum = hash.digest('hex');
  if (info.sha256 && sum !== info.sha256.toLowerCase()) {
    fs.rmSync(part, { force: true });
    throw new Error('the downloaded file is damaged (checksum mismatch); try again');
  }
  fs.renameSync(part, dest);
  if (process.platform === 'darwin') return installMac(dest);
  // Start the new version (it removes this old .exe once this one has quit), then quit.
  const { spawn } = require('node:child_process');
  const args = portable && path.resolve(portable) !== path.resolve(dest) ? [`--replaced=${portable}`] : [];
  await new Promise((ok, bad) => {
    const child = spawn(dest, args, { detached: true, stdio: 'ignore' });
    child.once('spawn', () => {
      child.unref();
      ok();
    });
    child.once('error', (err) => bad(new Error(`downloaded to ${dest} but could not start it (${err.code || err.message}); open it yourself`)));
  });
  app.quit();
}

/** macOS: unzip the new DominoFlow.app, swap it in place of this one, reopen it. */
async function installMac(zip) {
  const { execFile } = require('node:child_process');
  const run = (cmd, args) => new Promise((ok, bad) => execFile(cmd, args, (e, out, errOut) => (e ? bad(new Error(String(errOut || e.message).trim())) : ok(out))));
  const current = path.resolve(app.getPath('exe'), '../../..'); // …/DominoFlow.app
  const tmp = fs.mkdtempSync(path.join(app.getPath('temp'), 'df-update-'));
  await run('/usr/bin/ditto', ['-x', '-k', zip, tmp]);
  const fresh = path.join(tmp, fs.readdirSync(tmp).find((f) => f.endsWith('.app')) || 'DominoFlow.app');
  if (!fs.existsSync(fresh)) throw new Error('the update zip has no DominoFlow.app inside');
  await run('/usr/bin/xattr', ['-cr', fresh]).catch(() => {});
  await run('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', fresh]).catch(() => {}); // ad-hoc, so Apple silicon runs it
  try {
    if (!current.endsWith('.app')) throw new Error('not running from an app bundle');
    fs.rmSync(current, { recursive: true, force: true });
    await run('/bin/mv', [fresh, current]);
  } catch (err) {
    shell.showItemInFolder(zip);
    throw new Error(`downloaded to ${zip}, but this app could not be replaced (${err.message}). Unzip it and drag DominoFlow to Applications.`);
  }
  await run('/usr/bin/open', ['-n', current]);
  app.quit();
}

/** Started by an update: remove the previous portable .exe when it is free. */
function cleanUpReplaced() {
  const arg = process.argv.find((a) => a.startsWith('--replaced='));
  if (!arg) return;
  const old = arg.slice('--replaced='.length);
  if (!/DominoFlow[^\\/]*\.exe$/i.test(old)) return; // only ever delete an old DominoFlow .exe
  let tries = 0;
  const attempt = () => {
    try {
      fs.rmSync(old, { force: true });
    } catch {
      if (++tries < 10) setTimeout(attempt, 3000);
    }
  };
  setTimeout(attempt, 4000);
}

ipcMain.on('df:app-version', (e) => {
  e.returnValue = app.getVersion();
});
ipcMain.handle('df:check-updates', () => checkForUpdate({ manual: true }));
ipcMain.handle('df:get-server', () => serverUrl || savedServer());
ipcMain.handle('df:connect', (_e, url) => connect(url));

// ---------------------------------------------------------------- menu

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'Change server…', accelerator: 'CmdOrCtrl+Shift+S', click: () => showSetup() },
        { label: 'Open in browser', click: () => serverUrl && shell.openExternal(serverUrl) },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        { label: 'Check for updates…', click: () => checkForUpdate({ manual: true }) },
        {
          label: 'About DominoFlow',
          click: () =>
            dialog.showMessageBox(win, {
              type: 'info',
              title: 'DominoFlow',
              message: `DominoFlow desktop ${app.getVersion()}`,
              detail: `Connected to: ${serverUrl || 'no server yet'}\nElectron ${process.versions.electron}`,
              icon: ICON,
            }),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------------------------------------------------------------- app lifecycle

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  if (process.platform === 'win32') app.setAppUserModelId('com.dominoflow.desktop'); // needed for Windows notifications
  app.whenReady().then(() => {
    buildMenu();
    createWindow();
    cleanUpReplaced();
    app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow());
  });
  app.on('window-all-closed', () => process.platform !== 'darwin' && app.quit());
}

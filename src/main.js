/*
 * Muse for Windows — exact port of the Muse Mac app's feature set, nothing more.
 *
 * Mac app (per Meta's docs) = the muse.ai web app in a native window, plus:
 *   menu-bar icon, Quick chat, floating button, dictation anywhere,
 *   native Settings tabs (General / File system access / Dictation /
 *   Permissions / Computer use), self-update check, close-doesn't-quit.
 * Windows equivalents: system tray for menu bar, Alt+Space for Option+Space,
 * Ctrl+, for Cmd+,, Ctrl+Q for Cmd+Q.
 */
const { app, BrowserWindow, WebContentsView, Tray, Menu, globalShortcut, ipcMain, shell, Notification, clipboard, dialog, session, nativeImage, screen, desktopCapturer, powerSaveBlocker, systemPreferences } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');

const MUSE_URL = 'https://muse.ai';
const DOWNLOAD_URL = 'https://ai.meta.com/muse/download/';
const VERSION = '2.3.0';
const bridge = require('./bridge');
let bridgeSessionAllowed = false;

let mainWin = null, mainView = null, quickWin = null, floatWin = null, settingsWin = null, dictWin = null, tray = null;
let isQuitting = false, awakeId = null;

const defaults = {
  // General
  runOnStartup: false,
  showInMenuBar: true,          // Windows: system tray
  showFloatingButton: false,    // Mac: off on a new install
  allowNotifications: true,
  quickChatShortcut: 'Alt+Space',
  // Dictation
  dictationShortcut: 'Control+Shift+Space',
  dictationMode: 'hands-free',  // Mac: hold fn = push to talk, tap = hands-free
  dictationAutoPaste: true,     // Mac dictation types into the app in front
  voiceName: '',
  // File system access
  fullDiskAccess: false,
  localAccess: { mail: 'off', messages: 'off', notes: 'off', whatsapp: 'off' },
  blockedFolders: [],
  // Computer use
  computerUsePolicy: 'ask',
  keepScreenAwake: false,
  blockedApps: [],
  bridgeEnabled: false, bridgePaused: false,
  windowBounds: { width: 1280, height: 860 }
};
let settings = { ...defaults };
const settingsPath = () => path.join(app.getPath('userData'), 'settings.json');
function loadSettings() { try { settings = { ...defaults, ...JSON.parse(fs.readFileSync(settingsPath(), 'utf8')) }; } catch {} }
function saveSettings() { fs.mkdirSync(path.dirname(settingsPath()), { recursive: true }); fs.writeFileSync(settingsPath(), JSON.stringify(settings, null, 2)); }
const iconPath = () => path.join(__dirname, '..', 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
const isBlocked = (p) => settings.blockedFolders.some(b => p.toLowerCase().startsWith(b.toLowerCase()));

function notify(title, body) {
  // Mac app: no push notifications; can notify only while running. Same here.
  if (settings.allowNotifications && Notification.isSupported())
    new Notification({ title, body, icon: iconPath() }).show();
}

function hardenRemote(wc) {
  wc.setWindowOpenHandler(({ url }) => /^https:\/\//i.test(url) ? { action: 'allow' } : (shell.openExternal(url), { action: 'deny' }));
  wc.on('will-navigate', (e, url) => { if (!/^https:\/\//i.test(url)) { e.preventDefault(); shell.openExternal(url); } });
  // Cmd+, equivalent: Settings
  wc.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.control && !input.shift && input.key === ',') { e.preventDefault(); createSettings(); }
  });
}

/* Native Windows 11 window: Mica, caption buttons, Muse logo; muse.ai below the titlebar. */
function framedRemote({ title, ...opts }) {
  const win = new BrowserWindow({
    frame: false, title, icon: iconPath(), backgroundColor: '#1e1e20',
    ...(process.platform === 'win32' ? { backgroundMaterial: 'mica' } : {}),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
    ...opts
  });
  win.loadFile(path.join(__dirname, 'shell.html'), { query: { title } });
  const view = new WebContentsView({ webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  win.contentView.addChildView(view);
  const layout = () => { const [w, h] = win.getContentSize(); view.setBounds({ x: 0, y: 44, width: w, height: Math.max(0, h - 44) }); };
  win.on('resize', layout); win.once('ready-to-show', layout); layout();
  hardenRemote(view.webContents);
  view.webContents.loadURL(MUSE_URL);
  return { win, view };
}

function createMain(show = true) {
  if (mainWin && !mainWin.isDestroyed()) { if (show) { mainWin.show(); mainWin.focus(); } return mainWin; }
  ({ win: mainWin, view: mainView } = framedRemote({
    title: 'Muse', ...settings.windowBounds, minWidth: 900, minHeight: 600, show
  }));
  mainWin.on('resize', () => { settings.windowBounds = mainWin.getBounds(); saveSettings(); });
  // Mac: closing the Muse window does not quit the app.
  mainWin.on('close', (e) => { if (!isQuitting && settings.showInMenuBar) { e.preventDefault(); mainWin.hide(); } });
  mainWin.on('closed', () => { mainWin = null; mainView = null; });
  return mainWin;
}

/* Quick chat: small chat card over whatever app is in front; same key closes it.
   Files can be dropped into it (the web composer accepts drops). */
function createQuick() {
  if (quickWin && !quickWin.isDestroyed()) {
    quickWin.isVisible() ? quickWin.hide() : (quickWin.show(), quickWin.focus());
    return;
  }
  const { workArea } = screen.getPrimaryDisplay();
  ({ win: quickWin } = framedRemote({
    title: 'Quick Chat', width: 560, height: 660,
    x: Math.round(workArea.x + (workArea.width - 560) / 2), y: Math.round(workArea.y + 70),
    alwaysOnTop: true, skipTaskbar: true, resizable: true
  }));
  quickWin.on('blur', () => { if (quickWin && !quickWin.isDestroyed()) quickWin.hide(); });
  quickWin.on('closed', () => { quickWin = null; });
}

function localWindow(file, opts) {
  const win = new BrowserWindow({
    frame: false, icon: iconPath(), backgroundColor: '#1e1e20',
    ...(process.platform === 'win32' ? { backgroundMaterial: 'mica' } : {}),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
    ...opts
  });
  win.loadFile(path.join(__dirname, file));
  return win;
}

/* Floating button: stays on screen, reopens the window, accepts file drops. */
function createFloating() {
  if (!settings.showFloatingButton) { if (floatWin) floatWin.close(); return; }
  if (floatWin && !floatWin.isDestroyed()) { floatWin.show(); return; }
  const { workArea } = screen.getPrimaryDisplay();
  floatWin = new BrowserWindow({
    width: 64, height: 64, x: workArea.x + workArea.width - 88, y: workArea.y + workArea.height - 110,
    frame: false, transparent: true, alwaysOnTop: true, skipTaskbar: true, resizable: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  floatWin.loadFile(path.join(__dirname, 'floating.html'));
  floatWin.on('closed', () => { floatWin = null; });
}

function createSettings() {
  if (settingsWin && !settingsWin.isDestroyed()) { settingsWin.show(); settingsWin.focus(); return; }
  settingsWin = localWindow('settings.html', { width: 900, height: 700, title: 'Settings' });
  settingsWin.on('closed', () => { settingsWin = null; });
}

/* Dictation anywhere: dictates into the app in front, not only into Muse. */
function createDictation() {
  if (dictWin && !dictWin.isDestroyed()) { dictWin.show(); dictWin.focus(); return; }
  dictWin = localWindow('dictation.html', { width: 540, height: 360, title: 'Dictation', alwaysOnTop: true });
  dictWin.on('closed', () => { dictWin = null; });
}

async function logOut() {
  await session.defaultSession.clearStorageData();
  if (mainView) mainView.webContents.loadURL(MUSE_URL);
  notify('Logged out', 'Local Muse session cleared.');
}

function buildTray() {
  if (!settings.showInMenuBar) { if (tray) { tray.destroy(); tray = null; } return; }
  if (!tray) {
    tray = new Tray(nativeImage.createFromPath(path.join(__dirname, '..', 'assets', 'icon.png')).resize({ width: 16, height: 16 }));
    tray.setToolTip('Muse');
    tray.on('click', () => createMain(true));
    tray.on('drop-files', (_e, files) => handleDroppedFiles(files));
  }
  // Exactly the Mac menu-bar menu: Open Muse, Quick chat, Voice dictation,
  // Check for updates…, Quit. (No Settings or Log out row, same as Mac.)
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Muse', click: () => createMain(true) },
    { label: 'Quick chat', click: createQuick },
    { label: 'Voice dictation', click: createDictation },
    { label: 'Check for updates…', click: () => shell.openExternal(DOWNLOAD_URL) },
    { type: 'separator' },
    { label: 'Quit Muse', click: () => { isQuitting = true; app.quit(); } }
  ]));
}

function buildAppMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Muse', submenu: [
      { label: 'Settings…', accelerator: 'Control+,', click: createSettings },
      { type: 'separator' },
      // Mac: Log out in the Muse menu, just above Quit Muse.
      { label: 'Log out', click: logOut },
      { label: 'Quit Muse', accelerator: 'Control+Q', click: () => { isQuitting = true; app.quit(); } }
    ]},
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: 'View', submenu: [
      { label: 'Reload', accelerator: 'Control+R', click: () => mainView && mainView.webContents.reload() },
      { type: 'separator' },
      { label: 'Zoom in', accelerator: 'Control+=', click: () => mainView && mainView.webContents.setZoomLevel(mainView.webContents.getZoomLevel() + 0.5) },
      { label: 'Zoom out', accelerator: 'Control+-', click: () => mainView && mainView.webContents.setZoomLevel(mainView.webContents.getZoomLevel() - 0.5) },
      { label: 'Actual size', accelerator: 'Control+0', click: () => mainView && mainView.webContents.setZoomLevel(0) },
      { role: 'togglefullscreen' }
    ]},
    { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'close' }] }
  ]));
}

function registerShortcuts() {
  globalShortcut.unregisterAll();
  const failed = [];
  for (const [accel, fn] of [[settings.quickChatShortcut, createQuick], [settings.dictationShortcut, createDictation]]) {
    if (!accel) continue;
    try { if (!globalShortcut.register(accel, fn)) failed.push(accel); } catch { failed.push(accel); }
  }
  if (failed.length) notify('Shortcut unavailable', `${failed.join(', ')} is used by another app. Change it in Settings.`);
}

function applyAwake() {
  if (settings.keepScreenAwake && awakeId === null) awakeId = powerSaveBlocker.start('prevent-display-sleep');
  if (!settings.keepScreenAwake && awakeId !== null) { powerSaveBlocker.stop(awakeId); awakeId = null; }
}

function applySettings() {
  saveSettings();
  app.setLoginItemSettings({ openAtLogin: !!settings.runOnStartup });
  buildTray(); buildAppMenu(); registerShortcuts(); createFloating(); applyAwake();
  if (settings.bridgeEnabled) bridge.start({
    userData: app.getPath('userData'), version: VERSION,
    getSettings: () => settings,
    sessionAllowed: () => bridgeSessionAllowed,
    askApproval: async (route, summary) => {
      const r = await dialog.showMessageBox(mainWin || undefined, {
        type: 'question', title: 'Muse wants to use this PC',
        message: `Allow this command on your PC?

${route}
${String(summary || '').slice(0, 300)}`,
        buttons: ['Allow once', 'Allow for this session', 'Deny'], defaultId: 2, cancelId: 2
      });
      if (r.response === 1) bridgeSessionAllowed = true;
      return r.response !== 2;
    },
    screenshot: async () => {
      const d = screen.getPrimaryDisplay();
      const sources = await desktopCapturer.getSources({ types: ['screen'],
        thumbnailSize: { width: d.size.width * d.scaleFactor, height: d.size.height * d.scaleFactor } });
      if (!sources.length) throw new Error('No screen source');
      return sources[0].thumbnail.toPNG().toString('base64');
    },
    openPath: (p) => shell.openPath(p),
    reveal: (p) => shell.showItemInFolder(p)
  });
  else bridge.stop();
}

function handleDroppedFiles(files) {
  const allowed = files.filter(f => !isBlocked(f));
  if (!allowed.length) { notify('Muse', 'Those files are in a blocked folder.'); return; }
  clipboard.writeText(allowed.join('\n'));
  createMain(true);
  notify('Files ready for Muse', `${allowed.length} file(s) noted. Drag them into the composer, or paste the paths with Ctrl+V.`);
}

function pasteIntoFrontApp() {
  if (process.platform !== 'win32') return;
  setTimeout(() => execFile('powershell.exe', ['-NoProfile', '-Command',
    "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('^v')"]), 350);
}

/* IPC */
ipcMain.handle('settings:get', () => ({ ...settings, version: VERSION }));
ipcMain.handle('settings:set', (_e, patch) => { settings = { ...settings, ...patch }; applySettings(); return settings; });
ipcMain.handle('settings:pick-folder', async () => {
  const r = await dialog.showOpenDialog({ properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('permissions:status', () => {
  const get = (t) => { try { return systemPreferences.getMediaAccessStatus(t); } catch { return 'unknown'; } };
  return { microphone: get('microphone'), camera: get('camera'), screen: get('screen'),
           notifications: settings.allowNotifications ? 'granted' : 'denied' };
});
ipcMain.on('floating:open', () => createMain(true));
ipcMain.on('floating:files', (_e, files) => handleDroppedFiles(files));
ipcMain.on('dictation:done', (_e, text) => {
  if (text) clipboard.writeText(text);
  if (dictWin) dictWin.hide();
  if (text && settings.dictationAutoPaste) pasteIntoFrontApp();
  else if (text) notify('Dictation copied', 'Paste anywhere with Ctrl+V.');
});
ipcMain.on('open-external', (_e, url) => { if (/^(https:|ms-settings:)/i.test(url)) shell.openExternal(url); });
ipcMain.on('log-out', logOut);
ipcMain.handle('bridge:status', () => ({ enabled: !!settings.bridgeEnabled, paused: !!settings.bridgePaused, ...bridge.status() }));
ipcMain.on('bridge:rotate-token', () => { bridge.rotateToken(); notify('Bridge token rotated', 'The old token no longer works.'); });
ipcMain.on('bridge:open-log', () => shell.openPath(path.join(app.getPath('userData'), 'bridge-log.jsonl')));
ipcMain.on('bridge:copy-setup', () => {
  const st = bridge.status();
  clipboard.writeText([
    'Connect to my Windows PC and work on it through the Muse device bridge:',
    `1. Join my Tailscale tailnet (ask me to approve your device).`,
    `2. SSH to my PC: ${require('os').userInfo().username}@${st.tailscale[0] || '<my Tailscale 100.x.x.x address>'} (I will add your public SSH key).`,
    `3. On the PC, read the bridge token from: ${st.tokenFile} — never ask me to paste it in chat.`,
    `4. Call the bridge locally on the PC: http://127.0.0.1:${st.port} with header Authorization: Bearer <token>.`,
    'Endpoints: GET /health, GET /info, POST /files/list|stat|search|read-text|read-base64|write-text|write-base64|mkdir|copy|move|zip|unzip|trash|delete(confirm)|hash|open|reveal,',
    'POST /exec/run, POST /exec/powershell, POST /apps/list|launch|focus|close|kill(confirm), POST /screen/screenshot, POST /ui/windows|click|type|key, POST /log.',
    'Respect blocked folders/apps and the approval policy in my app Settings. Start with GET /info and tell me what you see.'
  ].join('\n'));
  notify('Setup instructions copied', 'Paste them to your Muse in chat. They contain no token.');
});
ipcMain.on('win:close', (e) => BrowserWindow.fromWebContents(e.sender)?.close());
ipcMain.on('win:min', (e) => BrowserWindow.fromWebContents(e.sender)?.minimize());
ipcMain.on('win:max', (e) => { const w = BrowserWindow.fromWebContents(e.sender); if (w) w.isMaximized() ? w.unmaximize() : w.maximize(); });

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => createMain(true));
  app.whenReady().then(() => {
    loadSettings();
    session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) =>
      cb(['media', 'notifications', 'clipboard-read', 'clipboard-sanitized-write'].includes(permission)));
    if (process.platform === 'win32') app.setAppUserModelId('ai.muse.windows.unofficial');
    createMain(true);
    applySettings();
    app.on('activate', () => createMain(true));
  });
  app.on('window-all-closed', (e) => { if (settings.showInMenuBar) e.preventDefault(); });
  app.on('before-quit', () => { isQuitting = true; globalShortcut.unregisterAll(); });
}

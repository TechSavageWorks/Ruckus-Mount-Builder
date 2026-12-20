'use strict';
// Ruckus Mount Builder main process: one window, settings, IPC for window.rmb, the geometry build and
// file export (through app/core), and the user-controlled updater.
const { app, BrowserWindow, Menu, session, dialog, ipcMain, net, screen, shell, nativeTheme } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { launchWindowsHelper } = require('./update-launch.cjs');
const { UpdateCheck } = require('./update-check.cjs');
const { bindUpdateSchedule } = require('./update-scheduler.cjs');
const { downloadVerified } = require('./update-download.cjs');
const { verifyWindowsIdentity } = require('./update-windows.cjs');
const { finishInstallJobs, hashFile, isRunning } = require('./update-housekeeping.cjs');
const { stagePath } = require('./update-staging.cjs');
const { createUpdateController } = require('./update-controller.cjs');
const { APP_ID, PRODUCT, releaseUrl } = require('./update-core.cjs');
const { windowPreferences, externalUrl, clampBounds } = require('./desktop-policy.cjs');
const { createSettingsStore } = require('./desktop-settings.cjs');
const { createHandlers } = require('./desktop-handlers.cjs');

const preload = path.join(__dirname, 'preload.cjs');
const indexFile = path.join(__dirname, 'ui', 'index.html');
const iconFile = path.join(__dirname, '..', 'assets', 'icon.png');
const MIN = { width: 640, height: 520 };
const BACKGROUND = { light: '#eef2f7', dark: '#0d1422' };

app.setName(PRODUCT);
// Per-user storage: %APPDATA%\Ruckus Mount Builder. Development runs may use a throwaway profile.
const profile = !app.isPackaged && process.env.RMB_PROFILE_DIR ? path.resolve(process.env.RMB_PROFILE_DIR) : path.join(app.getPath('appData'), PRODUCT);
app.setPath('userData', profile);
app.setPath('sessionData', path.join(profile, 'session'));
app.setAppUserModelId(APP_ID);

const storage = () => path.join(app.getPath('userData'), 'updates');
const logFile = () => path.join(app.getPath('userData'), 'logs', 'app.log');
function log(text) {
  try {
    const file = logFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (fs.existsSync(file) && fs.statSync(file).size > 1000000) fs.renameSync(file, file.replace(/\.log$/, '.old.log'));
    fs.appendFileSync(file, new Date().toISOString() + ' ' + text + '\n');
  } catch { /* logging never breaks the app */ }
}

let mainWindow = null, stopSchedule = null, housekeepingTimer = null, healthTimer = null;
const settings = createSettingsStore(path.join(profile, 'settings.json'), { log });
const handlers = createHandlers({
  settings, dialog, shell, log,
  getWindow: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null),
  appVersion: app.getVersion(),
  downloadsDir: app.getPath('downloads'),
  dataDir: profile,
});
const updates = createUpdateController({
  version: app.getVersion(), storage, settings, log,
  checkerFactory: options => new UpdateCheck({ ...options, cacheFile: path.join(storage(), 'check-cache.json') }),
  notify: state => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('rmb:update-status', state); },
  portablePath: () => process.env.PORTABLE_EXECUTABLE_FILE || '',
  canInstall: () => process.platform === 'win32' && app.isPackaged && !!process.env.PORTABLE_EXECUTABLE_FILE,
  scheduled: () => app.isPackaged,
  desktopPath: () => app.getPath('desktop'),
  operationBusy: async () => handlers.exportBusy() || !mainWindow || mainWindow.isDestroyed(),
  quit: () => app.quit(),
  download: downloadVerified, verifyIdentity: verifyWindowsIdentity, launchHelper: launchWindowsHelper,
  hashFile, stagePath, isRunning, helperScript: path.join(__dirname, 'update-install.ps1'),
});

function resolvedTheme(theme) {
  return theme === 'dark' || (theme !== 'light' && nativeTheme.shouldUseDarkColors) ? 'dark' : 'light';
}

// Only the main window's own page may call these.
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents ||
        (event.senderFrame && event.senderFrame !== mainWindow.webContents.mainFrame)) {
      throw Error('Not allowed from this window');
    }
    return fn(...args);
  });
}
function registerIpc() {
  handle('rmb:info', () => ({
    ...handlers.info(), electron: process.versions.electron, chrome: process.versions.chrome,
    packaged: app.isPackaged, portable: !!process.env.PORTABLE_EXECUTABLE_FILE,
  }));
  handle('rmb:schema', () => handlers.schema());
  handle('rmb:build', input => handlers.build(input));
  handle('rmb:export', request => handlers.exportFile(request));
  handle('rmb:open-in-bambu', request => handlers.openInBambu(request));
  handle('rmb:settings-get', () => handlers.settingsGet());
  handle('rmb:settings-set', patch => {
    const next = handlers.settingsSet(patch);
    if (patch && typeof patch.theme === 'string') {
      nativeTheme.themeSource = next.theme;
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setBackgroundColor(BACKGROUND[resolvedTheme(next.theme)]);
    }
    return next;
  });
  handle('rmb:presets-list', () => handlers.presetsList());
  handle('rmb:presets-save', (name, input) => handlers.presetsSave(name, input));
  handle('rmb:presets-remove', name => handlers.presetsRemove(name));
  handle('rmb:open-path', file => handlers.openPath(file));
  handle('rmb:show-in-folder', file => handlers.showInFolder(file));
  handle('rmb:open-data-folder', () => handlers.openDataFolder());
  handle('rmb:open-external', url => handlers.openExternal(url));
  handle('rmb:update-status', () => updates.status());
  handle('rmb:update-check', () => updates.check(true));
  handle('rmb:update-download', () => updates.download());
  handle('rmb:update-install', () => updates.install());
  handle('rmb:update-postpone', version => updates.postpone(version));
  handle('rmb:update-auto', on => updates.setAutomatic(on === true));
  handle('rmb:open-release', async url => {
    const tag = typeof url === 'string' ? url.split('/').pop() : '';
    if (!/^v\d+\.\d+\.\d+$/.test(tag) || !releaseUrl(url, tag)) return { ok: false };
    await shell.openExternal(url); return { ok: true };
  });
}

function attachNavigationRules(contents) {
  contents.on('will-navigate', event => event.preventDefault());
  contents.on('will-redirect', event => event.preventDefault());
  contents.on('will-attach-webview', event => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    const safe = externalUrl(url);
    if (safe) shell.openExternal(safe).catch(error => log('Could not open link: ' + error.message));
    return { action: 'deny' };
  });
}

function lockDownSession() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  // The page never talks to the network; update requests are made by this process with Node.
  ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_details, callback) => callback({ cancel: true }));
  ses.on('will-download', event => event.preventDefault());
}

async function writeWindowHealth() {
  if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible()) return false;
  const rawFile = process.env.RMB_HEALTH_FILE;
  const token = process.env.RMB_HEALTH_TOKEN;
  if (!rawFile || !token || !/^[a-f0-9]{48}$/.test(token)) return false;
  const file = path.resolve(rawFile);
  if (path.dirname(file) !== path.resolve(storage()) || !/^health-[a-f0-9]{24}\.txt$/.test(path.basename(file))) return false;
  try {
    const ready = await mainWindow.webContents.executeJavaScript("Boolean(document.readyState === 'complete' && window.__rmbReady === true)", true);
    if (!ready || !mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible()) return false;
    fs.writeFileSync(file, JSON.stringify({ token, version: app.getVersion(), pid: process.pid, windowVisible: true, rendererReady: true }), { flag: 'wx', mode: 0o600 });
    log('Told the update installer that the window is open');
    return true;
  } catch (error) { return error.code === 'EEXIST'; }
}

function saveWindowState() {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized()) return;
  try { settings.setPrivate({ window: { ...mainWindow.getNormalBounds(), maximized: mainWindow.isMaximized() } }); }
  catch (error) { log('Could not save the window position: ' + error.message); }
}

function createWindow() {
  const prefs = settings.get();
  nativeTheme.themeSource = prefs.theme;
  const saved = settings.windowBounds();
  const bounds = clampBounds(saved, screen.getAllDisplays(), screen.getPrimaryDisplay(), { width: 1360, height: 880, minWidth: MIN.width, minHeight: MIN.height });
  mainWindow = new BrowserWindow({
    title: PRODUCT, ...bounds, minWidth: MIN.width, minHeight: MIN.height, show: false,
    backgroundColor: BACKGROUND[resolvedTheme(prefs.theme)], icon: iconFile, autoHideMenuBar: true,
    webPreferences: windowPreferences(preload),
  });
  mainWindow.setMenu(null);
  if (saved && saved.maximized) mainWindow.maximize();
  attachNavigationRules(mainWindow.webContents);
  mainWindow.once('ready-to-show', () => {
    if (!mainWindow) return;
    mainWindow.show(); mainWindow.moveTop(); mainWindow.focus();
  });
  mainWindow.on('close', saveWindowState);
  mainWindow.on('closed', () => { log('Window closed'); mainWindow = null; clearInterval(healthTimer); });
  mainWindow.webContents.on('did-finish-load', () => {
    if (mainWindow && !mainWindow.isVisible()) { mainWindow.show(); mainWindow.focus(); }
    updates.emit();
    if (process.env.RMB_HEALTH_FILE) {
      clearInterval(healthTimer);
      healthTimer = setInterval(async () => { if (await writeWindowHealth()) clearInterval(healthTimer); }, 500);
    }
  });
  mainWindow.webContents.on('did-fail-load', (_event, code, description) => {
    if (code !== -3) log('The window could not load: ' + description + ' (' + code + ')');
  });
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    log('The window stopped: ' + details.reason);
    if (details.reason !== 'clean-exit' && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reload();
  });
  mainWindow.loadFile(indexFile);
  if (app.isPackaged) {
    stopSchedule = bindUpdateSchedule({ window: mainWindow, checker: updates.checker, online: () => net.isOnline(), enabled: () => updates.automatic() });
  }
}

async function housekeeping() {
  if (updates.phase() !== 'idle') return;
  if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible() || handlers.exportBusy()) return;
  updates.reportHousekeeping(await finishInstallJobs(storage()));
}

// Start, close and crash lines in app.log show why a copy closed (an update that rolled back on a
// slow PC said only that the new version exited before it confirmed its window).
const primaryInstance = app.requestSingleInstanceLock();
log('Started ' + app.getVersion() + ' (pid ' + process.pid + (process.env.RMB_HEALTH_FILE ? ', opened by the update installer' : '') + ')' +
  (primaryInstance ? '' : '; another copy is already open, so this one closes'));
if (!primaryInstance) app.quit();
app.on('child-process-gone', (_event, details) => log('A ' + details.type + ' process stopped: ' + details.reason + ' (exit code ' + details.exitCode + ')'));
process.on('exit', code => log('Exited (code ' + code + ')'));
app.on('second-instance', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show(); mainWindow.moveTop(); mainWindow.focus();
  }
});
if (primaryInstance) app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  lockDownSession();
  registerIpc();
  createWindow();
  housekeeping().catch(() => {});
  housekeepingTimer = setInterval(() => housekeeping().catch(() => {}), 2500);
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', event => event.preventDefault());
});
app.on('before-quit', () => { log('Closing'); stopSchedule?.(); clearInterval(healthTimer); clearInterval(housekeepingTimer); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

// Main-process-only hooks for tests and the smoke script. Nothing here is exposed to web content.
module.exports = { getWindow: () => mainWindow, handlers, updates, settings, writeWindowHealth };

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, dialog, globalShortcut, session, Menu, powerSaveBlocker, nativeTheme, powerMonitor } = require('electron');

const { registerScheme, serveApp } = require('./core/app-protocol');
const { createMainWindow, hardenWebContents, APP_ORIGIN } = require('./core/windowing');
const { createVault } = require('./core/vault');
const { loadIdentity } = require('./core/identity');
const { Settings } = require('./core/settings');
const { RecordList } = require('./core/records');
const { DeviceBook } = require('./core/devices');
const { SignalingClient } = require('./services/signaling-client');
const { CaptureService } = require('./services/capture');
const { InputController } = require('./services/input');
const { TransferManager } = require('./services/transfers');
const { SessionManager } = require('./services/session-manager');
const { Indicator } = require('./services/indicator');
const { Notifier } = require('./services/notifier');
const { Updater, detectKind } = require('./services/updater');
const { randomToken } = require('../shared/crypto');
const { registerIpc, remotePrefs, remoteDevices } = require('./ipc');
const { RemoteWindows } = require('./services/remote-windows');
const { AccountStore } = require('./core/account-store');
const { HttpAuthProvider } = require('./services/auth/provider');
const { AuthService } = require('./services/auth/auth-service');
const { resolveConfig } = require('./core/config');
const { runDiagnostics } = require('./services/diagnostics');
const { PLATFORMS } = require('../shared/protocol');
const i18n = require('../shared/i18n');
const { SecretStore } = require('./core/secret-store');
const { Preferences } = require('./core/preferences');
const { PinService } = require('./services/security/pin');

const END_SHORTCUT = 'CommandOrControl+Alt+Shift+X';

const profileArg = process.argv.find((arg) => arg.startsWith('--profile='));
const profile = profileArg ? profileArg.slice('--profile='.length) : '';
if (process.platform === 'win32') app.setAppUserModelId('com.matubyte.matuview');
if (app.isPackaged && (app.commandLine.hasSwitch('remote-debugging-port') || app.commandLine.hasSwitch('remote-debugging-pipe'))) app.exit(1);

if (profile) {
  if (!/^[a-zA-Z0-9_-]{1,32}$/.test(profile)) {
    console.error('Nombre de perfil inválido');
    process.exit(1);
  }
  const base = app.getPath('appData');
  const dataDir = path.join(base, `MatuView-${profile}`);
  fs.mkdirSync(dataDir, { recursive: true });
  app.setPath('userData', dataDir);
}

let mainWindow = null;
let sessions = null;
const remote = new RemoteWindows({
  getMain: () => mainWindow,
  onClosed: (id, reason, outcome) => {
    if (sessions?.current?.requestId === id) sessions.finish(reason, outcome);
  },
});

const SHARED_EVENTS = {
  settings: remotePrefs,
  devices: remoteDevices,
  transfers: (data) => data,
  theme: (data) => data,
};

function emit(type, data) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('event', { type, data });
  if (Object.hasOwn(SHARED_EVENTS, type)) remote.broadcast(type, SHARED_EVENTS[type](data));
}

/** Delivers an event to the window that hosts the WebRTC link of the current session. */
function emitRtc(type, data) {
  const id = sessions?.current?.requestId;
  if (id && remote.get(id)) remote.send(id, type, data);
  else if (sessions?.current?.role !== 'viewer') emit(type, data);
}

async function bootstrap() {
  serveApp();
  const config = resolveConfig({ packaged: app.isPackaged });
  const dataDir = app.getPath('userData');
  const file = (name) => path.join(dataDir, name);

  const vault = await createVault();
  const identity = await loadIdentity(file('identity.json'), vault);
  const secrets = await new SecretStore(file('secrets.json'), vault).load();
  const accountStore = new AccountStore(file('account.json'), secrets);
  const settings = new Settings(file('settings.json'), {
    deviceName: profile ? `${os.hostname()}-${profile}` : os.hostname(),
    downloadsDir: path.join(app.getPath('downloads'), profile ? `MatuView-${profile}` : 'MatuView'),
    language: i18n.detect(app.getLocale()),
    secrets,
  });
  const pin = new PinService(secrets);
  const prefs = new Preferences({ settings, pin, legacyOnboarded: accountStore.legacyOnboarded });
  await accountStore.migrate();
  i18n.setLanguage(settings.get().language);
  const auth = new AuthService({ store: accountStore, provider: new HttpAuthProvider(config.accounts) });
  const restoring = auth.restore();
  const SHORTCUT_LABEL = END_SHORTCUT.replace('CommandOrControl', process.platform === 'darwin' ? 'Cmd' : 'Ctrl');
  let endShortcut = null;
  try {
    if (globalShortcut.register(END_SHORTCUT, () => {})) {
      globalShortcut.unregister(END_SHORTCUT);
      endShortcut = SHORTCUT_LABEL;
    }
  } catch { /* the desktop does not offer global shortcuts */ }
  const devices = new DeviceBook(file('devices.json'), identity.id);
  const history = new RecordList(file('history.json'));
  devices.backfill(history.list());
  const transferRecords = new RecordList(file('transfers.json'));
  const platform = PLATFORMS.includes(process.platform) ? process.platform : 'other';
  const signaling = new SignalingClient(identity, () => ({ name: settings.get().deviceName, platform, version: app.getVersion() }), {
    accountToken: () => auth.session?.token || null,
    resume: () => sessions?.resumeInfo() || null,
  });
  signaling.onExpired = () => auth.renew();
  signaling.on('revoked', () => auth.maintain());
  const capture = new CaptureService();
  const input = new InputController();
  const inputProbe = input.probe();
  const showMain = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  };
  const indicator = new Indicator({
    show: showMain,
    revoke: () => { if (sessions.current?.role === 'host') sessions.stopControl(); },
    end: () => sessions.finish('@reason.youEnded'),
  });
  const notifier = new Notifier({ settings, pin });
  const devUpdates = !app.isPackaged && process.env.MATUVIEW_UPDATE_PREVIEW === '1';
  const updater = new Updater({
    baseUrl: config.accounts,
    version: app.getVersion(),
    publicKey: config.updateKey,
    dir: file('updates'),
    kind: devUpdates ? 'linux-appimage-x64' : detectKind({ packaged: app.isPackaged }),
    installers: devUpdates ? { 'linux-appimage-x64': async () => {} } : null,
  });
  const transfers = new TransferManager({ settings, records: transferRecords });
  const presence = new Map();

  const ses = session.defaultSession;
  capture.installHandler(ses, (frame) => Boolean(mainWindow && frame === mainWindow.webContents.mainFrame && sessions.current?.role === 'host'));
  ses.setPermissionRequestHandler((contents, permission, callback) => {
    const fromApp = Boolean(mainWindow && contents === mainWindow.webContents) || (permission === 'fullscreen' && Boolean(remote.fromContents(contents)));
    const captureRequested = ['media', 'display-capture'].includes(permission) && sessions.current?.role === 'host' && Boolean(capture.selected) && !capture.consumed;
    callback(fromApp && (captureRequested || permission === 'fullscreen'));
  });
  ses.setPermissionCheckHandler((_c, permission, origin) => String(origin).startsWith(APP_ORIGIN) && ['fullscreen', 'display-capture'].includes(permission));
  ses.on('will-download', (event) => event.preventDefault());

  let consent = null;
  const confirmControl = (peer, _fingerprint, signal) => new Promise((resolve) => {
    if (!mainWindow || mainWindow.isDestroyed()) return resolve(false);
    showMain();
    mainWindow.flashFrame(true);
    app.focus({ steal: true });
    const id = randomToken();
    const done = (allowed) => {
      if (consent?.id !== id) return;
      clearTimeout(consent.timer);
      signal.removeEventListener('abort', cancel);
      consent = null;
      emit('controlAsk', null);
      resolve(allowed === true);
    };
    const cancel = () => done(false);
    consent = { id, done, timer: setTimeout(cancel, 60000) };
    signal.addEventListener('abort', cancel, { once: true });
    const saved = devices.get(peer.id);
    emit('controlAsk', { id, name: saved?.alias || peer.name, peerId: peer.id, platform: peer.platform, shortcut: endShortcut });
    return undefined;
  });

  // Control is only granted while the app window that shows the session is alive.
  const ensureIndicator = () => {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isCrashed()) {
      throw new Error(i18n.t('input.err.indicator'));
    }
    indicator.show();
  };

  await inputProbe;
  // Where the desktop asks for its own capture permission, a session always needs someone present.
  const unattendedSupported = !capture.usesSystemPicker;
  if (settings.get().unattended) {
    // Older versions had one global switch; trust now belongs to each device.
    if (unattendedSupported) for (const d of devices.list()) if (d.authorized && d.publicKey) devices.setTrusted(d.id, true);
    settings.update({ unattended: false });
  }
  sessions = new SessionManager({ identity, settings, devices, history, signaling, capture, input, transfers, confirmControl, ensureIndicator, pin,
    relayOnly: config.relayOnly,
    canHostUnattended: () => Boolean(unattendedSupported && mainWindow && !mainWindow.isDestroyed() && auth.session),
  });
  const connectService = () => { if (auth.session) signaling.connect(config.signaling); };
  setInterval(() => {
    const now = settings.get();
    if (!auth.session || pin.locked || !pin.configured || !now.lockEnabled || !now.autoLockMinutes) return;
    const idle = Math.min(powerMonitor.getSystemIdleTime(), (Date.now() - pin.activeSince) / 1000);
    if (idle >= now.autoLockMinutes * 60) pin.lock();
  }, 5000).unref();
  powerMonitor.on('lock-screen', () => { if (auth.session && pin.configured && settings.get().lockEnabled) pin.lock(); });
  powerMonitor.on('resume', () => { if (auth.session) auth.maintain(); });

  const refreshPresence = () => {
    const ids = devices.list().map((d) => d.id);
    if (ids.length) signaling.send({ type: 'presence', ids });
  };

  const applyTheme = () => {
    nativeTheme.themeSource = settings.get().theme;
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#0B1120' : '#FFFFFF');
  };
  applyTheme();

  const info = {
    version: app.getVersion(), platform: process.platform, profile,
    endShortcut,
    website: config.website,
    development: config.development,
    capabilities: { capture: capture.usesSystemPicker ? 'portal' : process.platform === 'darwin' ? 'macos' : 'direct', unattended: unattendedSupported, vault: vault.available },
  };
  const devicesPayload = registerIpc({
    getWindow: () => mainWindow, remote, emit, auth, prefs, pin, applyTheme,
    applyLanguage: () => { i18n.setLanguage(settings.get().language); indicator.update(sessions.snapshot()); }, identity, settings, devices, history, transferRecords,
    signaling, sessions, transfers, input, indicator, presence, refreshPresence, connectService,
    website: config.website,
    diagnostics: () => runDiagnostics({ auth, signaling }),
    info,
    updater,
    notifier,
    showMain,
    syncHistory: () => syncHistory(),
    answerControl: (id, allowed) => { if (consent && consent.id === id) consent.done(allowed); },
  });

  signaling.on('status', (status) => {
    emit('server', status);
    if (status.state !== 'online' && presence.size) {
      presence.clear();
      emit('devices', devicesPayload());
    }
  });
  let syncing = null;
  let resync = false;
  const syncHistory = () => {
    if (!auth.session || signaling.status.state !== 'online') return Promise.resolve();
    if (syncing) { resync = true; return syncing; }
    const account = auth.session.user?.id;
    syncing = auth.history().then((entries) => {
      if (!auth.session || auth.session.user?.id !== account) return;
      history.merge(entries);
      devices.backfill(history.list());
      emit('history', history.list());
    }).catch((err) => console.warn('history:', err.message)).finally(() => {
      syncing = null;
      if (resync) { resync = false; syncHistory(); }
    });
    return syncing;
  };
  signaling.on('ready', () => { refreshPresence(); syncHistory(); });
  signaling.on('message', (msg) => {
    if (msg.type === 'update.available') updater.offer(msg.release);
    if (msg.type === 'history.updated') syncHistory();
    if (msg.type === 'presence' && Array.isArray(msg.devices)) {
      for (const d of msg.devices) presence.set(d.id, Boolean(d.online));
      emit('devices', devicesPayload());
    }
  });
  setInterval(refreshPresence, 30000).unref();

  let blocker = null;
  sessions.on('change', (state) => {
    if (state.role === 'viewer' && state.peer && state.state !== 'locating' && !remote.get(state.requestId)) {
      if (state.state === 'outgoing' || state.sessionId) remote.open(state.requestId, `${state.peer.name} · MatuView`);
    }
    emit('session', state);
    if (state.requestId) remote.send(state.requestId, 'session', state);
    if (state.role === 'host') indicator.update(state);
  });
  sessions.on('rtc', (config) => emitRtc('rtc', config));
  sessions.on('signal', (payload) => emitRtc('signal', payload));
  sessions.on('ice', (servers) => emitRtc('ice', servers));
  sessions.on('sources', (sources) => emit('sources', sources));
  sessions.on('history', () => emit('history', history.list()));
  sessions.on('devices', () => emit('devices', devicesPayload()));
  sessions.on('notice', (message, tone) => {
    const entry = remote.get(sessions.current?.requestId);
    if (entry) remote.send(entry.id, 'notice', { message, tone });
    else emit('notice', { message, tone });
  });
  sessions.on('mismatch', (data) => emit('mismatch', data));
  sessions.on('incoming', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.flashFrame(true);
    app.focus({ steal: true });
  });
  sessions.on('hosting', () => {
    indicator.show();
    indicator.update(sessions.snapshot());
    let registered = false;
    try { registered = globalShortcut.register(END_SHORTCUT, () => sessions.finish('@reason.youEnded')); } catch { /* unsupported by this desktop */ }
    endShortcut = registered ? SHORTCUT_LABEL : null;
    info.endShortcut = endShortcut;
    emit('shortcut', endShortcut);
    blocker = powerSaveBlocker.start('prevent-display-sleep');
  });
  sessions.on('ended', (data) => {
    indicator.hide();
    notifier.clear();
    globalShortcut.unregister(END_SHORTCUT);
    if (blocker !== null) {
      powerSaveBlocker.stop(blocker);
      blocker = null;
    }
    const viewing = remote.windows.size > 0;
    remote.closeAll();
    emit('ended', data);
    if (viewing && mainWindow && !mainWindow.isDestroyed() && data.reason !== '@reason.appClosed') {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  transfers.on('change', (list) => emit('transfers', list));
  transfers.on('recorded', () => emit('transferRecords', transferRecords.list()));

  Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null);

  await restoring;
  if (auth.session && pin.configured && settings.get().lockEnabled) pin.lock();
  pin.on('change', () => {
    emit('settings', prefs.get());
    const s = sessions.current;
    const keep = s?.role === 'host' && s.peer && devices.isTrusted(s.peer) && !s.controlWithdrawn;
    if (pin.locked && s?.sessionId && s.control !== 'off' && !keep) sessions.stopControl();
    if (pin.locked && mainWindow && !mainWindow.isDestroyed() && mainWindow.isFullScreen()) mainWindow.setFullScreen(false);
    if (pin.locked) for (const { win } of remote.windows.values()) if (win.isFullScreen()) win.setFullScreen(false);
  });
  mainWindow = createMainWindow();
  applyTheme();
  nativeTheme.on('updated', () => {
    applyTheme();
    indicator.update(sessions.snapshot());
    emit('theme', nativeTheme.shouldUseDarkColors ? 'dark' : 'light');
  });
  let quitting = false;
  app.on('before-quit', () => { quitting = true; });
  mainWindow.on('close', (event) => {
    if (quitting || !remote.windows.size || pin.locked) return;
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'question', noLink: true, cancelId: 1, defaultId: 1,
      buttons: [i18n.t('common.close'), i18n.t('common.cancel')],
      message: i18n.t('desktop.quitTitle'), detail: i18n.t('desktop.quitDetail'),
    });
    if (choice !== 0) event.preventDefault();
  });
  mainWindow.on('closed', () => {
    sessions.finish('@reason.appClosed');
    signaling.disconnect();
    mainWindow = null;
    app.quit();
  });
  mainWindow.webContents.on('render-process-gone', () => {
    if (sessions.current && !remote.get(sessions.current.requestId)) sessions.finish('@reason.uiCrashed', 'failed');
    mainWindow?.reload();
  });
  mainWindow.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument && sessions.current && !remote.get(sessions.current.requestId)) sessions.finish('@reason.uiReloaded');
  });
  mainWindow.on('maximize', () => emit('window', { maximized: true }));
  mainWindow.on('unmaximize', () => emit('window', { maximized: false }));
  mainWindow.on('enter-full-screen', () => emit('window', { fullscreen: true }));
  mainWindow.on('leave-full-screen', () => emit('window', { fullscreen: false }));
  mainWindow.on('focus', () => mainWindow.flashFrame(false));

  updater.on('change', (state) => emit('update', state));
  updater.on('restart', () => {
    quitting = true;
    sessions.finish('@reason.appClosed');
    signaling.disconnect();
    app.releaseSingleInstanceLock();
    setTimeout(() => app.quit(), 300);
  });
  updater.start();

  app.on('will-quit', () => {
    updater.stop();
    indicator.hide();
    sessions.finish('@reason.appClosed');
    signaling.disconnect();
  });

  auth.on('change', (state) => {
    if (state.authenticated) {
      pin.activeSince = Date.now();
      connectService();
    } else {
      sessions.finish('@reason.signedOut');
      signaling.disconnect();
      pin.release();
    }
    emit('auth', state);
  });
  if (auth.session) connectService();
  powerMonitor.on('resume', () => updater.check());
  powerMonitor.on('resume', () => { if (auth.session && signaling.enabled && signaling.status.state === 'error') signaling.connect(config.signaling); });
}

registerScheme();

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.on('web-contents-created', (_event, contents) => hardenWebContents(contents));
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(bootstrap).catch((err) => {
    console.error(err);
    dialog.showErrorBox(i18n.t('errors.startup'), err.message);
    app.exit(1);
  });
}

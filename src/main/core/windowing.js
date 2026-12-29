'use strict';

const path = require('node:path');
const { app, BrowserWindow, screen } = require('electron');

const APP_ORIGIN = 'app://matuview';
const unpacked = (file) => file.replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
const ICON = unpacked(path.join(__dirname, '..', '..', 'renderer', 'assets', 'icon.png'));
const PRELOAD_DIR = path.join(__dirname, '..', '..', 'preload');

function secureWebPreferences(preload) {
  return {
    preload: path.join(PRELOAD_DIR, preload),
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    sandbox: true,
    webSecurity: true,
    webviewTag: false,
    spellcheck: false,
    devTools: !app.isPackaged && process.env.MATUVIEW_DEVTOOLS === '1',
  };
}

function hardenWebContents(contents) {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.on('will-attach-webview', (event) => event.preventDefault());
}

function createMainWindow() {
  const { workAreaSize } = screen.getPrimaryDisplay();
  const win = new BrowserWindow({
    width: Math.min(1200, workAreaSize.width),
    height: Math.min(780, workAreaSize.height),
    minWidth: 820,
    minHeight: 560,
    show: false,
    title: 'MatuView',
    backgroundColor: '#ffffff',
    frame: process.platform === 'darwin',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : undefined,
    icon: ICON,
    webPreferences: { ...secureWebPreferences('preload.js'), backgroundThrottling: false },
  });
  win.removeMenu();
  win.once('ready-to-show', () => win.show());
  win.loadURL(`${APP_ORIGIN}/index.html`);
  return win;
}

function createRemoteWindow(anchor) {
  const display = anchor && !anchor.isDestroyed() ? screen.getDisplayMatching(anchor.getBounds()) : screen.getPrimaryDisplay();
  const area = display.workArea;
  const width = Math.min(1280, area.width);
  const height = Math.min(800, area.height);
  const win = new BrowserWindow({
    width,
    height,
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) / 2),
    minWidth: Math.min(640, area.width),
    minHeight: Math.min(420, area.height),
    show: false,
    title: 'MatuView',
    backgroundColor: '#0B1120',
    frame: process.platform === 'darwin',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : undefined,
    fullscreenable: true,
    icon: ICON,
    webPreferences: { ...secureWebPreferences('remote.js'), backgroundThrottling: false },
  });
  win.removeMenu();
  win.once('ready-to-show', () => {
    if (win.isDestroyed()) return;
    win.maximize();
    win.show();
    win.focus();
  });
  win.loadURL(`${APP_ORIGIN}/remote.html`);
  return win;
}

function createIndicatorWindow() {
  const area = screen.getPrimaryDisplay().workArea;
  const width = 480;
  const win = new BrowserWindow({
    width,
    height: 60,
    x: Math.round(area.x + (area.width - width) / 2),
    y: area.y + 12,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    closable: false,
    alwaysOnTop: true,
    skipTaskbar: false,
    show: false,
    title: 'MatuView',
    backgroundColor: '#ffffff',
    type: process.platform === 'linux' ? 'toolbar' : undefined,
    webPreferences: secureWebPreferences('indicator.js'),
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  return win;
}

module.exports = { APP_ORIGIN, createMainWindow, createRemoteWindow, createIndicatorWindow, hardenWebContents };

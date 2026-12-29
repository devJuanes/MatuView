'use strict';

const { createRemoteWindow } = require('../core/windowing');

/** One dedicated window per outgoing session, identified by the session request id. */
class RemoteWindows {
  constructor({ getMain, onClosed }) {
    this.getMain = getMain;
    this.onClosed = onClosed;
    this.windows = new Map();
  }

  get(id) {
    return this.windows.get(id) || null;
  }

  fromContents(contents) {
    for (const entry of this.windows.values()) {
      if (!entry.win.isDestroyed() && entry.win.webContents === contents) return entry;
    }
    return null;
  }

  open(id, title) {
    const existing = this.get(id);
    if (existing) return existing;
    const win = createRemoteWindow(this.getMain());
    const entry = { id, win, ready: false, queue: [], closing: false };
    this.windows.set(id, entry);
    if (title) win.setTitle(title);
    win.on('page-title-updated', (event) => event.preventDefault());

    const sync = () => this.send(id, 'window', { maximized: win.isMaximized(), fullscreen: win.isFullScreen() });
    for (const name of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) win.on(name, sync);
    win.on('close', (event) => {
      if (entry.closing) return;
      event.preventDefault();
      this.onClosed(id, '@reason.youEnded', 'ended');
      this.close(id);
    });
    win.on('closed', () => {
      if (this.windows.get(id) !== entry) return;
      this.windows.delete(id);
      if (!entry.closing) this.onClosed(id, '@reason.youEnded', 'ended');
    });
    win.webContents.on('render-process-gone', () => {
      if (!entry.closing) this.onClosed(id, '@reason.uiCrashed', 'failed');
    });
    win.webContents.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument && entry.ready && !entry.closing) this.onClosed(id, '@reason.uiReloaded', 'ended');
    });
    return entry;
  }

  markReady(entry) {
    entry.ready = true;
    entry.win.webContents.send('event', { type: 'window', data: { maximized: entry.win.isMaximized(), fullscreen: entry.win.isFullScreen() } });
    for (const message of entry.queue.splice(0)) entry.win.webContents.send('event', message);
  }

  send(id, type, data) {
    const entry = this.get(id);
    if (!entry || entry.win.isDestroyed()) return false;
    const message = { type, data };
    if (entry.ready) entry.win.webContents.send('event', message);
    else if (entry.queue.length < 512) entry.queue.push(message);
    else this.onClosed(id, '@reason.uiCrashed', 'failed');
    return true;
  }

  broadcast(type, data) {
    for (const id of this.windows.keys()) this.send(id, type, data);
  }

  focus(id) {
    const entry = this.get(id);
    if (!entry || entry.win.isDestroyed()) return;
    if (entry.win.isMinimized()) entry.win.restore();
    entry.win.show();
    entry.win.focus();
  }

  close(id) {
    const entry = this.windows.get(id);
    if (!entry) return;
    this.windows.delete(id);
    entry.closing = true;
    entry.queue = [];
    if (!entry.win.isDestroyed()) {
      entry.win.hide();
      // Let an in-flight IPC reply or final emit settle before tearing the window down.
      setImmediate(() => { if (!entry.win.isDestroyed()) entry.win.destroy(); });
    }
  }

  closeAll() {
    for (const id of [...this.windows.keys()]) this.close(id);
  }
}

module.exports = { RemoteWindows };

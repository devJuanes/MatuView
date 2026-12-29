'use strict';

const { nativeTheme } = require('electron');
const i18n = require('../../shared/i18n');
const { createIndicatorWindow, APP_ORIGIN } = require('../core/windowing');

class Indicator {
  constructor() {
    this.win = null;
  }

  async show() {
    if (this.win && !this.win.isDestroyed()) return;
    const win = createIndicatorWindow();
    this.win = win;
    this.loading = win.loadURL(`${APP_ORIGIN}/indicator.html`).then(() => {
      if (!win.isDestroyed()) {
        win.setTitle(`MatuView · ${i18n.t('indicator.window')}`);
        win.showInactive();
      }
    });
    await this.loading;
  }

  get contents() {
    return this.win && !this.win.isDestroyed() ? this.win.webContents : null;
  }

  update(state) {
    const contents = this.contents;
    if (!contents) return;
    const send = () => {
      if (contents.isDestroyed()) return;
      this.win?.setTitle(`MatuView · ${i18n.t('indicator.window')}`);
      contents.send('indicator:state', { ...state, theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light', language: i18n.language, strings: i18n.strings('indicator.') });
    };
    if (contents.isLoading()) contents.once('did-finish-load', send);
    else send();
  }

  hide() {
    const win = this.win;
    this.win = null;
    if (win && !win.isDestroyed()) win.destroy();
  }
}

module.exports = { Indicator };

'use strict';

const { Tray, Menu, nativeImage } = require('electron');
const { ICON } = require('../core/windowing');
const { t } = require('../../shared/i18n');

/** Discreet tray presence while this computer is being shared. The session controls live in the app header. */
class Indicator {
  constructor(actions = {}) {
    this.actions = actions;
    this.tray = null;
    this.key = '';
  }

  show() {
    if (this.tray) return;
    try {
      const size = process.platform === 'win32' ? 16 : 22;
      this.tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: size, height: size }));
      this.tray.setToolTip('MatuView');
      this.tray.on('click', () => this.actions.show?.());
    } catch (err) {
      console.warn('tray:', err.message);
      this.tray = null;
    }
  }

  update(state) {
    if (!this.tray || !state?.peer) return;
    const controlling = state.control === 'granted';
    const label = t(controlling ? 'indicator.controlling' : 'indicator.viewing', { name: state.peer.name });
    const key = `${label}|${state.control}`;
    if (key === this.key) return;
    this.key = key;
    this.tray.setToolTip(label.slice(0, 120));
    this.tray.setContextMenu(Menu.buildFromTemplate([
      { label, enabled: false },
      { type: 'separator' },
      { label: t('indicator.open'), click: () => this.actions.show?.() },
      ...(state.control !== 'off' ? [{ label: t('indicator.revoke'), click: () => this.actions.revoke?.() }] : []),
      { label: t('indicator.end'), click: () => this.actions.end?.() },
    ]));
  }

  hide() {
    if (this.tray && !this.tray.isDestroyed()) this.tray.destroy();
    this.tray = null;
    this.key = '';
  }
}

module.exports = { Indicator };

'use strict';

const { execFile } = require('node:child_process');
const { lookup } = require('./keymap');
const { keyed } = require('../../../shared/validation');

function detectBackend() {
  if (process.platform === 'win32') return 'windows';
  if (process.platform === 'darwin') return 'macos';
  if (process.platform === 'linux') {
    if (process.env.XDG_SESSION_TYPE === 'wayland' || process.env.WAYLAND_DISPLAY) return 'wayland';
    if (process.env.DISPLAY) return 'x11';
  }
  return null;
}

const PORTAL_PROBE = [
  'import warnings; warnings.filterwarnings("ignore")',
  'from gi.repository import Gio, GLib',
  'bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)',
  'bus.call_sync("org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop", "org.freedesktop.DBus.Properties", "Get",',
  '  GLib.Variant("(ss)", ("org.freedesktop.portal.RemoteDesktop", "AvailableDeviceTypes")), None, Gio.DBusCallFlags.NONE, 4000, None)',
].join('\n');

/** Confirms that the libraries or portals needed for input injection are present on this machine. */
async function probeBackend(kind) {
  try {
    if (kind === 'wayland') {
      return await new Promise((resolve) => {
        execFile('python3', ['-c', PORTAL_PROBE], { timeout: 6000, windowsHide: true }, (err, _out, stderr) => {
          if (!err) return resolve(null);
          if (err.code === 'ENOENT') return resolve('python');
          if (/ModuleNotFoundError|ImportError|ValueError: Namespace/.test(String(stderr))) return resolve('python');
          return resolve('portal');
        });
      });
    }
    if (kind === 'windows') require('koffi').load('user32.dll');
    if (kind === 'macos') require('koffi');
    if (kind === 'x11') {
      const koffi = require('koffi');
      koffi.load('libX11.so.6');
      koffi.load('libXtst.so.6');
    }
    return kind ? null : 'unsupported';
  } catch {
    return 'libraries';
  }
}

class InputController {
  constructor() {
    this.kind = detectBackend();
    this.backend = null;
    this.pending = null;
    this.keys = new Set();
    this.buttons = new Set();
    this.generation = 0;
  }

  async probe() {
    this.problem = await probeBackend(this.kind);
    if (this.problem) this.kind = null;
    return this.describe();
  }

  describe() {
    return {
      backend: this.kind,
      available: Boolean(this.kind),
      problem: this.kind ? null : (this.problem || 'unsupported'),
    };
  }

  async enable(display, onLost) {
    this.disable();
    const generation = ++this.generation;
    let backend;
    switch (this.kind) {
      case 'windows':
        backend = new (require('./windows').WindowsInput)(display);
        break;
      case 'macos': {
        const { systemPreferences } = require('electron');
        if (!systemPreferences.isTrustedAccessibilityClient(true)) {
          throw keyed('input.err.accessibility');
        }
        backend = new (require('./macos').MacInput)(display);
        break;
      }
      case 'x11':
        backend = new (require('./x11').X11Input)(display);
        break;
      case 'wayland': {
        backend = new (require('./wayland').WaylandInput)();
        this.pending = backend;
        try {
          await backend.start(() => {
            if (this.backend === backend) {
              this.disable();
              onLost();
            }
          });
        } catch (err) {
          backend.close();
          throw err;
        } finally {
          if (this.pending === backend) this.pending = null;
        }
        break;
      }
      default:
        throw keyed('input.unavailable');
    }
    if (generation !== this.generation) {
      backend.close();
      throw keyed('input.err.cancelled');
    }
    this.backend = backend;
  }

  get enabled() {
    return Boolean(this.backend);
  }

  handle(e) {
    const b = this.backend;
    if (!b) return;
    try {
      switch (e.t) {
        case 'move':
          b.move(e.x, e.y);
          break;
        case 'button':
          if (!e.down && !this.buttons.has(e.b)) return;
          b.move(e.x, e.y);
          if (e.down) this.buttons.add(e.b); else this.buttons.delete(e.b);
          b.button(e.b, e.down);
          break;
        case 'wheel':
          b.wheel(e.dx, e.dy);
          break;
        case 'key': {
          const map = lookup(e.code);
          if (!map) return;
          if (!e.down && !this.keys.has(e.code)) return;
          if (e.down) this.keys.add(e.code); else this.keys.delete(e.code);
          b.key(e.code, map, e.down);
          break;
        }
        case 'reset':
          this.releaseAll();
          break;
      }
    } catch (err) {
      console.error('input error', err);
    }
  }

  releaseAll() {
    if (!this.backend) return;
    for (const code of this.keys) this.backend.key(code, lookup(code), false);
    for (const btn of this.buttons) this.backend.button(btn, false);
    this.keys.clear();
    this.buttons.clear();
  }

  disable() {
    this.generation++;
    if (this.pending) {
      this.pending.close();
      this.pending = null;
    }
    if (!this.backend) return;
    try {
      this.releaseAll();
      this.backend.close();
    } finally {
      this.backend = null;
    }
  }
}

module.exports = { InputController, detectBackend };

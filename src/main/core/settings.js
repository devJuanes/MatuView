'use strict';

const fs = require('node:fs');
const { JsonStore } = require('./json-store');
const v = require('../../shared/validation');
const { LANGUAGES } = require('../../shared/i18n');

const QUALITIES = {
  low: { width: 1280, height: 800, fps: 20, bitrate: 2_000_000 },
  balanced: { width: 1920, height: 1200, fps: 30, bitrate: 6_000_000 },
  high: { width: 2560, height: 1600, fps: 30, bitrate: 12_000_000 },
};
const POLICIES = ['ask', 'pin', 'authorized', 'deny'];
const LEGACY_POLICIES = { anyone: 'ask', nobody: 'deny' };
const LOCK_TIMEOUTS = [0, 1, 5, 10, 15, 30];
const FILE_RECEIVE = ['ask', 'trusted'];
const FILE_LIMITS = [100, 500, 1024, 4096];
// Infrastructure options that older versions stored as user preferences.
const REMOVED = ['serverUrl', 'iceMode', 'customIce', 'relayOnly', 'autoConnect'];

const SCHEMA = {
  deviceName: (x) => v.text(x, 'Nombre del dispositivo', { max: 48 }),
  accessPolicy: (x) => v.oneOf(LEGACY_POLICIES[x] || x, 'accessPolicy', POLICIES),
  unattended: (x) => v.boolean(x, 'unattended'),
  quality: (x) => v.oneOf(x, 'quality', Object.keys(QUALITIES)),
  allowControl: (x) => v.boolean(x, 'allowControl'),
  allowFiles: (x) => v.boolean(x, 'allowFiles'),
  fileReceive: (x) => v.oneOf(x, 'fileReceive', FILE_RECEIVE),
  fileLimitMb: (x) => v.oneOf(Number(x), 'fileLimitMb', FILE_LIMITS),
  downloadsDir: (x) => v.string(x, 'downloadsDir', { min: 1, max: 1024 }),
  theme: (x) => v.oneOf(x, 'theme', ['light', 'dark', 'system']),
  language: (x) => v.oneOf(x, 'language', LANGUAGES),
  onboarding: (x) => v.oneOf(x, 'onboarding', ['welcome', 'setup', 'done']),
  lockEnabled: (x) => v.boolean(x, 'lockEnabled'),
  notifications: (x) => v.boolean(x, 'notifications'),
  notificationSound: (x) => v.boolean(x, 'notificationSound'),
  autoLockMinutes: (x) => v.oneOf(Number(x), 'autoLockMinutes', LOCK_TIMEOUTS),
};

class Settings {
  constructor(file, { deviceName, downloadsDir, language = 'es', secrets = null }) {
    const defaults = {
      deviceName: (deviceName || 'MatuView PC').slice(0, 48),
      accessPolicy: 'ask',
      unattended: false,
      quality: 'balanced',
      allowControl: true,
      allowFiles: true,
      fileReceive: 'ask',
      fileLimitMb: 4096,
      downloadsDir,
      theme: 'light',
      language: fs.existsSync(file) ? 'es' : language,
      onboarding: 'welcome',
      lockEnabled: true,
      autoLockMinutes: 10,
      notifications: true,
      notificationSound: true,
    };
    this.store = new JsonStore(file, {});
    this.values = { ...defaults };
    const stored = { ...this.store.data };
    this.legacy = !('onboarding' in stored);
    for (const [key, check] of Object.entries(SCHEMA)) {
      if (key in stored) {
        try { this.values[key] = check(stored[key]); } catch { /* keep default */ }
      }
    }
    if (REMOVED.some((key) => key in stored)) this.persist();
    if (secrets?.get('turn')) secrets.set('turn', null).catch((err) => console.error(err));
  }

  get() {
    return structuredClone(this.values);
  }

  update(patch) {
    const next = { ...this.values };
    for (const [key, value] of Object.entries(v.object(patch, 'configuración'))) {
      if (!Object.hasOwn(SCHEMA, key)) v.error('errors.notAllowed');
      if (key === 'deviceName' && (typeof value !== 'string' || !value.trim())) v.error('errors.deviceName');
      next[key] = SCHEMA[key](value);
    }
    if (next.accessPolicy !== 'authorized') next.unattended = false;
    this.values = next;
    this.persist();
    return this.get();
  }

  persist() {
    this.store.write(this.values);
  }

  quality() {
    return QUALITIES[this.values.quality];
  }
}

module.exports = { Settings, QUALITIES, POLICIES, LOCK_TIMEOUTS, FILE_RECEIVE, FILE_LIMITS };

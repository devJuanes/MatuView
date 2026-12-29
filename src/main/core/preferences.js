'use strict';

const v = require('../../shared/validation');
const { checkFormat } = require('../services/security/pin');

const GENERAL = ['deviceName', 'quality', 'allowControl', 'allowFiles', 'fileReceive', 'fileLimitMb', 'theme', 'language', 'notifications', 'notificationSound'];
const SECURITY = ['accessPolicy', 'unattended', 'lockEnabled', 'autoLockMinutes'];

/** Single entry point for every user preference. Secrets live in SecretStore. */
class Preferences {
  constructor({ settings, pin, legacyOnboarded = false }) {
    this.settings = settings;
    this.pin = pin;
    if (legacyOnboarded && settings.legacy) settings.update({ onboarding: 'done' });
    if (!pin.configured) this.dropPinDependent();
  }

  get() {
    const s = this.settings.get();
    return { ...s, onboarded: s.onboarding === 'done', pin: this.pin.state() };
  }

  updateGeneral(patch) {
    v.object(patch, 'preferences');
    for (const key of Object.keys(patch)) if (!GENERAL.includes(key)) v.error('errors.notAllowed');
    return this.settings.update(patch);
  }

  beginSetup() {
    if (this.settings.values.onboarding === 'welcome') this.settings.update({ onboarding: 'setup' });
    return this.get();
  }

  async updateSetup(patch) {
    if (this.settings.values.onboarding !== 'setup') v.error('errors.notAllowed');
    v.object(patch, 'setup');
    const values = {};
    for (const [key, value] of Object.entries(patch)) {
      if (key === 'theme' || key === 'language') values[key] = value;
      else if (key !== 'pin') v.error('errors.notAllowed');
    }
    if (Object.keys(values).length) this.settings.update(values);
    if ('pin' in patch) {
      if (patch.pin === null) await this.pin.clear();
      else {
        checkFormat(patch.pin);
        if (this.pin.configured) await this.pin.clear();
        await this.pin.setup(patch.pin);
        this.settings.update({ lockEnabled: true });
      }
    }
    return this.get();
  }

  completeSetup() {
    if (this.settings.values.onboarding === 'setup') this.settings.update({ onboarding: 'done' });
    return this.get();
  }

  async updateSecurity(input, confirmUnattended) {
    const { changes, pin } = v.object(input, 'security');
    v.object(changes, 'changes');
    for (const key of Object.keys(changes)) if (!SECURITY.includes(key)) v.error('errors.notAllowed');
    const current = this.settings.get();
    const next = { ...current, ...changes };
    if ((next.accessPolicy === 'pin' || next.unattended || changes.lockEnabled === true) && !this.pin.configured) v.error('errors.pinMissing');
    if (next.unattended && next.accessPolicy !== 'authorized') v.error('errors.unattendedPolicy');
    const weakens = (current.accessPolicy !== 'ask' && next.accessPolicy === 'ask')
      || (current.accessPolicy === 'pin' && next.accessPolicy !== 'pin')
      || (current.accessPolicy === 'deny' && next.accessPolicy !== 'deny')
      || (current.lockEnabled && changes.lockEnabled === false)
      || (!current.unattended && next.unattended);
    if (weakens && this.pin.configured) await this.pin.verify(pin);
    if (!current.unattended && next.unattended && !(await confirmUnattended())) return false;
    this.settings.update(changes);
    return true;
  }

  dropPinDependent() {
    const s = this.settings.get();
    const patch = {};
    if (s.accessPolicy === 'pin') patch.accessPolicy = 'ask';
    if (s.unattended) patch.unattended = false;
    if (Object.keys(patch).length) this.settings.update(patch);
  }
}

module.exports = { Preferences };

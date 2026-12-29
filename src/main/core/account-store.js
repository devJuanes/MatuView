'use strict';

const { JsonStore } = require('./json-store');

// Account metadata in account.json; session tokens only in the protected secret store.
class AccountStore {
  constructor(file, secrets) {
    this.store = new JsonStore(file, { lastEmail: '' });
    this.secrets = secrets;
    this.legacyOnboarded = this.store.data.onboarded === true;
    this.legacySession = this.store.data.session || null;
  }

  get lastEmail() { return typeof this.store.data.lastEmail === 'string' ? this.store.data.lastEmail : ''; }
  get canRemember() { return this.secrets.protected; }

  async migrate() {
    if (!('onboarded' in this.store.data) && !('session' in this.store.data)) return;
    if (this.legacySession?.token && this.canRemember) {
      try { await this.saveSession({ token: await this.secrets.vault.decrypt(this.legacySession.token), expiresAt: this.legacySession.expiresAt }); } catch { /* discard */ }
    }
    this.legacySession = null;
    this.store.write({ lastEmail: this.lastEmail });
  }

  setLastEmail(value) {
    this.store.write({ lastEmail: value });
  }

  async saveSession({ token, expiresAt, refreshToken = null }) {
    if (!this.canRemember) return false;
    await this.secrets.set('session', { token, expiresAt, refreshToken });
    return true;
  }

  readSession() {
    return this.canRemember ? this.secrets.get('session') : null;
  }

  async clearSession() {
    if (this.secrets.get('session')) await this.secrets.set('session', null);
  }
}

module.exports = { AccountStore };

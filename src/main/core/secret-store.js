'use strict';

const { JsonStore } = require('./json-store');

// Local secrets, kept apart from ordinary preferences and sealed with safeStorage when available.
class SecretStore {
  constructor(file, vault) {
    this.file = new JsonStore(file, { protection: 'none', data: {} });
    this.vault = vault;
    this.values = {};
  }

  get protected() {
    return Boolean(this.vault.available);
  }

  async load() {
    const saved = this.file.data;
    if (saved.protection === 'os') {
      this.values = JSON.parse(await this.vault.decrypt(saved.data));
    } else if (saved.protection === 'file') {
      this.values = saved.data || {};
      if (this.protected) await this.save();
    }
    return this;
  }

  get(name) {
    return this.values[name] ?? null;
  }

  async set(name, value) {
    if (value === null || value === undefined) delete this.values[name];
    else this.values[name] = value;
    await this.save();
  }

  save() {
    const run = async () => {
      if (this.protected) this.file.write({ protection: 'os', data: await this.vault.encrypt(JSON.stringify(this.values)) });
      else this.file.write({ protection: 'file', data: this.values });
    };
    this.queue = (this.queue || Promise.resolve()).then(run, run);
    return this.queue;
  }
}

module.exports = { SecretStore };

'use strict';

const fs = require('node:fs');
const path = require('node:path');

class DeviceRegistry {
  constructor(dataDir) {
    this.file = dataDir ? path.join(dataDir, 'devices.json') : null;
    this.devices = new Map();
    this.online = new Map();
    if (this.file && fs.existsSync(this.file)) {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      for (const device of saved) this.devices.set(device.id, device);
    }
  }

  get(id) {
    return this.devices.get(id) || null;
  }

  bind(device) {
    const existing = this.devices.get(device.id);
    if (existing && existing.publicKey !== device.publicKey) return false;
    const now = new Date().toISOString();
    this.devices.set(device.id, { ...existing, ...device, firstSeen: existing ? existing.firstSeen : now, lastSeen: now });
    this.scheduleSave();
    return true;
  }

  touch(id) {
    const device = this.devices.get(id);
    if (!device) return;
    device.lastSeen = new Date().toISOString();
    this.scheduleSave();
  }

  attach(id, client) {
    this.online.set(id, client);
  }

  detach(id, client) {
    if (this.online.get(id) === client) this.online.delete(id);
  }

  connection(id) {
    return this.online.get(id) || null;
  }

  scheduleSave() {
    if (!this.file || this.timer) return;
    this.timer = setTimeout(() => this.flush(), 500);
    this.timer.unref();
  }

  flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify([...this.devices.values()], null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}

module.exports = { DeviceRegistry };

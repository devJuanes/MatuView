'use strict';

const { JsonStore } = require('./json-store');
const { fingerprint } = require('../../shared/crypto');
const v = require('../../shared/validation');

class DeviceBook {
  constructor(file, selfId) {
    this.selfId = selfId;
    this.store = new JsonStore(file, { devices: [], known: {} });
    if (!Array.isArray(this.store.data.devices)) this.store.data.devices = [];
    if (!this.store.data.known) this.store.data.known = {};
  }

  list() {
    return this.store.data.devices.map((d) => ({ ...d, fingerprint: d.publicKey ? fingerprint(d.publicKey) : null }));
  }

  get(id) {
    return this.store.data.devices.find((d) => d.id === id) || null;
  }

  pinnedKey(id) {
    return this.store.data.known[id] || this.get(id)?.publicKey || null;
  }

  /** Returns false when a previously seen device presents a different key. */
  checkKey(id, publicKey) {
    const pinned = this.pinnedKey(id);
    return !pinned || pinned === publicKey;
  }

  remember(peer) {
    const { known } = this.store.data;
    known[peer.id] = peer.publicKey;
    const entry = this.get(peer.id);
    if (entry) {
      entry.publicKey = peer.publicKey;
      entry.platform = peer.platform;
      entry.name = peer.name;
    }
    this.save();
  }

  isAuthorized(peer) {
    const entry = this.get(peer.id);
    return Boolean(entry && entry.authorized && entry.publicKey === peer.publicKey);
  }

  /** A trusted device connects, takes control and exchanges files without asking. */
  isTrusted(peer) {
    const entry = this.get(peer.id);
    return Boolean(entry && entry.trusted === true && entry.authorized && entry.publicKey && entry.publicKey === peer.publicKey && this.pinnedKey(peer.id) === peer.publicKey);
  }

  setTrusted(id, trusted) {
    const entry = this.require(id);
    v.boolean(trusted, 'trusted');
    if (trusted) this.setAuthorized(id, true);
    entry.trusted = trusted;
    this.save();
  }

  add({ id, alias, peer } = {}) {
    v.deviceId(id);
    if (id === this.selfId) v.error('errors.selfDevice');
    if (this.get(id)) v.error('errors.deviceExists');
    if (this.store.data.devices.length >= 200) v.error('errors.deviceLimit');
    const known = this.store.data.known[id] || null;
    this.store.data.devices.unshift({
      id,
      alias: alias ? v.text(alias, 'Alias', { max: 48 }) : '',
      name: peer?.name || '',
      platform: peer?.platform || '',
      publicKey: known,
      authorized: false,
      trusted: false,
      addedAt: new Date().toISOString(),
    });
    this.save();
    return this.get(id);
  }

  rename(id, alias) {
    const entry = this.require(id);
    entry.alias = alias ? v.text(alias, 'Alias', { max: 48 }) : '';
    this.save();
  }

  setAuthorized(id, authorized) {
    const entry = this.require(id);
    const key = this.store.data.known[id];
    if (authorized && !key) {
      v.error('errors.deviceUnlinked');
    }
    if (authorized) entry.publicKey = key;
    entry.authorized = v.boolean(authorized, 'authorized');
    if (!authorized) entry.trusted = false;
    this.save();
  }

  remove(id) {
    this.require(id);
    this.store.data.devices = this.store.data.devices.filter((d) => d.id !== id);
    this.save();
  }

  forget(id) {
    v.deviceId(id);
    delete this.store.data.known[id];
    const entry = this.get(id);
    if (entry) {
      entry.publicKey = null;
      entry.authorized = false;
      entry.trusted = false;
    }
    this.save();
  }

  require(id) {
    const entry = this.get(v.deviceId(id));
    if (!entry) v.error('errors.deviceMissing');
    return entry;
  }

  save() {
    this.store.write();
  }
}

module.exports = { DeviceBook };

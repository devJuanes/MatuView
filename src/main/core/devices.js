'use strict';

const { JsonStore } = require('./json-store');
const { fingerprint } = require('../../shared/crypto');
const v = require('../../shared/validation');

class DeviceBook {
  constructor(file, selfId) {
    this.selfId = selfId;
    this.store = new JsonStore(file, { devices: [], known: {}, peers: {} });
    if (!Array.isArray(this.store.data.devices)) this.store.data.devices = [];
    if (!this.store.data.known) this.store.data.known = {};
    if (!this.store.data.peers || typeof this.store.data.peers !== 'object') this.store.data.peers = {};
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
    const { known, peers } = this.store.data;
    known[peer.id] = peer.publicKey;
    peers[peer.id] = { name: peer.name || '', platform: peer.platform || '', seenAt: new Date().toISOString() };
    const entry = this.get(peer.id);
    if (entry) {
      entry.publicKey = peer.publicKey;
      entry.platform = peer.platform;
      entry.name = peer.name;
    }
    this.save();
  }

  /** Recovers names for keys pinned by versions that only kept them in the history. */
  backfill(history) {
    const { known, peers } = this.store.data;
    let changed = false;
    for (const h of history) {
      if (!known[h.peerId] || peers[h.peerId] || !h.peerName) continue;
      peers[h.peerId] = { name: h.peerName, platform: h.platform || '', seenAt: h.startedAt || '' };
      changed = true;
    }
    if (changed) this.save();
  }

  describe(id, history = [], live = null) {
    if (live?.id === id) return { name: live.name || '', platform: live.platform || '' };
    const peer = this.store.data.peers[id];
    if (peer?.name) return { name: peer.name, platform: peer.platform || '' };
    const past = history.find((h) => h.peerId === id && h.peerName);
    return past ? { name: past.peerName, platform: past.platform || '' } : null;
  }

  /** Every verified peer that is not saved yet, newest first. */
  candidates(history = [], live = null) {
    const { known, peers } = this.store.data;
    const lastSeen = new Map();
    for (const h of history) if (!lastSeen.has(h.peerId)) lastSeen.set(h.peerId, Date.parse(h.startedAt) || 0);
    const when = (id) => (live?.id === id ? Infinity : Math.max(Date.parse(peers[id]?.seenAt) || 0, lastSeen.get(id) || 0));
    return Object.keys(known)
      .filter((id) => known[id] && id !== this.selfId && !this.get(id))
      .sort((a, b) => (when(b) - when(a)) || 0)
      .slice(0, 200)
      .map((id) => ({ id, name: '', platform: '', ...this.describe(id, history, live) }));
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
    const info = peer?.name ? peer : this.store.data.peers[id] || peer;
    this.store.data.devices.unshift({
      id,
      alias: alias ? v.text(alias, 'Alias', { max: 48 }) : '',
      name: info?.name || '',
      platform: info?.platform || '',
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
    const entry = this.require(id);
    const { known, peers } = this.store.data;
    if (known[id] && !peers[id] && entry.name) peers[id] = { name: entry.name, platform: entry.platform || '', seenAt: entry.addedAt || '' };
    this.store.data.devices = this.store.data.devices.filter((d) => d.id !== id);
    this.save();
  }

  forget(id) {
    v.deviceId(id);
    delete this.store.data.known[id];
    delete this.store.data.peers[id];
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

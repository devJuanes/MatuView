'use strict';

const { JsonStore } = require('./json-store');

class RecordList {
  constructor(file, limit = 500) {
    this.store = new JsonStore(file, []);
    if (!Array.isArray(this.store.data)) this.store.data = [];
    this.limit = limit;
  }

  list() {
    return this.store.data;
  }

  get(id) {
    return this.store.data.find((item) => item.id === id) || null;
  }

  add(record) {
    this.store.write([record, ...this.store.data].slice(0, this.limit));
    return record;
  }

  remove(id) {
    this.store.write(this.store.data.filter((item) => item.id !== id));
  }

  /** Merges server history with local entries, keeping local details for the same session. */
  merge(remote) {
    const local = new Map(this.store.data.map((item) => [item.id, item]));
    const merged = remote.map((entry) => {
      const mine = local.get(entry.id);
      local.delete(entry.id);
      if (!mine) return entry;
      return { ...entry, ...mine, peerName: mine.peerName || entry.peerName, platform: mine.platform || entry.platform, control: Boolean(mine.control || entry.control), synced: true };
    });
    const oldest = remote.length ? Math.min(...remote.map((e) => Date.parse(e.startedAt))) : Infinity;
    for (const item of local.values()) {
      // Entries that only exist locally (offline attempts) stay; entries removed elsewhere go away.
      if (!item.synced || Date.parse(item.startedAt) < oldest) merged.push(item);
    }
    merged.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
    this.store.write(merged.slice(0, this.limit));
  }

  clear() {
    this.store.write([]);
  }
}

module.exports = { RecordList };

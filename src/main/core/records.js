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

  clear() {
    this.store.write([]);
  }
}

module.exports = { RecordList };

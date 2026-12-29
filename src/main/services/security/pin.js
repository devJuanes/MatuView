'use strict';

const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { EventEmitter } = require('node:events');
const v = require('../../../shared/validation');

const scrypt = promisify(crypto.scrypt);
const PARAMS = { N: 2 ** 15, r: 8, p: 1 };
const MAX_ATTEMPTS = 5;

function checkFormat(pin) {
  if (typeof pin !== 'string' || !/^\d{4,8}$/.test(pin)) v.error('errors.pinFormat');
  return pin;
}

function derive(pin, salt, params) {
  return scrypt(pin, salt, 32, { ...params, maxmem: 64 * 1024 * 1024 });
}

class PinService extends EventEmitter {
  constructor(secrets) {
    super();
    this.secrets = secrets;
    this.locked = false;
    this.busy = Promise.resolve();
    this.activeSince = Date.now();
  }

  get record() { return this.secrets.get('pin'); }
  get configured() { return Boolean(this.record?.hash); }

  state() {
    const until = this.record?.lockedUntil || 0;
    return {
      configured: this.configured,
      locked: this.locked,
      retryAt: until > Date.now() ? until : 0,
      secureStorage: this.secrets.protected,
    };
  }

  publish() { this.emit('change', this.state()); }

  async write(pin) {
    checkFormat(pin);
    const salt = crypto.randomBytes(16);
    const hash = await derive(pin, salt, PARAMS);
    await this.secrets.set('pin', { salt: salt.toString('base64'), hash: hash.toString('base64'), params: PARAMS, failures: 0, lockedUntil: 0 });
    this.activeSince = Date.now();
  }

  async setup(pin) {
    if (this.configured) v.error('errors.pinExists');
    await this.write(pin);
    this.publish();
  }

  verify(pin) {
    const attempt = async () => {
      const record = this.record;
      if (!record?.hash) v.error('errors.pinMissing');
      const now = Date.now();
      if (record.lockedUntil > now) v.error('errors.pinThrottled', { seconds: Math.ceil((record.lockedUntil - now) / 1000) });
      let ok = false;
      if (typeof pin === 'string' && /^\d{4,8}$/.test(pin)) {
        const expected = Buffer.from(record.hash, 'base64');
        const actual = await derive(pin, Buffer.from(record.salt, 'base64'), record.params || PARAMS);
        ok = expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
      }
      if (!ok) {
        const failures = (record.failures || 0) + 1;
        const delay = failures >= MAX_ATTEMPTS ? Math.min(15 * 60, 30 * 2 ** (failures - MAX_ATTEMPTS)) * 1000 : 0;
        await this.secrets.set('pin', { ...record, failures, lockedUntil: delay ? Date.now() + delay : 0 });
        this.publish();
        if (delay) v.error('errors.pinThrottled', { seconds: delay / 1000 });
        v.error('errors.pinWrong');
      }
      if (record.failures) await this.secrets.set('pin', { ...record, failures: 0, lockedUntil: 0 });
      this.activeSince = Date.now();
      return true;
    };
    const result = this.busy.then(attempt, attempt);
    this.busy = result.catch(() => {});
    return result;
  }

  async change(current, next) {
    checkFormat(next);
    await this.verify(current);
    await this.write(next);
    this.publish();
  }

  async remove(current) {
    await this.verify(current);
    await this.clear();
  }

  async clear() {
    await this.secrets.set('pin', null);
    this.locked = false;
    this.publish();
  }

  lock() {
    if (!this.configured) v.error('errors.pinMissing');
    if (this.locked) return this.state();
    this.locked = true;
    this.publish();
    return this.state();
  }

  async unlock(pin) {
    await this.verify(pin);
    this.locked = false;
    this.publish();
    return this.state();
  }

  release() {
    if (!this.locked) return;
    this.locked = false;
    this.publish();
  }
}

module.exports = { PinService, checkFormat };

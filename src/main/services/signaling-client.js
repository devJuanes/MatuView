'use strict';

const { EventEmitter } = require('node:events');
const crypto = require('node:crypto');
const WebSocket = require('ws');
const P = require('../../shared/protocol');

const FATAL = {
  4003: '@server.identity',
  4004: '@server.account',
  4005: '@server.revoked',
  4009: '@server.conflict',
  4010: '@server.replaced',
};

class SignalingClient extends EventEmitter {
  constructor(identity, getDeviceInfo, { accountToken = () => null, resume = () => null } = {}) {
    super();
    this.identity = identity;
    this.getDeviceInfo = getDeviceInfo;
    this.accountToken = accountToken;
    this.resume = resume;
    this.ws = null;
    this.status = { state: 'offline', detail: '' };
    this.attempt = 0;
    this.enabled = false;
    this.requests = new Map();
  }

  setStatus(state, detail = '', extra = {}) {
    this.status = { state, detail, ...extra };
    this.emit('status', this.status);
  }

  connect(url) {
    this.disconnect();
    this.url = url;
    this.enabled = true;
    this.attempt = 0;
    this.open();
  }

  open() {
    this.setStatus('connecting');
    const ws = new WebSocket(this.url, {
      handshakeTimeout: 10000, maxPayload: P.MAX_SIGNAL_SIZE, perMessageDeflate: false, minVersion: 'TLSv1.2', followRedirects: false,
    });
    this.ws = ws;
    let failure = '';
    let ping = Date.now();

    const watchdog = setInterval(() => {
      if (Date.now() - ping > 50000) ws.terminate();
    }, 10000);
    ws.on('ping', () => { ping = Date.now(); });

    ws.on('message', (raw) => {
      if (this.ws !== ws) return;
      ping = Date.now();
      let msg;
      try { msg = P.parseJson(raw); } catch { return ws.terminate(); }
      if (msg.type === 'challenge') {
        if (msg.version !== P.PROTOCOL_VERSION) {
          failure = '@server.serverVersion';
          return ws.close();
        }
        const { name, platform, version } = this.getDeviceInfo();
        const resume = this.resume();
        const accountToken = this.accountToken();
        ws.send(JSON.stringify({
          type: 'register',
          id: this.identity.id,
          name,
          platform,
          version,
          publicKey: this.identity.publicKey,
          signature: this.identity.sign(P.registrationMessage(this.identity.id, msg.nonce)),
          ...(accountToken ? { accountToken } : {}),
          ...(resume ? { resume } : {}),
        }));
        return undefined;
      }
      if (msg.type === 'registered') {
        this.attempt = 0;
        this.refreshed = false;
        this.setStatus('online', '', { turn: Boolean(msg.turn), since: new Date().toISOString() });
        this.emit('ready');
        return undefined;
      }
      if (msg.type === 'error') {
        if (this.status.state !== 'online') failure = msg.code === 'internal' ? '@server.unavailable' : '@server.failed';
        else this.rejectRequests();
      }
      const waiter = this.requests.get(`${msg.type}:${msg.id}`);
      if (waiter) {
        waiter.resolve(msg);
        return undefined;
      }
      this.emit('message', msg);
      return undefined;
    });

    ws.on('error', (err) => {
      failure = failure || this.describe(err);
    });

    ws.on('close', (code) => {
      clearInterval(watchdog);
      if (this.ws !== ws) return;
      this.ws = null;
      this.rejectRequests();
      const fatal = FATAL[code];
      this.emit('closed', { retrying: this.enabled && !fatal });
      if (!this.enabled) return;
      if (fatal) {
        this.enabled = false;
        this.setStatus('error', fatal);
        if (code === 4004) this.emit('revoked');
        return;
      }
      if (code === 4002 && !this.refreshed) {
        this.refreshed = true;
        this.setStatus('connecting');
        Promise.resolve().then(() => this.onExpired?.()).catch(() => {}).finally(() => {
          if (this.enabled && !this.ws) this.timer = setTimeout(() => this.open(), 500);
        });
        return;
      }
      const delay = Math.min(30000, 1000 * 2 ** this.attempt++) + Math.floor(Math.random() * 500);
      this.setStatus('error', failure || '@server.serverLost', { retryIn: delay });
      this.timer = setTimeout(() => {
        this.refreshed = false;
        this.open();
      }, delay);
    });
  }

  describe(err) {
    if (err.code === 'ECONNREFUSED') return '@server.refused';
    if (err.code === 'ENOTFOUND' || err.code === 'EAI_AGAIN') return '@server.notFound';
    if (/certificate|SSL|TLS/i.test(err.message)) return '@server.tls';
    return '@server.failed';
  }

  send(msg) {
    if (!this.ws || this.status.state !== 'online') return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  /** Sends a message and waits for its reply, matched by type and id. */
  request(type, replyType, fields = {}, timeoutMs = 6000) {
    const id = fields.id || crypto.randomBytes(12).toString('base64url');
    const key = `${replyType}:${id}`;
    const existing = this.requests.get(key);
    if (existing) return existing.promise;
    if (!this.send({ type, ...fields, id })) return Promise.reject(new Error('offline'));
    const entry = {};
    entry.promise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => entry.reject(new Error('timeout')), timeoutMs);
      entry.resolve = (value) => { clearTimeout(timer); this.requests.delete(key); resolve(value); };
      entry.reject = (err) => { clearTimeout(timer); this.requests.delete(key); reject(err); };
    });
    this.requests.set(key, entry);
    return entry.promise;
  }

  rejectRequests() {
    for (const entry of [...this.requests.values()]) entry.reject(new Error('closed'));
  }

  disconnect() {
    this.enabled = false;
    clearTimeout(this.timer);
    this.rejectRequests();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.close(1000);
      this.emit('closed', { retrying: false });
    }
    this.setStatus('offline');
  }
}

module.exports = { SignalingClient };

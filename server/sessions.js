'use strict';

const { randomToken } = require('../src/shared/crypto');

class SessionRegistry {
  constructor() {
    this.requests = new Map();
    this.sessions = new Map();
    this.byDevice = new Map();
  }

  index(deviceId, kind, entry) {
    const slot = this.byDevice.get(deviceId) || { requests: new Set(), sessions: new Set() };
    slot[kind].add(entry);
    this.byDevice.set(deviceId, slot);
  }

  unindex(deviceId, kind, entry) {
    const slot = this.byDevice.get(deviceId);
    if (!slot) return;
    slot[kind].delete(entry);
    if (!slot.requests.size && !slot.sessions.size) this.byDevice.delete(deviceId);
  }

  isBusy(deviceId) {
    return this.byDevice.has(deviceId);
  }

  removeSession(id) {
    const session = this.sessions.get(id);
    if (!session) return false;
    this.sessions.delete(id);
    this.unindex(session.viewer, 'sessions', session);
    this.unindex(session.host, 'sessions', session);
    return true;
  }

  createRequest(id, from, to, timer) {
    const req = { id, from, to, timer, requestedAt: Date.now(), accounts: {}, keys: {} };
    this.requests.set(id, req);
    this.index(from, 'requests', req);
    this.index(to, 'requests', req);
    return req;
  }

  takeRequest(id) {
    const req = this.requests.get(id);
    if (!req) return null;
    clearTimeout(req.timer);
    this.requests.delete(id);
    this.unindex(req.from, 'requests', req);
    this.unindex(req.to, 'requests', req);
    return req;
  }

  createSession(req) {
    const session = {
      id: randomToken(),
      requestId: req.id,
      requestedAt: req.requestedAt,
      accounts: req.accounts,
      keys: req.keys,
      devices: req.devices || {},
      viewer: req.from,
      host: req.to,
      tokens: { [req.from]: randomToken(24), [req.to]: randomToken(24) },
      startedAt: Date.now(),
      away: new Map(),
      backlog: new Map(),
    };
    this.sessions.set(session.id, session);
    this.index(session.viewer, 'sessions', session);
    this.index(session.host, 'sessions', session);
    return session;
  }

  requestsFor(deviceId) {
    return [...(this.byDevice.get(deviceId)?.requests || [])];
  }

  sessionsFor(deviceId) {
    return [...(this.byDevice.get(deviceId)?.sessions || [])];
  }
}

module.exports = { SessionRegistry };

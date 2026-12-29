'use strict';

const { randomToken } = require('../src/shared/crypto');

class SessionRegistry {
  constructor() {
    this.requests = new Map();
    this.sessions = new Map();
  }

  isBusy(deviceId) {
    for (const req of this.requests.values()) if (req.from === deviceId || req.to === deviceId) return true;
    for (const s of this.sessions.values()) if (s.viewer === deviceId || s.host === deviceId) return true;
    return false;
  }

  createRequest(id, from, to, timer) {
    const req = { id, from, to, timer, requestedAt: Date.now(), accounts: {}, keys: {} };
    this.requests.set(id, req);
    return req;
  }

  takeRequest(id) {
    const req = this.requests.get(id);
    if (!req) return null;
    clearTimeout(req.timer);
    this.requests.delete(id);
    return req;
  }

  createSession(req) {
    const session = {
      id: randomToken(),
      requestId: req.id,
      requestedAt: req.requestedAt,
      accounts: req.accounts,
      keys: req.keys,
      viewer: req.from,
      host: req.to,
      tokens: { [req.from]: randomToken(24), [req.to]: randomToken(24) },
      startedAt: Date.now(),
      away: new Map(),
      backlog: new Map(),
    };
    this.sessions.set(session.id, session);
    return session;
  }

  requestsFor(deviceId) {
    return [...this.requests.values()].filter((r) => r.from === deviceId || r.to === deviceId);
  }

  sessionsFor(deviceId) {
    return [...this.sessions.values()].filter((s) => s.viewer === deviceId || s.host === deviceId);
  }
}

module.exports = { SessionRegistry };

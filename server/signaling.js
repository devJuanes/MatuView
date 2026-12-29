'use strict';

const v = require('../src/shared/validation');
const P = require('../src/shared/protocol');
const { decodePublicKey, deviceIdFromPublicKey, verify, randomToken, safeEqual } = require('../src/shared/crypto');
const { buildIceServers, hasTurn } = require('./ice');
const { SessionRegistry } = require('./sessions');
const { AccountError } = require('./accounts/errors');

const MAX_QUEUED = 200;

class RateLimiter {
  constructor(capacity = 120, perSecond = 40) {
    this.capacity = capacity;
    this.perSecond = perSecond;
    this.tokens = capacity;
    this.last = Date.now();
  }

  allow() {
    const now = Date.now();
    this.tokens = Math.min(this.capacity, this.tokens + ((now - this.last) / 1000) * this.perSecond);
    this.last = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

class Signaling {
  constructor({ registry, config, accounts = null, directory = null, log = () => {} }) {
    this.registry = registry;
    this.config = config;
    this.accounts = accounts;
    this.directory = directory;
    this.log = log;
    this.sessions = new SessionRegistry();
    accounts?.onRevoke((event) => this.onRevoked(event));
  }

  handleConnection(ws) {
    const client = {
      ws,
      nonce: randomToken(24),
      device: null,
      account: null,
      limiter: new RateLimiter(),
      requestLimiter: new RateLimiter(5, 0.2),
      lookupLimiter: new RateLimiter(20, 1),
      presenceLimiter: new RateLimiter(10, 0.5),
      iceLimiter: new RateLimiter(4, 0.05),
      alive: true,
      queue: Promise.resolve(),
      pending: 0,
    };
    ws.client = client;
    const authTimer = setTimeout(() => ws.close(4001, 'auth timeout'), 15000);

    // Messages of one connection are handled in order, including those that query the database.
    ws.on('message', (raw, isBinary) => {
      if (isBinary) return ws.close(4000, 'binary not allowed');
      if (!client.limiter.allow() || client.pending >= MAX_QUEUED) return ws.close(4029, 'rate limited');
      client.pending += 1;
      client.queue = client.queue.then(async () => {
        try {
          if (ws.readyState !== 1) return;
          await this.dispatch(client, P.parseJson(raw));
          if (client.device) clearTimeout(authTimer);
        } catch (err) {
          if (err instanceof v.ValidationError) this.error(client, 'invalid', err.message);
          else {
            this.log('error', err.message || err);
            this.error(client, 'internal', 'Error interno del servidor');
            if (!client.device) ws.close(1011, 'internal');
          }
        } finally {
          client.pending -= 1;
        }
      });
    });

    ws.on('pong', () => { client.alive = true; });
    ws.on('close', (code) => {
      clearTimeout(authTimer);
      // A deliberate close from the client ends its sessions at once.
      this.cleanup(client, { immediate: code === 1000 });
    });
    ws.on('error', () => {});

    this.send(client, { type: 'challenge', nonce: client.nonce, version: P.PROTOCOL_VERSION });
  }

  send(client, msg) {
    if (client && client.ws.readyState === 1) client.ws.send(JSON.stringify(msg));
  }

  sendTo(deviceId, msg) {
    this.send(this.registry.connection(deviceId), msg);
  }

  error(client, code, message, extra = {}) {
    this.send(client, { type: 'error', code, message, ...extra });
  }

  refuse(client, closeCode, code) {
    this.error(client, code, code);
    client.ws.close(closeCode, code);
  }

  async dispatch(client, msg) {
    if (!client.device) {
      if (msg.type !== 'register') v.fail('El dispositivo no está autenticado');
      return this.register(client, msg);
    }
    switch (msg.type) {
      case 'ping': return this.send(client, { type: 'pong', id: v.token(msg.id, 'id') });
      case 'presence': return this.presence(client, msg);
      case 'device.lookup': return this.lookup(client, msg);
      case 'ice.probe': return this.probe(client, msg);
      case 'session.request': return this.request(client, msg);
      case 'session.cancel': return this.cancel(client, msg);
      case 'session.respond': return this.respond(client, msg);
      case 'session.ice': return this.refreshIce(client, msg);
      case 'session.report': return this.report(client, msg);
      case 'signal': return this.signal(client, msg);
      case 'session.end': return this.end(client, msg);
      default: v.fail('Tipo de mensaje desconocido');
    }
  }

  async register(client, msg) {
    const id = v.deviceId(msg.id);
    const name = v.text(msg.name, 'nombre');
    const platform = v.oneOf(msg.platform, 'platform', P.PLATFORMS);
    const version = msg.version ? v.string(msg.version, 'version', { max: 32, pattern: /^[\w.+-]+$/ }) : null;
    try {
      decodePublicKey(msg.publicKey);
    } catch {
      v.fail('Clave pública inválida');
    }
    if (deviceIdFromPublicKey(msg.publicKey) !== id || !verify(msg.publicKey, P.registrationMessage(id, client.nonce), msg.signature)) {
      return this.refuse(client, 4003, 'auth');
    }
    const device = { id, name, platform, publicKey: msg.publicKey };

    if (this.accounts) {
      const token = typeof msg.accountToken === 'string' ? msg.accountToken : '';
      if (!token || token.length > 4096) return this.refuse(client, 4004, 'account');
      let auth;
      try {
        auth = await this.accounts.authenticate(token);
      } catch (err) {
        if (err instanceof AccountError && err.code !== 'server') {
          return this.refuse(client, err.code === 'unauthorized' ? 4002 : 4004, err.code);
        }
        throw err;
      }
      const result = await this.directory.register({ ...device, version }, auth);
      if (result === 'conflict') return this.refuse(client, 4009, 'conflict');
      if (result === 'revoked') return this.refuse(client, 4005, 'revoked');
      if (result !== 'ok') return this.refuse(client, 4004, 'account');
      client.account = { id: String(auth.account.id), sessionId: auth.session.id };
      if (client.ws.readyState !== 1) return undefined;
    } else {
      const known = this.registry.get(id);
      if (known?.revokedAt) return this.refuse(client, 4005, 'revoked');
      if (!this.registry.bind(device)) return this.refuse(client, 4009, 'conflict');
    }

    const previous = this.registry.connection(id);
    if (previous) {
      this.cleanup(previous, { immediate: true });
      previous.ws.close(4010, 'replaced');
    }
    client.device = device;
    this.registry.attach(id, client);
    this.send(client, { type: 'registered', id, turn: hasTurn(this.config), stun: this.config.stunUrls.length > 0 });
    this.resume(client, msg.resume);
    const release = this.releases?.payload();
    if (release) this.send(client, { type: 'update.available', release });
    this.log('info', `registered ${id}`);
    return undefined;
  }

  /** Restores sessions that were waiting for this device to reconnect. */
  resume(client, resume) {
    const id = client.device.id;
    for (const session of this.sessions.sessionsFor(id)) {
      const pending = session.away.get(id);
      const ok = pending && resume && resume.sessionId === session.id && typeof resume.token === 'string'
        && safeEqual(session.tokens[id], resume.token) && session.accounts[id] === (client.account?.id || null);
      if (!ok) {
        this.endSession(session, 'offline', id);
        continue;
      }
      clearTimeout(pending);
      session.away.delete(id);
      this.send(client, { type: 'session.resumed', sessionId: session.id });
      for (const payload of session.backlog.get(id) || []) this.send(client, { type: 'signal', sessionId: session.id, payload });
      session.backlog.delete(id);
    }
    if (resume && typeof resume.sessionId === 'string' && !this.sessions.sessions.has(resume.sessionId)) {
      this.send(client, { type: 'session.ended', sessionId: resume.sessionId.slice(0, 64), reason: 'offline' });
    }
  }

  cleanup(client, { immediate = false } = {}) {
    if (!client.device) return;
    const { id } = client.device;
    if (this.registry.connection(id) === client) {
      for (const req of this.sessions.requestsFor(id)) {
        this.sessions.takeRequest(req.id);
        const other = req.from === id ? req.to : req.from;
        this.sendTo(other, { type: 'session.closed', requestId: req.id, reason: 'offline' });
        this.logRemote(req, 'cancelled', 'offline');
      }
      for (const s of this.sessions.sessionsFor(id)) {
        if (immediate || !this.config.sessionGraceMs) {
          this.endSession(s, 'offline', id);
          continue;
        }
        const timer = setTimeout(() => this.endSession(s, 'offline', id), this.config.sessionGraceMs);
        timer.unref?.();
        s.away.set(id, timer);
      }
      this.directory?.touch(id).catch(() => {});
      if (!this.directory) this.registry.touch(id);
    }
    this.registry.detach(id, client);
    client.device = null;
    this.log('info', `disconnected ${id}`);
  }

  evict(client, code) {
    this.cleanup(client, { immediate: true });
    this.refuse(client, 4004, code);
  }

  onRevoked({ accountId, sessionId, deviceId, all }) {
    for (const client of [...this.registry.online.values()]) {
      if (client.account?.id !== accountId) continue;
      if (all || client.account.sessionId === sessionId || client.device?.id === deviceId) this.evict(client, 'session_revoked');
    }
  }

  /** Periodically confirms that connected devices still have a valid account and device. */
  async revalidate() {
    if (!this.accounts || this.revalidating) return;
    this.revalidating = true;
    try {
      const clients = [...this.registry.online.values()];
      for (let i = 0; i < clients.length; i += 30) {
        const batch = clients.slice(i, i + 30).filter((c) => c.device && c.account);
        if (!batch.length) continue;
        const db = this.accounts.db;
        const unique = (key) => [...new Set(batch.map(key))];
        const [sessions, accounts, devices] = await Promise.all([
          db.whereIn('auth_sessions', 'id', unique((c) => c.account.sessionId)),
          db.whereIn('accounts', 'id', unique((c) => c.account.id)),
          db.whereIn('devices', 'id', batch.map((c) => c.device.id)),
        ]);
        const index = (rows) => new Map(rows.map((r) => [String(r.id), r]));
        const [s, a, d] = [index(sessions), index(accounts), index(devices)];
        for (const client of batch) {
          if (!client.device) continue;
          const session = s.get(client.account.sessionId);
          const account = a.get(client.account.id);
          const device = d.get(client.device.id);
          if (!device || device.revoked_at) {
            this.cleanup(client, { immediate: true });
            this.refuse(client, 4005, 'revoked');
          } else if (!session || session.revoked_at || !(Date.parse(session.expires_at) > Date.now()) || account?.status !== 'active') {
            this.evict(client, 'session_revoked');
          }
        }
      }
    } catch (err) {
      this.log('warn', `revalidation skipped: ${err.message}`);
    } finally {
      this.revalidating = false;
    }
  }

  presence(client, msg) {
    if (!Array.isArray(msg.ids) || msg.ids.length > 200) v.fail('Lista de dispositivos inválida');
    const ids = [...new Set(msg.ids.map((id) => v.deviceId(id)))];
    if (!client.presenceLimiter.allow()) return;
    this.send(client, { type: 'presence', devices: ids.map((id) => ({ id, online: Boolean(this.registry.connection(id)) })) });
  }

  async locate(id) {
    if (this.registry.connection(id)) return this.sessions.isBusy(id) ? 'busy' : 'available';
    if (this.directory) {
      const row = await this.directory.get(id);
      if (row) return row.revoked_at ? 'unknown' : 'offline';
      return this.registry.get(id) ? 'offline' : 'unknown';
    }
    const known = this.registry.get(id);
    return known && !known.revokedAt ? 'offline' : 'unknown';
  }

  async lookup(client, msg) {
    const id = v.deviceId(msg.id);
    if (id === client.device.id) return this.send(client, { type: 'device.lookup', id, status: 'self' });
    if (!client.lookupLimiter.allow()) return this.send(client, { type: 'device.lookup', id, status: 'rate' });
    const status = await this.locate(id);
    this.send(client, { type: 'device.lookup', id, status });
  }

  probe(client, msg) {
    const id = v.token(msg.id, 'id');
    if (!client.iceLimiter.allow()) return this.send(client, { type: 'ice.probe', id, iceServers: null });
    this.send(client, { type: 'ice.probe', id, iceServers: buildIceServers(this.config, `diag-${client.device.id}`, 60) });
  }

  async request(client, msg) {
    const requestId = v.token(msg.requestId, 'requestId');
    const target = v.deviceId(msg.target, 'ID remoto');
    const from = client.device.id;
    const reject = (reason) => this.send(client, { type: 'session.closed', requestId, reason });

    if (target === from) return reject('self');
    if (!client.requestLimiter.allow()) return reject('rate');
    if (!this.registry.connection(target)) return reject(await this.locate(target) === 'unknown' ? 'unknown' : 'offline');
    const peer = this.registry.connection(target);
    if (this.sessions.isBusy(from) || this.sessions.isBusy(target)) return reject('busy');
    if (this.sessions.requests.has(requestId)) v.fail('Solicitud duplicada');

    const timer = setTimeout(() => {
      const expired = this.sessions.takeRequest(requestId);
      if (!expired) return;
      this.sendTo(from, { type: 'session.closed', requestId, reason: 'timeout' });
      this.sendTo(target, { type: 'session.closed', requestId, reason: 'timeout' });
      this.logRemote(expired, 'cancelled', 'timeout');
    }, this.config.requestTimeoutMs);
    const req = this.sessions.createRequest(requestId, from, target, timer);
    req.accounts = { [from]: client.account?.id || null, [target]: peer.account?.id || null };
    req.keys = { [from]: client.device.publicKey, [target]: peer.device.publicKey };
    req.devices = { [from]: client.device, [target]: peer.device };

    this.send(client, { type: 'session.pending', requestId, peer: peer.device });
    this.send(peer, { type: 'session.incoming', requestId, peer: client.device });
  }

  cancel(client, msg) {
    const req = this.sessions.requests.get(v.token(msg.requestId, 'requestId'));
    if (!req || req.from !== client.device.id) return;
    this.sessions.takeRequest(req.id);
    this.sendTo(req.to, { type: 'session.closed', requestId: req.id, reason: 'cancelled' });
    this.logRemote(req, 'cancelled', 'cancelled');
  }

  respond(client, msg) {
    const requestId = v.token(msg.requestId, 'requestId');
    const accept = v.boolean(msg.accept, 'accept');
    const req = this.sessions.requests.get(requestId);
    if (!req || req.to !== client.device.id) return;
    this.sessions.takeRequest(requestId);
    if (!accept) {
      const reason = msg.reason === 'policy' ? 'policy' : 'rejected';
      this.logRemote(req, 'rejected', reason);
      return this.sendTo(req.from, { type: 'session.closed', requestId, reason });
    }
    const viewer = this.registry.connection(req.from);
    if (!viewer) return this.send(client, { type: 'session.closed', requestId, reason: 'offline' });
    const session = this.sessions.createSession(req);
    const start = (target, role, peer) => this.send(target, {
      type: 'session.started',
      requestId,
      sessionId: session.id,
      token: session.tokens[target.device.id],
      role,
      peer: peer.device,
      iceServers: buildIceServers(this.config, target.device.id),
      relayBudget: this.relayBudget(),
    });
    start(viewer, 'viewer', client);
    start(client, 'host', viewer);
    this.log('info', `session ${session.viewer} -> ${session.host}`);
  }

  /** Shares the relay capacity between sessions that currently depend on it. */
  relayBudget() {
    const capacity = this.config.relayCapacity || 0;
    if (!capacity) return null;
    let relayed = 0;
    for (const s of this.sessions.sessions.values()) if (s.relayed) relayed += 1;
    return Math.max(1_500_000, Math.min(12_000_000, Math.floor(capacity / (relayed + 1))));
  }

  broadcastRelease(release) {
    if (!release) return;
    const raw = JSON.stringify({ type: 'update.available', release });
    for (const client of this.registry.online.values()) {
      if (client.ws.readyState === 1) client.ws.send(raw);
    }
  }

  ownSession(client, msg) {
    const session = this.sessions.sessions.get(v.token(msg.sessionId, 'sessionId'));
    const tokenValue = v.token(msg.token);
    if (!session) return null;
    const expected = session.tokens[client.device.id];
    if (!expected || !safeEqual(expected, tokenValue)) v.fail('Sesión no autorizada');
    return session;
  }

  refreshIce(client, msg) {
    const session = this.ownSession(client, msg);
    if (!session || !client.iceLimiter.allow()) return;
    this.send(client, { type: 'session.ice', sessionId: session.id, iceServers: buildIceServers(this.config, client.device.id) });
  }

  report(client, msg) {
    const session = this.ownSession(client, msg);
    if (!session) return;
    if (msg.connected === true && !session.connectedAt) session.connectedAt = Date.now();
    if (typeof msg.relayed === 'boolean') session.relayed = msg.relayed;
    if (msg.control === true && client.device.id === session.host) session.control = true;
    if (msg.unattended === true && client.device.id === session.host) session.unattended = true;
  }

  signal(client, msg) {
    const session = this.ownSession(client, msg);
    if (!session) return;
    const payload = P.validateSignalPayload(msg.payload);
    const from = client.device.id;
    const other = session.viewer === from ? session.host : session.viewer;
    if (!verify(session.keys[from], P.signalMessage(session.id, from, payload), payload.signature)) v.fail('Firma inválida');
    const peer = this.registry.connection(other);
    if (peer) return this.send(peer, { type: 'signal', sessionId: session.id, payload });
    const backlog = session.backlog.get(other) || [];
    if (backlog.length >= 128) return this.endSession(session, 'offline');
    backlog.push(payload);
    session.backlog.set(other, backlog);
  }

  end(client, msg) {
    const session = this.ownSession(client, msg);
    if (session) this.endSession(session, 'ended', client.device.id);
  }

  endSession(session, reason, except) {
    if (!this.sessions.removeSession(session.id)) return;
    for (const timer of session.away.values()) clearTimeout(timer);
    for (const id of [session.viewer, session.host]) {
      if (id !== except) this.sendTo(id, { type: 'session.ended', sessionId: session.id, reason });
    }
    const status = session.connectedAt ? 'completed' : reason === 'ended' ? 'cancelled' : 'failed';
    this.logRemote(session, status, reason);
  }

  /** Stores session metadata; failures never interrupt signaling. */
  logRemote(entry, status, reason) {
    if (!this.accounts) return;
    const viewer = entry.viewer || entry.from;
    const host = entry.host || entry.to;
    const iso = (ms) => new Date(ms).toISOString();
    const endedAt = Math.max(Date.now(), entry.requestedAt);
    const viewerDevice = entry.devices?.[viewer];
    const hostDevice = entry.devices?.[host];
    this.accounts.db.insert('remote_sessions', {
      request_id: entry.requestId || entry.id,
      viewer_device_id: viewer,
      host_device_id: host,
      viewer_account_id: entry.accounts?.[viewer] || null,
      host_account_id: entry.accounts?.[host] || null,
      status,
      reason,
      control_used: Boolean(entry.control),
      unattended: Boolean(entry.unattended),
      relayed: Boolean(entry.relayed),
      requested_at: iso(entry.requestedAt),
      started_at: entry.connectedAt ? iso(entry.connectedAt) : null,
      ended_at: iso(endedAt),
      duration_seconds: entry.connectedAt ? Math.max(0, Math.round((endedAt - entry.connectedAt) / 1000)) : 0,
      viewer_name: viewerDevice?.name?.slice(0, 64) || null,
      host_name: hostDevice?.name?.slice(0, 64) || null,
      viewer_platform: viewerDevice?.platform || null,
      host_platform: hostDevice?.platform || null,
      viewer_hidden: false,
      host_hidden: false,
    }).then(() => {
      for (const id of [viewer, host]) this.sendTo(id, { type: 'history.updated' });
    }).catch((err) => this.log('warn', `remote session log failed: ${err.message}`));
  }
}

module.exports = { Signaling };

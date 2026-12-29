'use strict';

const { EventEmitter } = require('node:events');
const v = require('../../shared/validation');
const P = require('../../shared/protocol');
const { verify, randomToken, deviceIdFromPublicKey, fingerprint, decodePublicKey } = require('../../shared/crypto');

const REASONS = Object.fromEntries(['unknown', 'offline', 'busy', 'self', 'rate', 'timeout', 'rejected', 'policy', 'cancelled', 'ended'].map((k) => [k, `@reason.${k}`]));

function parsePeer(peer) {
  v.object(peer, 'peer');
  const out = {
    id: v.deviceId(peer.id),
    name: v.text(peer.name, 'nombre'),
    platform: v.oneOf(peer.platform, 'platform', P.PLATFORMS),
    publicKey: peer.publicKey,
  };
  decodePublicKey(out.publicKey);
  if (deviceIdFromPublicKey(out.publicKey) !== out.id) v.fail('Identidad remota inválida');
  return out;
}

class SessionManager extends EventEmitter {
  constructor(deps) {
    super();
    Object.assign(this, deps);
    this.current = null;
    this.signaling.on('message', (msg) => {
      try { this.onMessage(msg); } catch (err) { console.warn('Mensaje de señalización descartado:', err.message); }
    });
    this.signaling.on('closed', ({ retrying } = {}) => {
      const s = this.current;
      if (!s) return;
      // An established session waits briefly for signaling to come back.
      if (retrying && s.sessionId && s.linkUp) {
        if (s.control !== 'off') this.stopControl({ transient: true });
        clearTimeout(s.resumeTimer);
        s.resumeTimer = setTimeout(() => { if (this.current === s) this.finish('@server.serverLost', 'failed', false); }, 20000);
        s.resumeTimer.unref?.();
        return;
      }
      this.finish('@server.serverLost', 'failed', false);
    });
  }

  resumeInfo() {
    const s = this.current;
    return s?.sessionId && s.resumeTimer ? { sessionId: s.sessionId, token: s.token } : null;
  }

  await(s, ms, reason) {
    clearTimeout(s.timer);
    s.timer = setTimeout(() => { if (this.current === s) this.finish(reason, 'failed'); }, ms);
    s.timer.unref?.();
  }

  snapshot() {
    const s = this.current;
    if (!s) return { state: 'idle' };
    return {
      state: s.state,
      role: s.role,
      requestId: s.requestId,
      sessionId: s.sessionId || null,
      peer: s.peer ? { ...s.peer, fingerprint: fingerprint(s.peer.publicKey), saved: Boolean(this.devices.get(s.peer.id)), known: this.devices.pinnedKey(s.peer.id) === s.peer.publicKey } : null,
      target: s.target,
      control: s.control,
      startedAt: s.startedAt || null,
      keyMismatch: Boolean(s.keyMismatch),
      requiresPin: s.requiresPin || false,
      unattended: Boolean(s.unattended),
      trusted: Boolean(s.peer && this.devices.isTrusted?.(s.peer)),
    };
  }

  publish() {
    this.emit('change', this.snapshot());
  }

  connect(target) {
    v.deviceId(target, 'ID remoto');
    if (target === this.identity.id) v.error('reason.self');
    if (this.current) v.error('errors.sessionActive');
    const requestId = randomToken();
    if (!this.signaling.send({ type: 'session.request', requestId, target })) v.error('errors.noServer');
    this.current = this.blank({ state: 'locating', role: 'viewer', requestId, target });
    this.await(this.current, 12000, '@reason.noResponse');
    this.publish();
  }

  blank(fields) {
    return { peer: null, control: 'off', seqOut: 0, seqIn: 0, controlled: false, outbox: [], ...fields };
  }

  /** Enforced here, in the main process, regardless of what the renderer did. */
  async respond(accept, pinCode) {
    const s = this.current;
    if (!s || s.state !== 'incoming') v.error('errors.noRequest');
    v.boolean(accept, 'accept');
    if (accept && s.keyMismatch) v.error('errors.keyChanged');
    if (accept) {
      if (this.pin?.locked) v.error('errors.appLocked');
      const { accessPolicy } = this.settings.get();
      if (accessPolicy === 'deny') v.error('reason.policy');
      if (accessPolicy === 'authorized' && !this.devices.isAuthorized(s.peer)) v.error('reason.policy');
      if (s.requiresPin || accessPolicy === 'pin') {
        if (s.verifying) v.error('errors.noRequest');
        s.verifying = true;
        try {
          await this.pin.verify(pinCode);
        } finally {
          s.verifying = false;
        }
        if (this.current !== s || s.state !== 'incoming') v.error('errors.noRequest');
        if (this.pin.locked) v.error('errors.appLocked');
      }
      if (!this.signaling.send({ type: 'session.respond', requestId: s.requestId, accept: true })) v.error('errors.noServer');
      s.approved = true;
      s.state = 'accepting';
      this.await(s, 12000, '@reason.noResponse');
      this.publish();
    } else {
      this.signaling.send({ type: 'session.respond', requestId: s.requestId, accept: false });
      this.record('rejected');
      this.current = null;
      this.publish();
    }
  }

  onMessage(msg) {
    const s = this.current;
    switch (msg.type) {
      case 'session.pending':
        if (s?.state === 'locating' && s.requestId === msg.requestId) {
          const peer = parsePeer(msg.peer);
          s.state = 'outgoing';
          this.await(s, 90000, '@reason.timeout');
          if (peer.id !== s.target || peer.id === this.identity.id) return this.finish('@reason.wrongDevice', 'failed');
          s.peer = peer;
          if (!this.devices.checkKey(peer.id, peer.publicKey)) {
            this.emit('mismatch', { id: peer.id, fingerprint: fingerprint(peer.publicKey) });
            return this.finish('@errors.keyChanged', 'failed');
          }
          this.publish();
        }
        break;
      case 'session.incoming':
        this.onIncoming(msg);
        break;
      case 'session.closed':
        if (s && !s.sessionId && s.requestId === msg.requestId) {
          const reason = Object.hasOwn(REASONS, msg.reason) ? REASONS[msg.reason] : '@reason.closed';
          const outcome = msg.reason === 'rejected' || msg.reason === 'policy' ? 'rejected' : msg.reason === 'cancelled' ? 'cancelled' : 'failed';
          this.finish(reason, outcome, false);
        }
        break;
      case 'session.started':
        this.onStarted(msg);
        break;
      case 'signal':
        if (s?.sessionId && s.sessionId === msg.sessionId) this.onSignal(msg.payload);
        break;
      case 'session.resumed':
        if (s?.sessionId && s.sessionId === msg.sessionId) {
          clearTimeout(s.resumeTimer);
          s.resumeTimer = null;
          for (const payload of s.outbox.splice(0)) this.signaling.send({ type: 'signal', sessionId: s.sessionId, token: s.token, payload });
          if (s.role === 'host') this.inviteControl(s);
        }
        break;
      case 'session.ice':
        if (s?.sessionId && s.sessionId === msg.sessionId) {
          s.iceServers = P.validateIceServers(msg.iceServers);
          this.emit('ice', s.iceServers);
        }
        break;
      case 'session.ended':
        if (s?.sessionId && s.sessionId === msg.sessionId) {
          this.finish(msg.reason === 'offline' ? REASONS.offline : '@reason.peerEnded', 'ended', false);
        }
        break;
    }
  }

  onIncoming(msg) {
    const requestId = v.token(msg.requestId);
    const peer = parsePeer(msg.peer);
    const deny = () => this.signaling.send({ type: 'session.respond', requestId, accept: false, reason: 'policy' });
    if (peer.id === this.identity.id) return deny();
    if (this.current) return this.signaling.send({ type: 'session.respond', requestId, accept: false });
    const { accessPolicy: policy, unattended } = this.settings.get();
    const keyMismatch = !this.devices.checkKey(peer.id, peer.publicKey);
    if (policy === 'deny') return deny();
    if (policy === 'authorized' && !this.devices.isAuthorized(peer)) return deny();
    if (policy === 'pin' && !this.pin?.configured) return deny();
    const requiresPin = policy === 'pin';
    this.current = this.blank({ state: 'incoming', role: 'host', requestId, peer, target: peer.id, keyMismatch, requiresPin });
    if (!keyMismatch && this.devices.isTrusted?.(peer) && this.canHostUnattended?.()) {
      // Trusted devices are accepted even while the local interface is locked.
      const s = this.current;
      s.unattended = true;
      s.requiresPin = false;
      if (!this.signaling.send({ type: 'session.respond', requestId, accept: true })) {
        this.current = null;
        return undefined;
      }
      s.approved = true;
      s.state = 'accepting';
      this.await(s, 12000, '@reason.noResponse');
      this.publish();
      return undefined;
    }
    if (unattended && policy === 'authorized' && this.pin?.configured && !this.pin.locked && !keyMismatch && this.devices.isAuthorized(peer) && this.canHostUnattended?.()) {
      const s = this.current;
      s.unattended = true;
      this.respond(true).catch(() => { if (this.current === s) this.finish('@reason.policy', 'rejected'); });
      return undefined;
    }
    this.publish();
    this.emit('incoming');
    return undefined;
  }

  onStarted(msg) {
    const s = this.current;
    const sessionId = v.token(msg.sessionId);
    const token = v.token(msg.token);
    const abort = () => this.signaling.send({ type: 'session.end', sessionId, token });
    const expected = s?.role === 'viewer' ? 'outgoing' : 'accepting';
    if (!s || s.requestId !== msg.requestId || s.state !== expected || msg.role !== s.role) return abort();
    if (s.role === 'host' && s.approved !== true) return abort();
    const peer = parsePeer(msg.peer);
    if (peer.id !== s.target || peer.id === this.identity.id || !s.peer || s.peer.publicKey !== peer.publicKey || !this.devices.checkKey(peer.id, peer.publicKey)) {
      abort();
      return this.finish('@reason.unverified', 'failed', false);
    }
    let iceServers;
    try { iceServers = P.validateIceServers(msg.iceServers || []); } catch {
      abort();
      return this.finish('@reason.negotiation', 'failed', false);
    }
    this.devices.remember(peer);
    this.emit('devices');
    this.await(s, 240000, '@reason.webrtcFailed');
    Object.assign(s, {
      peer, sessionId, token,
      startedAt: new Date().toISOString(),
      iceServers,
      relayBudget: Number.isFinite(msg.relayBudget) && msg.relayBudget > 0 ? msg.relayBudget : null,
      state: s.role === 'host' ? 'sharing' : 'negotiating',
    });
    this.publish();
    if (s.role === 'host') {
      this.emit('hosting', this.snapshot());
      this.prepareShare(s);
    } else {
      this.startRtc(s);
    }
  }

  async prepareShare(s) {
    try {
      const sources = await this.capture.list();
      if (this.current !== s) return this.capture.reset();
      if (!sources.length) return this.finish('@reason.noScreen', 'cancelled');
      if (this.capture.usesSystemPicker || sources.length === 1 || s.unattended || this.devices.isTrusted?.(s.peer)) return this.chooseSource(sources[0].id);
      this.emit('sources', sources);
    } catch (err) {
      if (this.current === s) this.finish(err.key ? `@${err.key}` : err.message, 'failed');
    }
  }

  chooseSource(id) {
    const s = this.current;
    if (!s || s.state !== 'sharing') v.fail('No hay pantalla pendiente');
    this.capture.select(v.string(id, 'source', { max: 128 }));
    s.state = 'negotiating';
    this.publish();
    this.startRtc(s);
  }

  startRtc(s) {
    this.emit('rtc', {
      sessionId: s.sessionId,
      role: s.role,
      iceServers: s.iceServers,
      iceTransportPolicy: this.relayOnly ? 'relay' : 'all',
      quality: this.settings.quality(),
      relayBudget: s.relayBudget || null,
    });
  }

  requireSession() {
    if (!this.current?.sessionId) v.error('errors.noSession');
    return this.current;
  }

  sendSignal(kindPayload) {
    const s = this.requireSession();
    const payload = P.validateSignalPayload({ ...kindPayload, seq: ++s.seqOut }, { signed: false });
    payload.signature = this.identity.sign(P.signalMessage(s.sessionId, this.identity.id, payload));
    if (s.resumeTimer) {
      if (s.outbox.length < 128) s.outbox.push(payload);
      return;
    }
    this.signaling.send({ type: 'signal', sessionId: s.sessionId, token: s.token, payload });
  }

  refreshIce() {
    const s = this.requireSession();
    this.signaling.send({ type: 'session.ice', sessionId: s.sessionId, token: s.token });
  }

  report(s, fields) {
    if (typeof fields.relayed === 'boolean') s.relayed = fields.relayed;
    this.signaling.send({ type: 'session.report', sessionId: s.sessionId, token: s.token, ...fields });
  }

  sendRtc(payload) {
    const s = this.requireSession();
    v.object(payload, 'payload');
    if (payload.kind === 'sdp') {
      if (payload.type !== (s.role === 'host' ? 'offer' : 'answer')) v.fail('SDP inesperado');
    } else if (payload.kind === 'restart') {
      if (s.role !== 'viewer') v.fail('Señal no permitida');
    } else if (payload.kind !== 'ice') {
      v.fail('Señal no permitida');
    }
    this.sendSignal(payload);
  }

  onSignal(raw) {
    const s = this.current;
    const payload = P.validateSignalPayload(raw);
    if (payload.seq <= s.seqIn || !verify(s.peer.publicKey, P.signalMessage(s.sessionId, s.peer.id, payload), payload.signature)) {
      return this.finish('@reason.badSignature', 'failed');
    }
    s.seqIn = payload.seq;
    delete payload.signature;
    if (payload.kind === 'control') return this.onControl(s, payload);
    if (payload.kind === 'sdp') {
      if (payload.type !== (s.role === 'host' ? 'answer' : 'offer')) return this.finish('@reason.badNegotiation', 'failed');
      // Renegotiations keep the DTLS identity agreed when the session began.
      const prints = [...new Set((payload.sdp.match(/^a=fingerprint:.+$/gim) || []).map((line) => line.trim().toLowerCase()))].sort().join('\n');
      if (!prints || (s.prints && s.prints !== prints)) return this.finish('@reason.badNegotiation', 'failed');
      s.prints = prints;
    }
    if (payload.kind === 'restart' && s.role !== 'host') return this.finish('@reason.badNegotiation', 'failed');
    this.emit('signal', payload);
  }

  setRtcState(state) {
    const s = this.current;
    if (!s?.sessionId) return;
    if (state === 'connected') {
      if (!['negotiating', 'reconnecting', 'connected'].includes(s.state)) return;
      clearTimeout(s.timer);
      if (!s.linkUp) {
        s.linkUp = true;
        s.startedAt = new Date().toISOString();
        if (s.role === 'host') this.report(s, { connected: true, unattended: Boolean(s.unattended) });
      }
      s.state = 'connected';
      this.publish();
      if (s.role === 'host') this.inviteControl(s);
      else if (s.invited) this.acceptInvite(s);
    } else if (state === 'reconnecting') {
      if (s.state !== 'connected') return;
      if (s.control !== 'off') this.stopControl({ transient: true });
      s.state = 'reconnecting';
      this.await(s, 45000, '@reason.webrtcClosed');
      this.publish();
    } else if (state === 'failed') {
      this.finish('@reason.webrtcFailed', 'failed');
    } else if (state === 'closed') {
      this.finish('@reason.webrtcClosed', 'ended');
    }
  }

  control(action, reason = '') {
    this.sendSignal({ kind: 'control', action, reason: reason.slice(0, 200) });
  }

  setControl(s, value) {
    s.control = value;
    if (value === 'granted') {
      s.controlled = true;
      if (s.role === 'host') this.report(s, { control: true });
    }
    this.publish();
  }

  requestControl() {
    const s = this.requireSession();
    if (s.role !== 'viewer' || s.state !== 'connected') v.error('errors.controlUnavailable');
    if (s.control !== 'off') return;
    this.control('request');
    this.setControl(s, 'pending');
  }

  /** Offers control to a trusted viewer as soon as the session is live. */
  inviteControl(s) {
    if (this.current !== s || s.role !== 'host' || s.state !== 'connected' || s.control !== 'off' || s.controlWithdrawn) return;
    if (!this.devices.isTrusted?.(s.peer) || !this.settings.get().allowControl || !this.input.kind) return;
    this.control('invite');
  }

  acceptInvite(s) {
    if (s.role !== 'viewer' || s.state !== 'connected') return;
    s.invited = false;
    if (s.control === 'off') this.requestControl();
  }

  stopControl({ transient = false } = {}) {
    const s = this.current;
    if (!s?.sessionId || s.control === 'off') return;
    if (s.role === 'host' && !transient) s.controlWithdrawn = true;
    if (s.role === 'host') {
      this.input.disable();
      s.consent?.abort();
      this.control('revoke');
    } else {
      this.control('release');
    }
    this.setControl(s, 'off');
  }

  onControl(s, { action, reason }) {
    if (s.role === 'host') {
      if (action === 'request') this.onControlRequest(s);
      if (action === 'release') {
        this.input.disable();
        s.consent?.abort();
        this.setControl(s, 'off');
      }
      return;
    }
    if (action === 'invite') {
      s.invited = true;
      this.acceptInvite(s);
    }
    if (action === 'grant' && s.control === 'pending') {
      if (s.state === 'connected') this.setControl(s, 'granted');
      else { this.control('release'); this.setControl(s, 'off'); }
    }
    if (action === 'deny' || action === 'revoke') {
      const was = s.control;
      this.setControl(s, 'off');
      if (was !== 'off') this.emit('notice', reason || (action === 'deny' ? '@control.denied' : '@control.revoked'), 'warning');
    }
  }

  async onControlRequest(s) {
    if (s.control !== 'off') return;
    const trusted = () => Boolean(this.devices.isTrusted?.(s.peer)) && !s.controlWithdrawn;
    const blocked = () => this.pin?.locked && !trusted();
    if (blocked()) return this.control('deny', '@control.hostLocked');
    if (s.state === 'negotiating' && trusted()) {
      // The viewer may finish connecting a moment before the host.
      const deadline = Date.now() + 5000;
      while (this.current === s && s.state === 'negotiating' && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
      if (this.current !== s || s.control !== 'off') return undefined;
    }
    if (s.state !== 'connected') return this.control('deny', '@errors.notConnected');
    if (!this.settings.get().allowControl) return this.control('deny', '@control.disabled');
    if (!this.input.kind) return this.control('deny', '@control.unsupported');
    const automatic = trusted();
    if (!automatic && s.lastControlAsk && Date.now() - s.lastControlAsk < 5000) return this.control('deny', '@control.wait');
    if (!automatic) s.lastControlAsk = Date.now();
    const consent = new AbortController();
    s.consent = consent;
    const still = () => this.current === s && !consent.signal.aborted;
    this.setControl(s, 'pending');
    const allowed = automatic ? true : await this.confirmControl(s.peer, fingerprint(s.peer.publicKey), consent.signal);
    if (!still()) return;
    if (!allowed || blocked() || (automatic && !trusted())) {
      this.control('deny', '@control.denied');
      return this.setControl(s, 'off');
    }
    try {
      this.ensureIndicator(this.snapshot());
      await this.input.enable(this.capture.display(), () => this.stopControl());
    } catch (err) {
      if (!still()) return;
      this.input.disable();
      this.control('deny', '@control.failed');
      this.emit('notice', err.key ? `@${err.key}` : err.message, 'warning');
      return this.setControl(s, 'off');
    }
    if (!still()) return this.input.disable();
    if (blocked() || (automatic && !trusted())) {
      this.input.disable();
      this.control('deny', '@control.hostLocked');
      return this.setControl(s, 'off');
    }
    this.control('grant');
    this.setControl(s, 'granted');
  }

  handleInput(event) {
    const s = this.current;
    if (s?.role !== 'host' || s.control !== 'granted') return;
    this.input.handle(P.validateInputEvent(event));
  }

  record(outcome, reason = '') {
    const s = this.current;
    if (!s) return;
    const now = new Date();
    this.history.add({
      id: s.requestId,
      direction: s.role === 'viewer' ? 'outgoing' : 'incoming',
      peerId: s.target,
      peerName: s.peer?.name || '',
      platform: s.peer?.platform || '',
      startedAt: s.startedAt || now.toISOString(),
      endedAt: now.toISOString(),
      duration: s.linkUp ? Math.round((now - new Date(s.startedAt)) / 1000) : 0,
      outcome: s.linkUp && outcome === 'ended' ? 'completed' : outcome,
      control: s.controlled,
      relayed: typeof s.relayed === 'boolean' ? s.relayed : null,
      unattended: Boolean(s.unattended),
      reason,
    });
    this.emit('history');
  }

  finish(reason = REASONS.ended, outcome = 'ended', notify = true) {
    const s = this.current;
    if (!s) return;
    if (notify) {
      if (s.sessionId) this.signaling.send({ type: 'session.end', sessionId: s.sessionId, token: s.token });
      else if (s.role === 'viewer') this.signaling.send({ type: 'session.cancel', requestId: s.requestId });
      else this.signaling.send({ type: 'session.respond', requestId: s.requestId, accept: false });
    }
    clearTimeout(s.timer);
    clearTimeout(s.resumeTimer);
    s.consent?.abort();
    this.input.disable();
    this.capture.reset();
    this.transfers.abortAll();
    this.record(!s.linkUp && outcome === 'ended' ? 'cancelled' : outcome, reason);
    this.current = null;
    this.emit('ended', { reason, outcome });
    this.publish();
  }
}

module.exports = { SessionManager };

import { api, set } from '../store.js';

const CHANNELS = { chat: 1, input: 2, files: 3 };
const CONNECT_TIMEOUT = 30000;
const MAX_RESTARTS = 2;

const ufragOf = (sdp = '') => /^a=ice-ufrag:(.+)$/m.exec(sdp)?.[1].trim() || null;

/** Starts the encoder at a healthier bitrate so the first frames are not blurry. */
function withStartBitrate(sdp, bitrate) {
  const start = Math.round(Math.min(bitrate * 0.5, 4_000_000) / 1000);
  const section = /m=video [\s\S]*?(?=\r?\nm=|$)/.exec(sdp);
  if (!section) return sdp;
  let video = section[0];
  const codecs = [...video.matchAll(/^a=rtpmap:(\d+) (VP8|VP9|H264|AV1)\//gim)].map((m) => m[1]);
  for (const pt of codecs) {
    const fmtp = new RegExp(`^(a=fmtp:${pt} [^\\r\\n]*)`, 'm');
    if (fmtp.test(video)) video = video.replace(fmtp, (line) => (line.includes('x-google-start-bitrate') ? line : `${line};x-google-start-bitrate=${start}`));
    else video = video.replace(new RegExp(`^(a=rtpmap:${pt} [^\\r\\n]*)`, 'm'), `$1\r\na=fmtp:${pt} x-google-start-bitrate=${start}`);
  }
  return sdp.slice(0, section.index) + video + sdp.slice(section.index + section[0].length);
}

export class PeerSession {
  constructor(config, hooks) {
    this.config = config;
    this.hooks = hooks;
    this.channels = {};
    this.pendingIce = [];
    this.heldIce = [];
    this.closed = false;
    this.stream = null;
    this.localStream = null;
    this.queue = Promise.resolve();
    this.outbox = Promise.resolve();
    this.remoteSet = false;
    this.holding = false;
    this.restarts = 0;
    this.confirmation = 0;
    this.everConnected = false;

    this.pc = new RTCPeerConnection({ iceServers: config.iceServers, iceTransportPolicy: config.iceTransportPolicy, bundlePolicy: 'max-bundle' });
    this.pc.onicecandidate = ({ candidate }) => {
      if (!candidate || !candidate.candidate || this.closed) return;
      const c = candidate.toJSON();
      const payload = { kind: 'ice', candidate: c.candidate, sdpMid: c.sdpMid, sdpMLineIndex: c.sdpMLineIndex, usernameFragment: c.usernameFragment };
      // A candidate must never overtake the description it belongs to.
      if (this.holding) this.heldIce.push(payload); else this.send(payload);
    };
    this.pc.ontrack = ({ streams, track }) => {
      this.stream = streams[0] || new MediaStream([track]);
      this.hooks.onStream(this.stream);
    };
    this.pc.onconnectionstatechange = () => this.onState();

    for (const [name, id] of Object.entries(CHANNELS)) {
      const ch = this.pc.createDataChannel(name, { negotiated: true, id, ordered: true });
      ch.binaryType = 'arraybuffer';
      ch.bufferedAmountLowThreshold = 256 * 1024;
      this.channels[name] = ch;
      ch.onmessage = (e) => !this.closed && this.hooks.onChannel(name, e.data);
      ch.onopen = () => this.checkConnected();
      // Gives the peer's end-of-session signal a moment to arrive first.
      ch.onclose = () => { if (!this.closed && !this.closing) this.closing = setTimeout(() => this.report('closed'), 1500); };
    }
    this.arm(config.role === 'viewer' ? 180000 : 120000);
    this.scheduleIce(config.iceServers);
  }

  /** Renews temporary relay credentials before they expire in long sessions. */
  scheduleIce(iceServers) {
    clearTimeout(this.iceTimer);
    const relay = (iceServers || []).find((e) => e.username);
    const expiry = Number(relay?.username.split(':')[0]) * 1000;
    if (!(expiry > 0) || this.closed) return;
    const delay = Math.min(12 * 3600_000, Math.max(30_000, (expiry - Date.now()) / 2));
    this.iceTimer = setTimeout(async () => {
      await this.refreshIce();
      if (this.closed) return;
      const current = this.pc.getConfiguration().iceServers;
      this.scheduleIce(current);
      const renewed = current.find((e) => e.username)?.username !== relay.username;
      // A live relay allocation only picks up new credentials through a fresh negotiation.
      if (renewed && this.config.role === 'host' && this.linkKnown === true && this.pc.signalingState === 'stable' && !this.recovering) {
        this.queue = this.queue.then(() => this.describe('offer', { iceRestart: true })).catch(() => this.hooks.onError('@reason.negotiation'));
      }
    }, delay);
  }

  arm(ms) {
    clearTimeout(this.timeout);
    this.timeout = setTimeout(() => {
      if (this.pc.connectionState === 'connected') return this.report('failed');
      if (this.remoteSet && this.canRestart()) this.recover();
      else this.report('failed');
    }, ms);
  }

  canRestart() {
    return this.restarts < MAX_RESTARTS;
  }

  updateIce(iceServers) {
    if (this.closed || !Array.isArray(iceServers)) return;
    try { this.pc.setConfiguration({ iceServers, iceTransportPolicy: this.config.iceTransportPolicy, bundlePolicy: 'max-bundle' }); } catch { /* keep previous servers */ }
    this.iceReady?.();
  }

  refreshIce() {
    return new Promise((resolve) => {
      const done = () => { clearTimeout(timer); this.iceReady = null; resolve(); };
      const timer = setTimeout(done, 1000);
      this.iceReady = done;
      api.session.refreshIce().catch(done);
    });
  }

  beginRecovery() {
    this.recovering = true;
    clearTimeout(this.settle);
    if (this.reported === 'connected') this.report('reconnecting');
    clearTimeout(this.timeout);
    this.timeout = setTimeout(() => {
      this.recovering = false;
      if (this.pc.connectionState !== 'connected') this.recover();
      else this.checkConnected();
    }, 15000);
  }

  checkConnected() {
    if (this.closed) return;
    const ready = this.pc.connectionState === 'connected' && Object.keys(CHANNELS).every((n) => this.isOpen(n));
    if (!ready || this.reported === 'connected') return;
    this.recovering = false;
    clearTimeout(this.timeout);
    clearTimeout(this.grace);
    this.everConnected = true;
    this.report('connected');
    clearTimeout(this.settle);
    this.settle = setTimeout(() => { this.restarts = 0; }, 30000);
    this.inspect();
    clearInterval(this.monitor);
    this.monitor = setInterval(() => this.inspect(), 5000);
  }

  onState() {
    if (this.closed) return;
    const st = this.pc.connectionState;
    clearTimeout(this.grace);
    if (st === 'connected') {
      this.checkConnected();
    } else if (st === 'failed') {
      this.recover();
    } else if (st === 'disconnected') {
      if (this.reported === 'connected') this.report('reconnecting');
      this.grace = setTimeout(() => { if (this.pc.connectionState !== 'connected') this.recover(); }, 4000);
    } else if (st === 'closed') {
      this.report('closed');
    }
  }

  recover() {
    if (this.closed || this.recovering) return undefined;
    if (!this.remoteSet || !this.canRestart()) return this.report(this.everConnected ? 'closed' : 'failed');
    this.restarts += 1;
    this.beginRecovery();
    if (this.config.role === 'viewer') {
      this.send({ kind: 'restart' });
      return undefined;
    }
    this.queue = this.queue.then(() => this.restartIce()).catch(() => this.hooks.onError('@reason.negotiation'));
    return undefined;
  }

  async restartIce() {
    await this.refreshIce();
    if (this.closed) return;
    if (this.pc.signalingState === 'have-local-offer') await this.pc.setLocalDescription({ type: 'rollback' });
    await this.describe('offer', { iceRestart: true });
  }

  /** A restart can succeed without a connection state change, so traffic on the new pair confirms it. */
  async confirmRecovery() {
    if (!this.recovering) return;
    const attempt = ++this.confirmation;
    const previous = new Map();
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 500));
      if (this.closed || !this.recovering || attempt !== this.confirmation) return;
      if (this.pc.connectionState !== 'connected') continue;
      const { pair } = await this.selectedPair().catch(() => ({}));
      if (!pair) continue;
      const received = (pair.bytesReceived || 0) + (pair.responsesReceived || 0);
      if (previous.has(pair.id) && received > previous.get(pair.id) && i >= 1) return this.checkConnected();
      previous.set(pair.id, received);
    }
    return undefined;
  }

  async describe(type, options) {
    this.holding = true;
    try {
      const desc = type === 'offer' ? await this.pc.createOffer(options) : await this.pc.createAnswer();
      await this.pc.setLocalDescription(desc);
      this.send({ kind: 'sdp', type, sdp: this.pc.localDescription.sdp });
      for (const c of this.heldIce.splice(0)) this.send(c);
    } finally {
      this.holding = false;
    }
    await this.outbox;
  }

  async selectedPair() {
    const stats = await this.pc.getStats();
    let pair;
    stats.forEach((s) => {
      if (s.type === 'transport' && s.selectedCandidatePairId) pair = stats.get(s.selectedCandidatePairId);
    });
    if (!pair) stats.forEach((s) => { if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') pair = s; });
    return { stats, pair };
  }

  async inspect() {
    if (this.closed || this.pc.connectionState !== 'connected' || this.reported !== 'connected') return;
    try {
      const { stats, pair } = await this.selectedPair();
      if (!pair || this.closed) return;
      const local = stats.get(pair.localCandidateId);
      const remote = stats.get(pair.remoteCandidateId);
      const relay = local?.candidateType === 'relay' || remote?.candidateType === 'relay';
      if (typeof pair.currentRoundTripTime === 'number') this.hooks.onLatency?.(Math.round(pair.currentRoundTripTime * 1000));
      if (this.linkKnown !== relay) {
        this.linkKnown = relay;
        set({ link: { relay } });
        api.session.link(relay).catch(() => {});
        if (this.videoSender && this.config.relayBudget) this.setQuality(this.level || 'auto', true);
      }
    } catch { /* stats are informative only */ }
  }

  report(state) {
    if (this.closed) return;
    if (state === 'connected') this.recovering = false;
    if (this.reported === state) return;
    this.reported = state;
    if (state !== 'connected') {
      clearInterval(this.monitor);
      this.linkKnown = undefined;
      set({ link: null });
    }
    api.session.rtcState(state).catch(() => {});
  }

  send(payload) {
    this.outbox = this.outbox.then(async () => {
      if (this.closed) return;
      try { await api.session.signal(payload); } catch (err) { if (!this.closed) this.hooks.onError(err.message); }
    });
    return this.outbox;
  }

  async startHost() {
    const q = this.config.quality;
    this.localStream = await navigator.mediaDevices.getDisplayMedia({
      audio: false,
      video: { width: { max: q.width }, height: { max: q.height }, frameRate: { max: q.fps } },
    });
    if (this.closed) return this.stopMedia();
    for (const track of this.localStream.getVideoTracks()) {
      track.contentHint = 'detail';
      track.onended = () => { if (!this.closed) this.hooks.onError('@reason.screenStopped'); };
      this.videoSender = this.pc.addTrack(track, this.localStream);
    }
    this.hooks.onLocalStream(this.localStream);
    this.arm(CONNECT_TIMEOUT);
    // Encodings only become available once the description is set.
    await this.describe('offer');
    this.setQuality('auto');
    return undefined;
  }

  /** Lowers the outgoing video on the viewer's request; never above the host's own limit. */
  setQuality(level, force = false) {
    const sender = this.videoSender;
    if (!sender || this.closed || (this.level === level && !force)) return;
    this.level = level;
    const factor = { auto: 1, medium: 0.6, low: 0.35 }[level] || 1;
    const scale = { auto: 1, medium: 1.25, low: 1.75 }[level] || 1;
    this.encoder = (this.encoder || Promise.resolve()).then(async () => {
      const params = sender.getParameters();
      if (!params.encodings?.length) return;
      const budget = this.linkKnown && this.config.relayBudget ? Math.min(this.config.quality.bitrate, this.config.relayBudget) : this.config.quality.bitrate;
      const encoding = params.encodings[0];
      encoding.maxBitrate = Math.max(300_000, Math.round(budget * factor));
      encoding.maxFramerate = level === 'low' ? Math.min(15, this.config.quality.fps) : this.config.quality.fps;
      encoding.scaleResolutionDownBy = scale;
      encoding.priority = 'high';
      encoding.networkPriority = 'high';
      // Text stays readable when the encoder drops frames instead of resolution.
      params.degradationPreference = level === 'low' ? 'balanced' : 'maintain-resolution';
      await sender.setParameters(params);
    }).catch(() => {});
  }

  handleSignal(payload) {
    this.queue = this.queue.then(() => this.apply(payload)).catch((err) => {
      if (!this.closed) { console.error(err); this.hooks.onError('@reason.negotiation'); }
    });
  }

  async apply(p) {
    if (this.closed) return;
    if (p.kind === 'restart') {
      // The host owns offers; restart on the viewer's behalf unless one is already under way.
      if (!this.remoteSet || this.pc.signalingState === 'have-local-offer') return;
      if (!this.recovering) {
        if (!this.canRestart()) return this.report('closed');
        this.restarts += 1;
        this.beginRecovery();
      }
      await this.restartIce();
      return;
    }
    if (p.kind === 'sdp') {
      if (!/a=fingerprint:/i.test(p.sdp)) throw new Error('@reason.badNegotiation');
      const ufrag = ufragOf(p.sdp);
      if (p.type === 'answer' && this.config.quality?.bitrate) {
        try {
          await this.pc.setRemoteDescription({ type: p.type, sdp: withStartBitrate(p.sdp, this.config.quality.bitrate) });
        } catch {
          await this.pc.setRemoteDescription({ type: p.type, sdp: p.sdp });
        }
      } else await this.pc.setRemoteDescription({ type: p.type, sdp: p.sdp });
      this.remoteSet = true;
      this.remoteUfrag = ufrag;
      for (const c of this.pendingIce.splice(0)) {
        if (!c.usernameFragment || !ufrag || c.usernameFragment === ufrag) await this.pc.addIceCandidate(c).catch(() => {});
      }
      if (p.type === 'answer') {
        this.setQuality(this.level || 'auto', true);
        this.confirmRecovery();
      }
      if (p.type === 'offer') {
        const renegotiation = Boolean(this.answered);
        this.answered = true;
        if (renegotiation) {
          if (!this.recovering && this.pc.connectionState !== 'connected') this.beginRecovery();
          await this.refreshIce();
          if (this.closed) return;
        } else this.arm(CONNECT_TIMEOUT);
        await this.describe('answer');
        this.confirmRecovery();
      }
    } else if (p.kind === 'ice') {
      const c = { candidate: p.candidate, sdpMid: p.sdpMid, sdpMLineIndex: p.sdpMLineIndex, usernameFragment: p.usernameFragment };
      const current = this.remoteSet && (!c.usernameFragment || !this.remoteUfrag || c.usernameFragment === this.remoteUfrag);
      if (current) await this.pc.addIceCandidate(c).catch(() => {});
      else if (this.pendingIce.length < 100) this.pendingIce.push(c);
    }
  }

  isOpen(name) {
    return this.channels[name]?.readyState === 'open';
  }

  sendOn(name, data) {
    if (!this.isOpen(name)) return false;
    this.channels[name].send(typeof data === 'object' && !(data instanceof Uint8Array) ? JSON.stringify(data) : data);
    return true;
  }

  drain(name) {
    const ch = this.channels[name];
    if (!ch || ch.bufferedAmount < 1024 * 1024) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => { ch.removeEventListener('bufferedamountlow', done); ch.removeEventListener('close', done); resolve(); };
      ch.addEventListener('bufferedamountlow', done);
      ch.addEventListener('close', done);
    });
  }

  stopMedia() {
    this.localStream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timeout);
    clearTimeout(this.grace);
    clearTimeout(this.settle);
    clearInterval(this.monitor);
    clearTimeout(this.iceTimer);
    clearTimeout(this.closing);
    this.stopMedia();
    for (const ch of Object.values(this.channels)) ch.close();
    this.pc.close();
  }
}

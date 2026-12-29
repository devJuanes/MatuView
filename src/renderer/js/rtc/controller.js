import { api, state, set } from '../store.js';
import { PeerSession } from './peer.js';
import { FileChannel } from './files.js';
import { dismissBanner } from '../ui/notify.js';

export const rtc = { peer: null, files: null, chat: [], unread: 0, chatOpen: false, stream: null, local: null, onIncoming: null };

export function startRtc(config) {
  stopRtc();
  const peer = new PeerSession(config, {
    onStream: (stream) => { rtc.stream = stream; set({ rtcTick: Date.now() }); },
    onLocalStream: (stream) => { rtc.local = stream; set({ rtcTick: Date.now() }); },
    onLatency: (ms) => { rtc.latency = ms; },
    onChannel,
    onError: (message) => api.session.end(message).catch(() => {}),
  });
  rtc.peer = peer;
  rtc.files = new FileChannel(peer);
  rtc.files.onRequest = (file) => rtc.onIncoming?.({ kind: 'file', ...file });
  rtc.files.onSettled = (id) => dismissBanner(id);
  set({ rtcTick: Date.now(), link: null });
  if (config.role === 'host') {
    peer.startHost().catch((err) => {
      if (!peer.closed) api.session.end(err.name === 'NotAllowedError' || err.name === 'AbortError' ? '@reason.captureFailed' : '@reason.streamFailed').catch(() => {});
    });
  }
}

function onChannel(name, data) {
  if (name === 'files') return rtc.files.receive(data);
  if (typeof data !== 'string' || data.length > 8192) return;
  let msg;
  try { msg = JSON.parse(data); } catch { return; }
  if (name === 'input') {
    const s = state.session;
    if (s.role === 'host' && s.state === 'connected' && s.control === 'granted') api.control.input(msg);
    return;
  }
  if (name === 'chat' && typeof msg?.quality === 'string') {
    if (state.session.role === 'host' && QUALITY.includes(msg.quality)) rtc.peer.setQuality(msg.quality);
    return;
  }
  if (name === 'chat' && typeof msg?.text === 'string') {
    const text = msg.text.trim().slice(0, 2000);
    if (!text) return;
    pushChat({ mine: false, text, at: new Date().toISOString() });
    const seen = chatVisible();
    if (!seen) rtc.unread++;
    set({ chatTick: Date.now() });
    rtc.onIncoming?.({ kind: 'chat', text, seen });
  }
}

export function chatVisible() {
  return rtc.chatOpen && state.route === 'remote' && document.hasFocus() && !state.settings.pin?.locked;
}

function pushChat(message) {
  rtc.chat.push(message);
  if (rtc.chat.length > 500) rtc.chat.shift();
}

export const QUALITY = ['auto', 'medium', 'low'];

export function requestQuality(level) {
  return QUALITY.includes(level) && Boolean(rtc.peer?.sendOn('chat', { quality: level }));
}

export function sendChat(text) {
  const clean = text.trim().slice(0, 2000);
  if (!clean || !rtc.peer?.sendOn('chat', { text: clean })) return false;
  pushChat({ mine: true, text: clean, at: new Date().toISOString() });
  set({ chatTick: Date.now() });
  return true;
}

export function sendInput(event) {
  if (state.session.role === 'viewer' && state.session.control === 'granted') rtc.peer?.sendOn('input', event);
}

export function stopRtc() {
  rtc.files?.close();
  rtc.peer?.close();
  Object.assign(rtc, { peer: null, files: null, chat: [], unread: 0, chatOpen: false, stream: null, local: null, latency: null });
}

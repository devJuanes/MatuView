'use strict';

const v = require('./validation');

const PROTOCOL_VERSION = 2;
const MAX_SIGNAL_SIZE = 64 * 1024;
const PLATFORMS = ['win32', 'darwin', 'linux', 'other'];
const CONTROL_ACTIONS = ['request', 'grant', 'deny', 'revoke', 'release', 'invite'];

function registrationMessage(id, nonce) {
  return `matuview/register/v${PROTOCOL_VERSION}|${id}|${nonce}`;
}

function signalMessage(sessionId, senderId, payload) {
  const body = { ...payload };
  delete body.signature;
  const ordered = Object.keys(body).sort().map((key) => [key, body[key]]);
  return `matuview/signal/v${PROTOCOL_VERSION}|${sessionId}|${senderId}|${JSON.stringify(ordered)}`;
}

function parseJson(raw) {
  const textValue = typeof raw === 'string' ? raw : raw.toString('utf8');
  if (textValue.length > MAX_SIGNAL_SIZE) v.fail('Mensaje demasiado grande');
  let parsed;
  try {
    parsed = JSON.parse(textValue);
  } catch {
    v.fail('JSON inválido');
  }
  return v.object(parsed, 'mensaje');
}

function validateSignalPayload(input, { signed = true } = {}) {
  const p = v.object(input, 'payload');
  const seq = v.number(p.seq, 'seq', { min: 1, max: Number.MAX_SAFE_INTEGER, integer: true });
  let out;
  switch (p.kind) {
    case 'sdp':
      out = {
        kind: 'sdp',
        seq,
        type: v.oneOf(p.type, 'type', ['offer', 'answer']),
        sdp: v.string(p.sdp, 'sdp', { min: 1, max: 48 * 1024 }),
      };
      break;
    case 'ice':
      out = {
        kind: 'ice',
        seq,
        candidate: v.string(p.candidate, 'candidate', { min: 1, max: 1024 }),
        sdpMid: p.sdpMid == null ? null : v.string(p.sdpMid, 'sdpMid', { max: 64 }),
        sdpMLineIndex: p.sdpMLineIndex == null ? null : v.number(p.sdpMLineIndex, 'sdpMLineIndex', { min: 0, max: 64, integer: true }),
        usernameFragment: p.usernameFragment == null ? null : v.string(p.usernameFragment, 'usernameFragment', { max: 256 }),
      };
      break;
    case 'control':
      out = {
        kind: 'control',
        seq,
        action: v.oneOf(p.action, 'action', CONTROL_ACTIONS),
        reason: p.reason == null ? '' : v.string(p.reason, 'reason', { max: 200 }),
      };
      break;
    case 'restart':
      out = { kind: 'restart', seq };
      break;
    default:
      v.fail('Tipo de señal desconocido');
  }
  if (signed) out.signature = v.string(p.signature, 'signature', { min: 80, max: 100 });
  return out;
}

function validateInputEvent(input) {
  const e = v.object(input, 'evento');
  const unit = (n, label) => v.number(n, label, { min: 0, max: 1 });
  switch (e.t) {
    case 'move':
      return { t: 'move', x: unit(e.x, 'x'), y: unit(e.y, 'y') };
    case 'button':
      return {
        t: 'button',
        x: unit(e.x, 'x'),
        y: unit(e.y, 'y'),
        b: v.number(e.b, 'b', { min: 0, max: 2, integer: true }),
        down: v.boolean(e.down, 'down'),
      };
    case 'wheel':
      return { t: 'wheel', dx: v.number(e.dx, 'dx', { min: -20, max: 20 }), dy: v.number(e.dy, 'dy', { min: -20, max: 20 }) };
    case 'key':
      return { t: 'key', code: v.string(e.code, 'code', { min: 1, max: 32, pattern: /^[A-Za-z0-9]+$/ }), down: v.boolean(e.down, 'down') };
    case 'reset':
      return { t: 'reset' };
    default:
      v.fail('Evento de entrada desconocido');
  }
}

function isPrivateHost(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host === '::1' || host.endsWith('.local')) return true;
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

function validateServerUrl(value) {
  let url;
  try {
    url = new URL(v.string(value, 'URL del servidor', { min: 6, max: 300 }));
  } catch {
    v.error('errors.serverUrl');
  }
  if (url.username || url.password) v.error('errors.serverUrlCredentials');
  if (url.protocol === 'wss:') return url.href;
  if (url.protocol === 'ws:') {
    if (isPrivateHost(url.hostname)) return url.href;
    v.error('errors.serverUrlTls');
  }
  v.error('errors.serverUrlScheme');
}

const STUN_URL = /^stuns?:[^\s/?#@]{1,250}$/i;
const TURN_URL = /^turns?:[^\s/?#@]{1,250}(\?transport=(udp|tcp))?$/i;

/** Validates the ICE servers delivered by the signaling service. */
function validateIceServers(list) {
  if (!Array.isArray(list) || list.length > 8) v.fail('Lista ICE inválida');
  return list.map((entry) => {
    v.object(entry, 'ICE');
    const urls = (Array.isArray(entry.urls) ? entry.urls : [entry.urls]).map((u) => v.string(u, 'ICE', { min: 6, max: 280 }));
    if (!urls.length || urls.length > 8) v.fail('Lista ICE inválida');
    if (urls.every((u) => STUN_URL.test(u))) return { urls };
    if (!urls.every((u) => TURN_URL.test(u))) v.fail('URL ICE inválida');
    return {
      urls,
      username: v.string(entry.username, 'ICE user', { min: 1, max: 256 }),
      credential: v.string(entry.credential, 'ICE credential', { min: 1, max: 512 }),
    };
  });
}

module.exports = {
  STUN_URL,
  TURN_URL,
  validateIceServers,
  PROTOCOL_VERSION,
  MAX_SIGNAL_SIZE,
  PLATFORMS,
  registrationMessage,
  signalMessage,
  parseJson,
  validateSignalPayload,
  validateInputEvent,
  validateServerUrl,
};

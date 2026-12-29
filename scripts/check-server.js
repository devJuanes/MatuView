'use strict';

// Verifies a deployed MatuView signaling server and, optionally, its STUN and TURN hosts.
//   npm run check:server -- wss://SIGNALING_HOST [stun:HOST:3478] [turn:HOST:3478]

const dgram = require('node:dgram');
const net = require('node:net');
const tls = require('node:tls');
const crypto = require('node:crypto');
const WebSocket = require('ws');
const keys = require('../src/shared/crypto');
const P = require('../src/shared/protocol');
const { accountsFromSignaling } = require('../src/main/core/config');

let failures = 0;
function report(ok, label, detail = '') {
  if (ok === false) failures += 1;
  console.log(`${ok === true ? 'OK  ' : ok === false ? 'FAIL' : 'WARN'}  ${label}${detail ? ` — ${detail}` : ''}`);
}

async function step(label, fn) {
  try { return await fn(); } catch (err) { report(false, label, err.cause?.code || err.message); return undefined; }
}

function handshake(url, accountToken) {
  return new Promise((resolve, reject) => {
    const pair = keys.generateKeyPair();
    const id = keys.deviceIdFromPublicKey(pair.publicKey);
    const ws = new WebSocket(url, { handshakeTimeout: 10000, followRedirects: false });
    const timer = setTimeout(() => { ws.terminate(); reject(new Error('timeout')); }, 15000);
    let version = null;
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw);
      if (msg.type === 'challenge') {
        version = msg.version;
        ws.send(JSON.stringify({
          type: 'register', id, name: 'check', platform: 'other', publicKey: pair.publicKey,
          signature: keys.sign(pair.privateKey, P.registrationMessage(id, msg.nonce)),
          ...(accountToken ? { accountToken } : {}),
        }));
      }
      if (msg.type === 'registered') {
        clearTimeout(timer);
        ws.close(1000);
        resolve({ version, code: 'registered' });
      }
    });
    ws.on('error', (err) => { clearTimeout(timer); reject(err); });
    ws.on('close', (code) => { clearTimeout(timer); resolve({ version, code }); });
  });
}

function stunRequest() {
  const buf = Buffer.alloc(20);
  buf.writeUInt16BE(0x0001, 0);
  buf.writeUInt32BE(0x2112a442, 4);
  crypto.randomFillSync(buf, 8, 12);
  return buf;
}

const isStunReply = (req, res) => res.length >= 20 && res.readUInt16BE(0) === 0x0101 && res.subarray(8, 20).equals(req.subarray(8, 20));

function udpStun(host, port) {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket(net.isIPv6(host) ? 'udp6' : 'udp4');
    const req = stunRequest();
    const resend = setInterval(() => socket.send(req, port, host), 1000);
    const timer = setTimeout(() => done(new Error('sin respuesta UDP')), 4000);
    const done = (err) => { clearTimeout(timer); clearInterval(resend); socket.close(); err ? reject(err) : resolve(); };
    socket.on('message', (res) => { if (isStunReply(req, res)) done(); });
    socket.on('error', done);
    socket.send(req, port, host);
  });
}

function streamStun(host, port, secure) {
  return new Promise((resolve, reject) => {
    const req = stunRequest();
    const socket = secure ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
    const timer = setTimeout(() => done(new Error('sin respuesta')), 5000);
    const done = (err) => { clearTimeout(timer); socket.destroy(); err ? reject(err) : resolve(); };
    socket.on(secure ? 'secureConnect' : 'connect', () => socket.write(req));
    let data = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      data = Buffer.concat([data, chunk]);
      if (data.length >= 20) done(isStunReply(req, data) ? null : new Error('respuesta inesperada'));
    });
    socket.on('error', done);
  });
}

async function checkIce(url) {
  const m = /^(stuns?|turns?):(\[[^\]]+\]|[^:?]+)(?::(\d+))?(?:\?transport=(udp|tcp))?$/i.exec(url);
  if (!m) return report(false, url, 'URL inválida');
  const scheme = m[1].toLowerCase();
  const secure = scheme.endsWith('s');
  const host = m[2].replace(/^\[|\]$/g, '');
  const port = Number(m[3] || (secure ? 5349 : 3478));
  const transport = secure ? 'tls' : (m[4] || 'udp');
  await step(`${scheme.toUpperCase()} ${transport}`, async () => {
    if (transport === 'udp') await udpStun(host, port);
    else await streamStun(host, port, secure);
    report(true, `${scheme.toUpperCase()} alcanzable por ${transport}`, `${host}:${port}`);
  });
  return undefined;
}

async function main() {
  const [target, ...ice] = process.argv.slice(2);
  const url = P.validateServerUrl(target || '');
  report(url.startsWith('wss:') || null, 'Transporte cifrado', url.startsWith('wss:') ? 'wss://' : 'solo apto para desarrollo');
  const base = accountsFromSignaling(url);

  const health = await step('Health', async () => {
    const res = await fetch(`${base}/health`, { signal: AbortSignal.timeout(8000), redirect: 'error' });
    const body = await res.json();
    if (body.service !== 'matuview-signaling') throw new Error('respuesta inesperada');
    report(true, 'Servidor de señalización responde');
    return body;
  });
  if (health) {
    report(Boolean(health.accounts), 'Servicio de cuentas activo');
    report(health.turn ? true : null, 'TURN configurado en el servidor', health.turn ? 'sí' : 'no');
  }

  await step('API de cuentas', async () => {
    const res = await fetch(`${base}/v1/auth/session`, { signal: AbortSignal.timeout(8000), redirect: 'error' });
    report(res.status === 401, 'API de cuentas exige autenticación', `HTTP ${res.status}`);
  });

  if (health?.accounts) {
    await step('Registro', async () => {
      const anonymous = await handshake(url);
      report(anonymous.version === P.PROTOCOL_VERSION, 'Versión del protocolo', String(anonymous.version));
      report(anonymous.code === 4004, 'Registro rechazado sin cuenta', String(anonymous.code));
      const forged = await handshake(url, 'mv1.e30.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
      report(forged.code === 4002, 'Registro rechazado con token falso', String(forged.code));
    });
  }
  for (const entry of ice) await checkIce(entry);
  console.log(failures ? `\n${failures} comprobación(es) fallida(s).` : '\nComprobaciones superadas.');
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});

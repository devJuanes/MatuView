'use strict';

const test = require('node:test');
const assert = require('node:assert');
const WebSocket = require('ws');
const keys = require('../src/shared/crypto');
const P = require('../src/shared/protocol');
const { createServer } = require('../server/app');
const { loadConfig } = require('../server/config');

function client(port, name) {
  const pair = keys.generateKeyPair();
  const id = keys.deviceIdFromPublicKey(pair.publicKey);
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  const inbox = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw);
    if (msg.type === 'challenge') {
      ws.send(JSON.stringify({ type: 'register', id, name, platform: 'linux', publicKey: pair.publicKey, signature: keys.sign(pair.privateKey, P.registrationMessage(id, msg.nonce)) }));
      return;
    }
    const w = waiters.findIndex((x) => x.type === msg.type);
    if (w >= 0) waiters.splice(w, 1)[0].resolve(msg); else inbox.push(msg);
  });
  const next = (type) => {
    const i = inbox.findIndex((m) => m.type === type);
    if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0]);
    return new Promise((resolve) => waiters.push({ type, resolve }));
  };
  return { id, ws, next, send: (m) => ws.send(JSON.stringify(m)), pair };
}

test('signaling registers devices and negotiates a session', async () => {
  const app = createServer({ ...loadConfig({}), host: '127.0.0.1', port: 0, dataDir: null });
  const { port } = await app.listen();
  try {
    const a = client(port, 'A');
    const b = client(port, 'B');
    await a.next('registered');
    await b.next('registered');

    const requestId = keys.randomToken();
    a.send({ type: 'session.request', requestId, target: '999999999' === a.id ? '999999998' : '999999999' });
    assert.strictEqual((await a.next('session.closed')).reason, 'unknown');

    a.send({ type: 'session.request', requestId, target: b.id });
    const incoming = await b.next('session.incoming');
    assert.strictEqual(incoming.peer.id, a.id);
    a.send({ type: 'session.respond', requestId, accept: true }); // the requester cannot accept for the host
    b.send({ type: 'session.respond', requestId, accept: true });
    const sa = await a.next('session.started');
    const sb = await b.next('session.started');
    assert.strictEqual(sa.role, 'viewer');
    assert.strictEqual(sb.role, 'host');

    const payload = P.validateSignalPayload({ kind: 'control', seq: 1, action: 'request' }, { signed: false });
    payload.signature = keys.sign(a.pair.privateKey, P.signalMessage(sa.sessionId, a.id, payload));
    a.send({ type: 'signal', sessionId: sa.sessionId, token: sb.token, payload });
    assert.strictEqual((await a.next('error')).code, 'invalid');
    a.send({ type: 'signal', sessionId: sa.sessionId, token: sa.token, payload });
    const relayed = await b.next('signal');
    assert.ok(keys.verify(a.pair.publicKey, P.signalMessage(sb.sessionId, a.id, relayed.payload), relayed.payload.signature));

    b.send({ type: 'session.end', sessionId: sb.sessionId, token: sb.token });
    assert.strictEqual((await a.next('session.ended')).sessionId, sa.sessionId);
  } finally {
    await app.close();
  }
});

test('rejects browser origins and bad signatures', async () => {
  const app = createServer({ ...loadConfig({}), host: '127.0.0.1', port: 0, dataDir: null });
  const { port } = await app.listen();
  try {
    const bad = new WebSocket(`ws://127.0.0.1:${port}`, { origin: 'https://evil.example' });
    await new Promise((resolve) => bad.on('error', resolve));

    const pair = keys.generateKeyPair();
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    ws.on('message', (raw) => {
      if (JSON.parse(raw).type === 'challenge') {
        ws.send(JSON.stringify({ type: 'register', id: keys.deviceIdFromPublicKey(pair.publicKey), name: 'x', platform: 'linux', publicKey: pair.publicKey, signature: keys.sign(pair.privateKey, 'nope') }));
      }
    });
    const code = await new Promise((resolve) => ws.on('close', resolve));
    assert.strictEqual(code, 4003);
  } finally {
    await app.close();
  }
});

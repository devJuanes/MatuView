'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');

const { fakeMatuDB, KEY } = require('./helpers/fake-matudb');
const { createServer } = require('../server/app');
const { loadConfig } = require('../server/config');
const { resolveConfig } = require('../src/main/core/config');
const P = require('../src/shared/protocol');
const { Settings } = require('../src/main/core/settings');
const { SecretStore } = require('../src/main/core/secret-store');
const { AccountStore } = require('../src/main/core/account-store');
const { DeviceBook } = require('../src/main/core/devices');
const { RecordList } = require('../src/main/core/records');
const { loadIdentity } = require('../src/main/core/identity');
const { PinService } = require('../src/main/services/security/pin');
const { SignalingClient } = require('../src/main/services/signaling-client');
const { SessionManager } = require('../src/main/services/session-manager');
const { HttpAuthProvider } = require('../src/main/services/auth/provider');
const { AuthService } = require('../src/main/services/auth/auth-service');
const { runDiagnostics } = require('../src/main/services/diagnostics');

const vault = { available: true, encrypt: async (s) => s, decrypt: async (s) => s };
const account = { name: 'Ana Ruiz', email: 'ana@example.com', password: 'correcta1', acceptTerms: true };

async function until(fn, ms = 4000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function server(t, extra = {}) {
  const db = fakeMatuDB();
  await new Promise((r) => db.server.listen(0, '127.0.0.1', r));
  const config = loadConfig({
    MATUVIEW_HOST: '127.0.0.1',
    MATUDB_URL: `http://127.0.0.1:${db.server.address().port}`,
    MATUDB_PROJECT_ID: 'proj',
    MATUDB_API_KEY: KEY,
    MATUVIEW_TOKEN_SECRET: 's'.repeat(40),
    MATUVIEW_STUN_URLS: 'stun:stun.example.com:3478',
    MATUVIEW_TURN_URLS: 'turn:turn.example.com:3478?transport=udp,turn:turn.example.com:3478?transport=tcp,turns:turn.example.com:5349?transport=tcp',
    MATUVIEW_TURN_SECRET: 'relay-secret',
    MATUVIEW_SESSION_GRACE_MS: '5000',
    ...extra,
  });
  const app = createServer({ ...config, port: 0, dataDir: null });
  const { port } = await app.listen();
  t.after(async () => {
    await app.close();
    db.server.closeAllConnections();
    db.server.close();
  });
  return { db, app, port };
}

async function device(t, port, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matuview-net-'));
  const file = (n) => path.join(dir, n);
  const secrets = await new SecretStore(file('secrets.json'), vault).load();
  const settings = new Settings(file('settings.json'), { deviceName: name, downloadsDir: dir, secrets });
  const identity = await loadIdentity(file('identity.json'), vault);
  const devices = new DeviceBook(file('devices.json'), identity.id);
  const pin = new PinService(secrets);
  const auth = new AuthService({ store: new AccountStore(file('account.json'), secrets), provider: new HttpAuthProvider(`http://127.0.0.1:${port}`) });
  let sessions;
  const signaling = new SignalingClient(identity, () => ({ name, platform: 'linux', version: '0.1.0' }), {
    accountToken: () => auth.session?.token, resume: () => sessions.resumeInfo(),
  });
  signaling.onExpired = () => auth.renew();
  const noop = () => {};
  sessions = new SessionManager({
    identity, settings, devices, history: new RecordList(file('h.json')), signaling, pin,
    capture: { reset: noop, select: noop, list: async () => [{ id: 's' }] }, input: { disable: noop, kind: 'x11' }, transfers: { abortAll: noop },
  });
  t.after(() => { sessions.finish(); signaling.disconnect(); clearTimeout(auth.timer); });
  const online = async () => {
    const ready = once(signaling, 'ready');
    signaling.connect(`ws://127.0.0.1:${port}`);
    await ready;
  };
  return { identity, auth, signaling, sessions, online };
}

test('release builds only use the official endpoints', () => {
  const source = { signaling: 'wss://signal.example.com', accounts: '', website: 'https://matubyte.com/' };
  const env = { MATUVIEW_SERVER_URL: 'ws://127.0.0.1:1', MATUVIEW_AUTH_URL: 'http://127.0.0.1:1', MATUVIEW_RELAY_ONLY: '1' };
  const prod = resolveConfig({ packaged: true, env, source });
  assert.strictEqual(prod.signaling, 'wss://signal.example.com/');
  assert.strictEqual(prod.accounts, 'https://signal.example.com');
  assert.deepStrictEqual([prod.development, prod.relayOnly], [false, false]);
  assert.throws(() => resolveConfig({ packaged: true, env, source: { signaling: '' } }), /wss/);
  assert.throws(() => resolveConfig({ packaged: true, env, source: { signaling: 'ws://10.0.0.1' } }), /wss/);
  assert.throws(() => resolveConfig({ packaged: true, env, source: { ...source, accounts: 'http://a.example.com' } }), /https/);
  const dev = resolveConfig({ packaged: false, env, source, envFile: '/nonexistent' });
  assert.deepStrictEqual([dev.signaling, dev.relayOnly], ['ws://127.0.0.1:1/', true]);
});

test('production server config requires accounts, TLS, STUN and TURN', () => {
  assert.throws(() => loadConfig({ MATUVIEW_ENV: 'production' }), /MatuDB.*TLS.*STUN.*TURN/);
  assert.throws(() => loadConfig({ MATUVIEW_TURN_URLS: 'turn:t.example.com' }), /TURN_SECRET/);
  assert.throws(() => P.validateIceServers([{ urls: 'turn:t.example.com' }]));
  assert.throws(() => P.validateIceServers([{ urls: 'https://t.example.com' }]));
});

test('devices need an account, are stored centrally and can be revoked', async (t) => {
  const { db, port, app } = await server(t);
  const a = await device(t, port, 'A');
  const b = await device(t, port, 'B');

  a.signaling.connect(`ws://127.0.0.1:${port}`);
  await until(() => a.signaling.status.state === 'error');
  assert.strictEqual(a.signaling.status.detail, '@server.account');

  await a.auth.register(account);
  await b.auth.login(account);
  await a.online();
  await b.online();
  assert.strictEqual(a.signaling.status.turn, true);
  assert.deepStrictEqual(db.tables.devices.map((d) => d.name).sort(), ['A', 'B']);
  assert.ok(db.tables.auth_sessions.every((s) => s.device_id));

  const list = await a.auth.devices();
  assert.strictEqual(list.length, 2);
  assert.ok(list.every((d) => d.online && d.signedIn && d.appVersion === '0.1.0'));

  const lookup = await a.signaling.request('device.lookup', 'device.lookup', { id: b.identity.id });
  assert.strictEqual(lookup.status, 'available');
  assert.strictEqual((await a.signaling.request('device.lookup', 'device.lookup', { id: a.identity.id })).status, 'self');

  const diag = await runDiagnostics(a);
  assert.ok(diag.account.ok && diag.service.ok);
  const relay = diag.ice.find((e) => e.credential);
  assert.strictEqual(relay.urls.length, 3);
  assert.ok(Number(relay.username.split(':')[0]) <= Date.now() / 1000 + 61);
  assert.ok(!JSON.stringify(diag).includes('relay-secret'));

  // Self connection is refused by the client and by the server.
  assert.throws(() => a.sessions.connect(a.identity.id), { key: 'reason.self' });
  assert.strictEqual(a.sessions.current, null);
  const closed = once(a.signaling, 'message');
  a.signaling.send({ type: 'session.request', requestId: 'r'.repeat(20), target: a.identity.id });
  assert.strictEqual((await closed)[0].reason, 'self');
  assert.strictEqual(app.signaling.sessions.requests.size, 0);

  await assert.rejects(a.auth.changePassword({ current: 'equivocada1', next: 'nuevaclave1' }), { code: 'wrong_password' });
  await a.auth.changePassword({ current: account.password, next: 'nuevaclave1' });
  await until(() => b.signaling.status.state === 'error');
  assert.strictEqual(a.signaling.status.state, 'online');

  await b.auth.login({ email: account.email, password: 'nuevaclave1' });
  await b.online();
  await a.auth.revokeDevice(b.identity.id);
  await until(() => b.signaling.status.state === 'error');
  assert.deepStrictEqual((await a.auth.devices()).map((d) => d.id), [a.identity.id]);

  await b.auth.login({ email: account.email, password: 'nuevaclave1' });
  await b.online();
  db.tables.devices.find((d) => d.id === b.identity.id).revoked_at = new Date().toISOString();
  await app.signaling.revalidate();
  await until(() => b.signaling.status.detail === '@server.revoked');
  b.signaling.connect(`ws://127.0.0.1:${port}`);
  await until(() => b.signaling.status.state === 'error');
  assert.strictEqual(b.signaling.status.detail, '@server.revoked');
});

test('a session survives a signaling drop and is only connected after the peer link', async (t) => {
  const { db, port } = await server(t);
  const viewer = await device(t, port, 'Viewer');
  const host = await device(t, port, 'Host');
  await viewer.auth.register(account);
  await host.auth.login(account);
  await viewer.online();
  await host.online();

  const incoming = once(host.sessions, 'incoming');
  viewer.sessions.connect(host.identity.id);
  assert.strictEqual(viewer.sessions.snapshot().state, 'locating');
  await incoming;
  await until(() => viewer.sessions.snapshot().state === 'outgoing');
  const rtc = once(host.sessions, 'rtc');
  await host.sessions.respond(true);
  const [config] = await rtc;
  assert.ok(config.iceServers.some((e) => e.credential));
  assert.strictEqual(viewer.sessions.snapshot().state, 'negotiating');

  const sdp = 'v=0\r\na=fingerprint:sha-256 AA:BB\r\na=ice-ufrag:x\r\n';
  const got = once(viewer.sessions, 'signal');
  host.sessions.sendRtc({ kind: 'sdp', type: 'offer', sdp });
  assert.strictEqual((await got)[0].kind, 'sdp');
  viewer.sessions.setRtcState('connected');
  host.sessions.setRtcState('connected');
  host.sessions.report(host.sessions.current, { relayed: true });

  viewer.sessions.setRtcState('reconnecting');
  const restart = once(host.sessions, 'signal');
  viewer.sessions.sendRtc({ kind: 'restart' });
  assert.strictEqual((await restart)[0].kind, 'restart');
  const ice = once(host.sessions, 'ice');
  host.sessions.refreshIce();
  await ice;
  viewer.sessions.setRtcState('connected');

  const ready = once(viewer.signaling, 'ready');
  viewer.signaling.ws.terminate();
  await until(() => viewer.sessions.resumeInfo());
  const queued = once(host.sessions, 'signal');
  viewer.sessions.sendRtc({ kind: 'restart' });
  await ready;
  assert.strictEqual((await queued)[0].kind, 'restart');
  assert.strictEqual(viewer.sessions.snapshot().state, 'connected');

  const ended = once(viewer.sessions, 'ended');
  host.sessions.finish('@reason.youEnded');
  await ended;
  assert.strictEqual(host.sessions.history.list()[0].relayed, true);
  await until(() => db.tables.remote_sessions.length === 1);
  const row = db.tables.remote_sessions[0];
  assert.deepStrictEqual([row.status, row.relayed, row.viewer_device_id], ['completed', true, viewer.identity.id]);
});

test('trusted devices connect and take control while locked, and history is stored centrally', async (t) => {
  const { db, port } = await server(t);
  const viewer = await device(t, port, 'Laptop');
  const host = await device(t, port, 'Desktop');
  await viewer.auth.register(account);
  await host.auth.login(account);
  await viewer.online();
  await host.online();

  const h = host.sessions;
  let asked = 0;
  let enabled = 0;
  Object.assign(h, {
    canHostUnattended: () => true,
    confirmControl: async () => { asked += 1; return false; },
    ensureIndicator: () => {},
    input: { kind: 'x11', enable: async () => { enabled += 1; }, disable: () => {}, handle: () => {} },
    capture: { reset: () => {}, select: () => {}, display: () => null, list: async () => [{ id: 'a' }, { id: 'b' }] },
  });
  const peer = { id: viewer.identity.id, publicKey: viewer.identity.toPublic().publicKey, name: 'Laptop', platform: 'linux' };
  h.devices.add({ id: peer.id, peer });
  assert.throws(() => h.devices.setTrusted(peer.id, true), { key: 'errors.deviceUnlinked' });
  h.devices.remember(peer);
  h.devices.setTrusted(peer.id, true);
  assert.strictEqual(h.devices.isTrusted(peer), true);
  assert.strictEqual(h.devices.isTrusted({ ...peer, publicKey: 'other' }), false);

  await h.pin.setup('4321');
  h.pin.lock();
  const rtc = once(h, 'rtc');
  viewer.sessions.connect(host.identity.id);
  const [config] = await rtc;
  assert.ok(config.relayBudget > 0);
  assert.strictEqual(h.snapshot().unattended, true);
  viewer.sessions.setRtcState('connected');
  h.setRtcState('connected');
  await until(() => viewer.sessions.snapshot().control === 'granted');
  assert.deepStrictEqual([asked, enabled], [0, 1]);

  h.stopControl();
  await until(() => viewer.sessions.snapshot().control === 'off');
  viewer.sessions.requestControl();
  await until(() => viewer.sessions.snapshot().control === 'off');
  assert.strictEqual(enabled, 1);

  const updated = new Promise((resolve) => viewer.signaling.on('message', (m) => m.type === 'history.updated' && resolve()));
  viewer.sessions.finish('@reason.youEnded');
  await updated;
  assert.strictEqual(db.tables.remote_sessions[0].host_name, 'Desktop');
  const [entry] = await viewer.auth.history();
  assert.deepStrictEqual([entry.direction, entry.peerName, entry.control, entry.unattended, entry.outcome], ['outgoing', 'Desktop', true, true, 'completed']);
  viewer.sessions.history.merge([entry]);
  assert.strictEqual(viewer.sessions.history.list().length, 1);
  await viewer.auth.hideHistory(entry.id);
  assert.deepStrictEqual(await viewer.auth.history(), []);
  assert.strictEqual((await host.auth.history())[0].direction, 'incoming');
  await host.auth.hideHistory(null);
  assert.deepStrictEqual(await host.auth.history(), []);

  h.devices.setTrusted(peer.id, false);
  const incoming = once(h, 'incoming');
  viewer.sessions.connect(host.identity.id);
  await incoming;
  viewer.sessions.finish();
});

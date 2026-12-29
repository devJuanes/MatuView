'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const keys = require('../src/shared/crypto');
const i18n = require('../src/shared/i18n');
const { Settings } = require('../src/main/core/settings');
const { SecretStore } = require('../src/main/core/secret-store');
const { Preferences } = require('../src/main/core/preferences');
const { DeviceBook } = require('../src/main/core/devices');
const { RecordList } = require('../src/main/core/records');
const { loadIdentity } = require('../src/main/core/identity');
const { PinService } = require('../src/main/services/security/pin');
const { SessionManager } = require('../src/main/services/session-manager');

const vault = { available: true, encrypt: async (s) => Buffer.from(s).toString('hex'), decrypt: async (s) => Buffer.from(s, 'hex').toString() };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'matuview-sec-'));

async function open(dir) {
  const secrets = await new SecretStore(path.join(dir, 'secrets.json'), vault).load();
  const settings = new Settings(path.join(dir, 'settings.json'), { deviceName: 'PC', downloadsDir: dir, secrets });
  const pin = new PinService(secrets);
  const prefs = new Preferences({ settings, pin });
  return { secrets, settings, pin, prefs };
}

test('onboarding and preferences persist', async () => {
  const dir = tmp();
  const a = await open(dir);
  assert.strictEqual(a.prefs.get().onboarding, 'welcome');
  a.prefs.beginSetup();
  await a.prefs.updateSetup({ theme: 'dark', language: 'fr', pin: '4821' });
  assert.strictEqual((await open(dir)).prefs.get().onboarding, 'setup');
  a.prefs.completeSetup();
  await assert.rejects(a.prefs.updateSetup({ theme: 'light' }), { key: 'errors.notAllowed' });
  assert.throws(() => a.prefs.updateGeneral({ accessPolicy: 'deny' }), { key: 'errors.notAllowed' });
  await a.prefs.updateSecurity({ changes: { accessPolicy: 'pin', autoLockMinutes: 5 } });
  const b = (await open(dir)).prefs.get();
  assert.deepStrictEqual([b.onboarded, b.theme, b.language, b.accessPolicy, b.autoLockMinutes, b.pin.configured], [true, 'dark', 'fr', 'pin', 5, true]);
});

test('PIN is hashed, verified and throttled', async () => {
  const { pin, secrets } = await open(tmp());
  await assert.rejects(pin.setup('12'), { key: 'errors.pinFormat' });
  await pin.setup('135790');
  assert.ok(!JSON.stringify(secrets.get('pin')).includes('135790'));
  pin.lock();
  await assert.rejects(pin.unlock('000000'), { key: 'errors.pinWrong' });
  assert.strictEqual(pin.locked, true);
  await pin.unlock('135790');
  assert.strictEqual(pin.locked, false);
  await pin.change('135790', '2468');
  for (let i = 0; i < 4; i++) await assert.rejects(pin.verify('1111'), { key: 'errors.pinWrong' });
  await assert.rejects(pin.verify('1111'), { key: 'errors.pinThrottled' });
  await assert.rejects(pin.verify('2468'), { key: 'errors.pinThrottled' });
});

test('weakening security requires the PIN', async () => {
  const { pin, prefs, settings } = await open(tmp());
  await assert.rejects(prefs.updateSecurity({ changes: { accessPolicy: 'pin' } }), { key: 'errors.pinMissing' });
  await pin.setup('5555');
  await prefs.updateSecurity({ changes: { accessPolicy: 'deny' } });
  await assert.rejects(prefs.updateSecurity({ changes: { accessPolicy: 'ask' } }), { key: 'errors.pinWrong' });
  await prefs.updateSecurity({ changes: { accessPolicy: 'authorized' }, pin: '5555' });
  assert.strictEqual(await prefs.updateSecurity({ changes: { unattended: true }, pin: '5555' }, async () => false), false);
  assert.strictEqual(settings.get().unattended, false);
  await pin.remove('5555');
  prefs.dropPinDependent();
});

test('infrastructure settings are removed and cannot be changed by the user', async () => {
  const dir = tmp();
  const a = await open(dir);
  await a.secrets.set('turn', { 'turn:relay.example.com': 'hunter2' });
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({
    onboarding: 'done', serverUrl: 'wss://evil.example', iceMode: 'custom', customIce: [{ urls: 'turn:relay.example.com' }], relayOnly: true, autoConnect: false,
  }));
  const b = await open(dir);
  await b.secrets.queue;
  assert.strictEqual(b.secrets.get('turn'), null);
  const saved = fs.readFileSync(path.join(dir, 'settings.json'), 'utf8');
  assert.ok(!/serverUrl|iceMode|customIce|relayOnly|autoConnect/.test(saved));
  for (const key of ['serverUrl', 'customIce', 'iceMode', 'relayOnly', 'autoConnect']) {
    assert.throws(() => b.prefs.updateGeneral({ [key]: 'x' }), { key: 'errors.notAllowed' });
  }
  b.prefs.updateGeneral({ fileReceive: 'trusted', fileLimitMb: 500 });
  const c = (await open(dir)).prefs.get();
  assert.deepStrictEqual([c.fileReceive, c.fileLimitMb], ['trusted', 500]);
});

test('inbound policy is enforced by the session manager', async () => {
  const dir = tmp();
  const { settings, pin } = await open(dir);
  const identity = await loadIdentity(path.join(dir, 'identity.json'), vault);
  const devices = new DeviceBook(path.join(dir, 'devices.json'), identity.id);
  const sent = [];
  const signaling = Object.assign(new EventEmitter(), { send: (m) => { sent.push(m); return true; } });
  const noop = () => {};
  const manager = new SessionManager({
    identity, settings, devices, signaling, pin, history: new RecordList(path.join(dir, 'h.json')),
    capture: { reset: noop, list: async () => [] }, input: { disable: noop, kind: 'x11' }, transfers: { abortAll: noop },
    canHostUnattended: () => true,
  });
  const { publicKey } = keys.generateKeyPair();
  const peer = { id: keys.deviceIdFromPublicKey(publicKey), publicKey, name: 'Remote', platform: 'linux' };
  const incoming = () => { const requestId = keys.randomToken(); signaling.emit('message', { type: 'session.incoming', requestId, peer }); return requestId; };

  settings.update({ accessPolicy: 'deny' });
  incoming();
  assert.strictEqual(manager.current, null);
  assert.strictEqual(sent.at(-1).reason, 'policy');

  settings.update({ accessPolicy: 'authorized' });
  incoming();
  assert.strictEqual(manager.current, null);

  await pin.setup('9090');
  settings.update({ accessPolicy: 'pin' });
  const requestId = incoming();
  assert.strictEqual(manager.snapshot().requiresPin, true);
  signaling.emit('message', { type: 'session.started', sessionId: keys.randomToken(), token: keys.randomToken(), requestId, role: 'host', peer });
  assert.strictEqual(manager.current.state, 'incoming');
  await assert.rejects(manager.respond(true, null), { key: 'errors.pinWrong' });
  await manager.respond(true, '9090');
  assert.strictEqual(manager.current.state, 'accepting');
  manager.finish();

  devices.add({ id: peer.id, peer });
  devices.remember(peer);
  devices.setAuthorized(peer.id, true);
  settings.update({ accessPolicy: 'authorized' });
  incoming();
  assert.strictEqual(manager.current.state, 'incoming');
  manager.finish();
  settings.update({ unattended: true });
  incoming();
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(manager.current.state, 'accepting');
  assert.strictEqual(manager.snapshot().unattended, true);
  manager.finish();
  pin.lock();
  incoming();
  assert.strictEqual(manager.current.state, 'incoming');
  await assert.rejects(manager.respond(true), { key: 'errors.appLocked' });
});

test('every locale has the same keys and placeholders', () => {
  const read = (code) => JSON.parse(fs.readFileSync(path.join(i18n.LOCALES_DIR, `${code}.json`), 'utf8'));
  const base = read('es');
  const params = (s) => (s.match(/\{\w+\}/g) || []).sort().join();
  for (const code of i18n.LANGUAGES) {
    const dict = read(code);
    assert.deepStrictEqual(Object.keys(dict).sort(), Object.keys(base).sort(), code);
    for (const key of Object.keys(base)) {
      assert.ok(dict[key], `${code}:${key}`);
      assert.strictEqual(params(dict[key]), params(base[key]), `${code}:${key}`);
    }
  }
});

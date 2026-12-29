'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const keys = require('../src/shared/crypto');
const P = require('../src/shared/protocol');
const { loadIdentity } = require('../src/main/core/identity');
const { DeviceBook } = require('../src/main/core/devices');
const { Settings } = require('../src/main/core/settings');
const { RecordList } = require('../src/main/core/records');
const { TransferManager, safeFileName } = require('../src/main/services/transfers');
const { turnCredentials } = require('../server/ice');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'matuview-'));
const fileVault = { available: false };

test('identity persists across restarts', async () => {
  const file = path.join(tmp(), 'identity.json');
  const a = await loadIdentity(file, fileVault);
  const b = await loadIdentity(file, fileVault);
  assert.match(a.id, /^[1-9]\d{8}$/);
  assert.strictEqual(a.id, b.id);
  const vault = { available: true, encrypt: async (s) => Buffer.from(s).toString('hex'), decrypt: async (s) => Buffer.from(s, 'hex').toString() };
  const c = await loadIdentity(file, vault);
  assert.strictEqual(c.id, a.id);
  assert.strictEqual(c.protection, 'os');
  assert.ok(keys.verify(c.publicKey, 'hola', c.sign('hola')));
});

test('server URL requires TLS for public hosts', () => {
  assert.ok(P.validateServerUrl('ws://127.0.0.1:4400'));
  assert.ok(P.validateServerUrl('wss://relay.example.com'));
  assert.throws(() => P.validateServerUrl('ws://relay.example.com'));
  assert.throws(() => P.validateServerUrl('https://relay.example.com'));
});

test('input events are validated', () => {
  assert.throws(() => P.validateInputEvent({ t: 'move', x: 2, y: 0 }));
  assert.throws(() => P.validateInputEvent({ t: 'key', code: 'rm -rf', down: true }));
  assert.deepStrictEqual(P.validateInputEvent({ t: 'button', x: 0.5, y: 0.5, b: 0, down: true, extra: 1 }), { t: 'button', x: 0.5, y: 0.5, b: 0, down: true });
});

test('device authorization is bound to the pinned key', () => {
  const book = new DeviceBook(path.join(tmp(), 'd.json'), '123456789');
  const { publicKey } = keys.generateKeyPair();
  const id = keys.deviceIdFromPublicKey(publicKey);
  book.add({ id });
  assert.throws(() => book.setAuthorized(id, true));
  const peer = { id, publicKey, name: 'PC', platform: 'linux' };
  book.remember(peer);
  book.setAuthorized(id, true);
  assert.ok(book.isAuthorized(peer));
  const other = keys.generateKeyPair().publicKey;
  assert.ok(!book.isAuthorized({ id, publicKey: other }));
  assert.ok(!book.checkKey(id, other));
});

test('every verified peer can be trusted independently', () => {
  const file = path.join(tmp(), 'd.json');
  const peer = (name, platform) => {
    const { publicKey } = keys.generateKeyPair();
    return { id: keys.deviceIdFromPublicKey(publicKey), publicKey, name, platform };
  };
  const desktop = peer('Linux', 'linux');
  const phone = peer('Pixel', 'other');
  const legacy = peer('Windows', 'win32');
  fs.writeFileSync(file, JSON.stringify({ devices: [], known: { [legacy.id]: legacy.publicKey } }));

  const book = new DeviceBook(file, '123456789');
  book.backfill([{ peerId: legacy.id, peerName: legacy.name, platform: legacy.platform, startedAt: '2020-01-01T00:00:00.000Z' }]);
  book.remember(desktop);
  book.remember(phone);

  const reopened = new DeviceBook(file, '123456789');
  const list = reopened.candidates([], phone);
  assert.strictEqual(list[0].id, phone.id);
  assert.deepStrictEqual(new Set(list.map((d) => d.name)), new Set(['Linux', 'Pixel', 'Windows']));

  for (const p of [desktop, phone, legacy]) {
    reopened.add({ id: p.id, peer: reopened.describe(p.id) });
    reopened.setTrusted(p.id, true);
  }
  assert.deepStrictEqual(reopened.candidates(), []);
  for (const p of [desktop, phone, legacy]) assert.ok(reopened.isTrusted(p));
  reopened.setTrusted(desktop.id, false);
  assert.ok(!reopened.isTrusted(desktop));
  assert.ok(reopened.isTrusted(phone));

  reopened.remove(phone.id);
  assert.deepStrictEqual(reopened.candidates(), [{ id: phone.id, name: 'Pixel', platform: 'other' }]);
  reopened.forget(phone.id);
  assert.deepStrictEqual(reopened.candidates(), []);
});

test('turn credentials follow the coturn REST format', () => {
  const { username, credential } = turnCredentials('secret', '123456789', 60, 0);
  assert.strictEqual(username, '60:123456789');
  assert.strictEqual(credential, crypto.createHmac('sha1', 'secret').update(username).digest('base64'));
});

test('file names cannot escape the download folder', () => {
  assert.strictEqual(safeFileName('../../etc/passwd'), 'passwd');
  assert.strictEqual(safeFileName('..\\..\\x.exe'), 'x.exe');
  assert.strictEqual(safeFileName('CON.txt'), '_CON.txt');
});

test('transfers round-trip and verify integrity', async () => {
  const dir = tmp();
  const settings = new Settings(path.join(dir, 's.json'), { deviceName: 'a', downloadsDir: path.join(dir, 'in') });
  const records = new RecordList(path.join(dir, 'r.json'));
  const sender = new TransferManager({ settings, records });
  const receiver = new TransferManager({ settings, records });
  const src = path.join(dir, 'data.bin');
  const data = crypto.randomBytes(100000);
  fs.writeFileSync(src, data);
  const peer = { id: '123456789', name: 'x' };
  const offer = sender.offer(src, peer);
  receiver.incoming(offer, peer);
  await sender.begin(offer.id);
  await receiver.begin(offer.id);
  let digest = null;
  while (!digest) {
    const batch = await sender.read(offer.id);
    await receiver.write(offer.id, batch.chunks);
    digest = batch.digest;
  }
  assert.ok(await receiver.complete(offer.id, digest));
  assert.ok(fs.readFileSync(path.join(dir, 'in', 'data.bin')).equals(data));
});

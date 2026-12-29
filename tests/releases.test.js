'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { once } = require('node:events');

const { fakeMatuDB, KEY } = require('./helpers/fake-matudb');
const { createServer } = require('../server/app');
const { loadConfig } = require('../server/config');
const { ReleaseService } = require('../server/releases');
const { Updater, detectKind } = require('../src/main/services/updater');
const { loadIdentity } = require('../src/main/core/identity');
const { SignalingClient } = require('../src/main/services/signaling-client');
const R = require('../src/shared/releases');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'matuview-rel-'));
const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
const pub = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');

function makeRelease(dir, version, { mandatory = false, write = true } = {}) {
  const assets = {};
  const files = {};
  const names = { 'win-x64': `MatuView-Setup-${version}-x64.exe`, 'linux-appimage-x64': `MatuView-${version}-x86_64.AppImage`, 'linux-deb-x64': `matuview_${version}_amd64.deb` };
  for (const [kind, file] of Object.entries(names)) {
    const body = crypto.randomBytes(4096);
    files[file] = body;
    assets[kind] = { file, size: body.length, sha256: crypto.createHash('sha256').update(body).digest('hex') };
    assert.strictEqual(R.assetKind(file), kind);
    if (write) {
      fs.mkdirSync(path.join(dir, version), { recursive: true });
      fs.writeFileSync(path.join(dir, version, file), body);
    }
  }
  const manifest = R.normalizeManifest({ version, mandatory, notes: `Notas ${version}`, publishedAt: Date.now(), assets });
  return { manifest, signature: R.signManifest(manifest, privateKey), files };
}

test('release manifests are signed and versions compare numerically', () => {
  const { manifest, signature } = makeRelease(tmp(), '1.0.1');
  assert.deepStrictEqual(R.verifyManifest(manifest, signature, pub), manifest);
  assert.strictEqual(R.verifyManifest({ ...manifest, mandatory: true }, signature, pub), null);
  assert.strictEqual(R.verifyManifest(manifest, signature, ''), null);
  assert.ok(R.compareVersions('1.0.10', '1.0.9') > 0);
  assert.strictEqual(R.normalizeManifest({ ...manifest, assets: { 'win-x64': { file: '../x.exe', size: 1, sha256: 'a'.repeat(64) } } }), null);
  assert.strictEqual(detectKind({ platform: 'win32', arch: 'x64' }), 'win-x64');
  assert.strictEqual(detectKind({ platform: 'linux', arch: 'x64', env: { APPIMAGE: '/home/a/M.AppImage' } }), 'linux-appimage-x64');
  assert.strictEqual(detectKind({ platform: 'linux', arch: 'x64', env: {}, execPath: '/opt/MatuView/matuview' }), 'linux-deb-x64');
  assert.strictEqual(detectKind({ platform: 'win32', arch: 'x64', packaged: false }), null);
});

test('a published release is pushed, downloaded and installed', async (t) => {
  const dir = tmp();
  const app = createServer({ ...loadConfig({}), host: '127.0.0.1', port: 0, dataDir: null, releasesDir: dir, updateKey: pub });
  const { port } = await app.listen();
  const base = `http://127.0.0.1:${port}`;
  t.after(() => app.close());

  const page = await fetch(`${base}/`);
  assert.strictEqual(page.status, 200);
  assert.match(await page.text(), /data-download="win-x64"/);
  assert.strictEqual((await fetch(`${base}/assets/site.css`)).status, 200);
  assert.strictEqual((await fetch(`${base}/downloads/1.0.0/..%2Fsecret`)).status, 404);

  const identity = await loadIdentity(path.join(tmp(), 'id.json'), { available: true, encrypt: async (s) => s, decrypt: async (s) => s });
  const signaling = new SignalingClient(identity, () => ({ name: 'PC', platform: 'win32', version: '1.0.0' }));
  t.after(() => signaling.disconnect());
  const ready = once(signaling, 'ready');
  signaling.connect(`ws://127.0.0.1:${port}`);
  await ready;

  const installed = [];
  const updater = new Updater({
    baseUrl: base, version: '1.0.0', publicKey: pub, dir: tmp(), kind: 'win-x64',
    installers: { 'win-x64': async (file) => { installed.push(fs.readFileSync(file)); } },
  });
  signaling.on('message', (m) => m.type === 'update.available' && updater.offer(m.release));
  assert.strictEqual((await updater.check()).status, 'idle');

  const first = makeRelease(dir, '1.0.1');
  fs.writeFileSync(path.join(dir, '1.0.1', 'release.json'), JSON.stringify({ manifest: first.manifest, signature: first.signature }));
  const pushed = once(updater, 'change');
  await app.releases.refresh();
  const [state] = await pushed;
  assert.deepStrictEqual([state.status, state.version, state.mandatory], ['available', '1.0.1', false]);

  const info = await (await fetch(`${base}/v1/releases/latest`)).json();
  assert.strictEqual(info.version, '1.0.1');
  const redirect = await fetch(`${base}/download/linux-deb-x64`, { redirect: 'manual' });
  assert.strictEqual(redirect.headers.get('location'), '/downloads/1.0.1/matuview_1.0.1_amd64.deb');
  const partial = await fetch(`${base}${info.assets['win-x64'].url}`, { headers: { range: 'bytes=0-9' } });
  assert.strictEqual(partial.status, 206);
  assert.strictEqual((await partial.arrayBuffer()).byteLength, 10);

  const second = makeRelease(dir, '1.0.2', { mandatory: true });
  fs.writeFileSync(path.join(dir, '1.0.2', 'release.json'), JSON.stringify({ manifest: second.manifest, signature: second.signature }));
  const next = once(updater, 'change');
  await app.releases.refresh();
  assert.strictEqual((await next)[0].mandatory, true);

  const file = path.join(dir, '1.0.2', 'MatuView-Setup-1.0.2-x64.exe');
  const original = fs.readFileSync(file);
  fs.writeFileSync(file, Buffer.alloc(original.length));
  assert.strictEqual((await updater.install()).status, 'error');
  assert.strictEqual(installed.length, 0);
  fs.writeFileSync(file, original);
  const restart = once(updater, 'restart');
  await updater.install();
  await restart;
  assert.ok(installed[0].equals(original));

  const current = new Updater({ baseUrl: base, version: '1.0.2', publicKey: pub, dir: tmp(), kind: 'win-x64' });
  assert.strictEqual((await current.check()).status, 'idle');
});

test('releases come from the database and missing installers are mirrored', async (t) => {
  const db = fakeMatuDB();
  await new Promise((r) => db.server.listen(0, '127.0.0.1', r));
  t.after(() => { db.server.closeAllConnections(); db.server.close(); });
  const { MatuDB } = require('../server/accounts/matudb');
  const client = new MatuDB({ url: `http://127.0.0.1:${db.server.address().port}`, projectId: 'proj', apiKey: KEY });
  const dir = tmp();
  const release = makeRelease(dir, '1.1.0', { write: false });
  db.tables.app_releases.push({ version: '1.1.0', channel: 'stable', published: true, mandatory: true, manifest: release.manifest, signature: release.signature });
  db.tables.app_releases.push({ version: '9.0.0', channel: 'stable', published: true, manifest: { ...release.manifest, version: '9.0.0' }, signature: release.signature });
  const service = new ReleaseService({
    dir, db: client, publicKey: pub, mirror: 'https://mirror.example',
    fetchImpl: async (url) => new Response(release.files[url.split('/').pop()]),
  });
  t.after(() => service.stop());
  const changed = once(service, 'change');
  await service.start();
  const [payload] = await changed;
  assert.deepStrictEqual([payload.manifest.version, payload.mandatory, payload.minimum], ['1.1.0', true, '1.1.0']);
  db.tables.app_releases[0].published = false;
  await service.refresh();
  assert.strictEqual(service.payload(), null);
});

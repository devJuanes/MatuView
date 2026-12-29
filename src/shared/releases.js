'use strict';

// Release manifests are signed offline by the publisher. The server only distributes them.
const crypto = require('node:crypto');

const KINDS = Object.freeze({
  'win-x64': { platform: 'win32', ext: '.exe' },
  'linux-appimage-x64': { platform: 'linux', ext: '.AppImage' },
  'linux-deb-x64': { platform: 'linux', ext: '.deb' },
});
const VERSION_RE = /^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})$/;
const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;
const MAX_ASSET = 1024 * 1024 * 1024;

function isVersion(value) {
  return typeof value === 'string' && VERSION_RE.test(value);
}

function compareVersions(a, b) {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

function normalizeManifest(raw) {
  if (!raw || typeof raw !== 'object' || !isVersion(raw.version)) return null;
  const notes = typeof raw.notes === 'string' ? raw.notes : '';
  if (notes.length > 4000) return null;
  const publishedAt = Number(raw.publishedAt);
  if (!Number.isSafeInteger(publishedAt) || publishedAt <= 0) return null;
  if (!raw.assets || typeof raw.assets !== 'object') return null;
  const assets = {};
  for (const kind of Object.keys(KINDS)) {
    const asset = raw.assets[kind];
    if (!asset) continue;
    const { file, size, sha256 } = asset;
    if (typeof file !== 'string' || !FILE_RE.test(file) || !file.endsWith(KINDS[kind].ext)) return null;
    if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_ASSET) return null;
    if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) return null;
    assets[kind] = { file, size, sha256 };
  }
  if (!Object.keys(assets).length) return null;
  return { version: raw.version, mandatory: raw.mandatory === true, notes, publishedAt, assets };
}

function manifestBytes(manifest) {
  return Buffer.from(`matuview-release-v1\n${JSON.stringify(normalizeManifest(manifest))}`);
}

function signManifest(manifest, privateKey) {
  return crypto.sign(null, manifestBytes(manifest), privateKey).toString('base64');
}

function verifyManifest(raw, signature, publicKey) {
  const manifest = normalizeManifest(raw);
  if (!manifest || typeof signature !== 'string' || !publicKey) return null;
  try {
    const key = crypto.createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== 'ed25519') return null;
    return crypto.verify(null, manifestBytes(manifest), key, Buffer.from(signature, 'base64')) ? manifest : null;
  } catch {
    return null;
  }
}

function assetKind(file) {
  if (/-Setup-.*-x64\.exe$/.test(file)) return 'win-x64';
  if (/-x86_64\.AppImage$/.test(file)) return 'linux-appimage-x64';
  if (/_amd64\.deb$/.test(file)) return 'linux-deb-x64';
  return null;
}

module.exports = { KINDS, FILE_RE, isVersion, compareVersions, normalizeManifest, signManifest, verifyManifest, assetKind };

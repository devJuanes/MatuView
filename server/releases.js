'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { Readable, Transform } = require('node:stream');
const { EventEmitter } = require('node:events');
const { KINDS, FILE_RE, compareVersions, normalizeManifest, verifyManifest } = require('../src/shared/releases');

const POLL_MS = 15000;

function parseJson(value) {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return null; }
}

/** Tracks the latest published desktop release and serves its installers. */
class ReleaseService extends EventEmitter {
  constructor({ dir, db = null, realtime = null, publicKey = '', mirror = '', log = () => {}, pollMs = POLL_MS, fetchImpl = fetch }) {
    super();
    Object.assign(this, { dir, db, realtime, publicKey, mirror, log, pollMs, fetch: fetchImpl });
    this.fetching = null;
    this.retryAt = 0;
    this.releases = [];
    this.current = null;
    this.fingerprint = '';
    this.timer = null;
    this.watcher = null;
    this.loading = null;
    this.stopped = false;
  }

  async start() {
    if (!this.dir) return;
    await this.refresh();
    if (this.stopped) return;
    this.timer = setInterval(() => this.refresh(), this.pollMs);
    this.timer.unref?.();
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      this.watcher = fs.watch(this.dir, { recursive: true }, () => this.soon());
      this.watcher.on('error', () => { this.watcher = null; });
      this.watcher.unref?.();
    } catch { /* polling still covers changes */ }
    if (this.realtime) {
      try {
        // Realtime payloads are only a hint; the table is always read again.
        this.channel = this.realtime.channel('app_releases').on('*', () => this.soon()).subscribe();
      } catch (err) {
        this.log(`releases realtime: ${err.message}`);
      }
    }
  }

  soon() {
    clearTimeout(this.debounce);
    this.debounce = setTimeout(() => this.refresh(), 500);
    this.debounce.unref?.();
  }

  stop() {
    this.stopped = true;
    clearInterval(this.timer);
    clearTimeout(this.debounce);
    this.watcher?.close();
    try {
      this.realtime?.removeAllChannels();
      this.realtime?._socket?.disconnect();
    } catch { /* ignore */ }
  }

  refresh() {
    if (!this.dir) return Promise.resolve();
    if (this.loading) {
      this.again = true;
      return this.loading;
    }
    this.loading = (async () => {
      do {
        this.again = false;
        await this.load().catch((err) => this.log(`releases: ${err.message}`));
      } while (this.again && !this.stopped);
    })().finally(() => { this.loading = null; });
    return this.loading;
  }

  accept(raw, signature, forced = false) {
    const manifest = this.publicKey ? verifyManifest(raw, signature, this.publicKey) : normalizeManifest(raw);
    if (!manifest) return null;
    const folder = path.join(this.dir, manifest.version);
    const complete = Object.values(manifest.assets).every((asset) => {
      try { return fs.statSync(path.join(folder, asset.file)).size === asset.size; } catch { return false; }
    });
    if (!complete) return null;
    return { manifest, signature: String(signature || ''), mandatory: manifest.mandatory || forced };
  }

  fromDisk() {
    const found = [];
    let entries = [];
    try { entries = fs.readdirSync(this.dir, { withFileTypes: true }); } catch { return found; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      try {
        const data = JSON.parse(fs.readFileSync(path.join(this.dir, entry.name, 'release.json'), 'utf8'));
        const release = this.accept(data.manifest, data.signature);
        if (release && release.manifest.version === entry.name) found.push(release);
      } catch { /* incomplete folder */ }
    }
    return found;
  }

  async load() {
    const byVersion = new Map(this.fromDisk().map((r) => [r.manifest.version, r]));
    if (this.db) {
      const rows = await this.db.recent('app_releases', { channel: 'stable' }, 'created_at', 50);
      const pending = rows.filter((row) => row.published !== false)
        .map((row) => (this.publicKey ? verifyManifest(parseJson(row.manifest), row.signature, this.publicKey) : null))
        .filter(Boolean).sort((a, b) => compareVersions(b.version, a.version))[0];
      if (pending && this.mirror && !this.accept(pending, rows.find((r) => r.version === pending.version)?.signature)) this.pull(pending);
      for (const row of rows) {
        if (row.published === false) { byVersion.delete(row.version); continue; }
        const release = this.accept(parseJson(row.manifest), row.signature, row.mandatory === true);
        if (release && release.manifest.version === row.version) byVersion.set(row.version, release);
        const known = byVersion.get(row.version);
        if (known && typeof row.mandatory === 'boolean') known.mandatory = row.mandatory;
      }
    }
    const releases = [...byVersion.values()].sort((a, b) => compareVersions(b.manifest.version, a.manifest.version));
    const current = releases[0] || null;
    const fingerprint = current ? `${current.manifest.version}:${current.signature}:${current.mandatory}:${releases.filter((r) => r.mandatory).map((r) => r.manifest.version).join(',')}` : '';
    this.releases = releases;
    this.current = current;
    if (fingerprint !== this.fingerprint) {
      this.fingerprint = fingerprint;
      this.log(current ? `release ${current.manifest.version}${current.mandatory ? ' (mandatory)' : ''}` : 'no release available');
      this.emit('change', this.payload());
    }
  }

  /** Copies installers of a signed release from the publishing mirror. */
  pull(manifest) {
    if (this.fetching || this.stopped || Date.now() < this.retryAt) return;
    this.fetching = (async () => {
      const folder = path.join(this.dir, manifest.version);
      await fs.promises.mkdir(folder, { recursive: true });
      for (const asset of Object.values(manifest.assets)) {
        const file = path.join(folder, asset.file);
        try { if ((await fs.promises.stat(file)).size === asset.size) continue; } catch { /* missing */ }
        const url = `${this.mirror.replace(/\/+$/, '')}/v${manifest.version}/${encodeURIComponent(asset.file)}`;
        this.log(`downloading ${asset.file}`);
        const res = await this.fetch(url, { signal: AbortSignal.timeout(30 * 60 * 1000) });
        if (!res.ok || !res.body) throw new Error(`${asset.file}: HTTP ${res.status}`);
        const hash = crypto.createHash('sha256');
        let size = 0;
        const meter = new Transform({
          transform(chunk, _enc, done) {
            size += chunk.length;
            if (size > asset.size) return done(new Error(`${asset.file}: unexpected size`));
            hash.update(chunk);
            return done(null, chunk);
          },
        });
        const temp = `${file}.part`;
        try {
          await pipeline(Readable.fromWeb(res.body), meter, fs.createWriteStream(temp));
          if (size !== asset.size || hash.digest('hex') !== asset.sha256) throw new Error(`${asset.file}: integrity check failed`);
          await fs.promises.rename(temp, file);
        } catch (err) {
          await fs.promises.rm(temp, { force: true });
          throw err;
        }
      }
      this.prune(manifest.version);
    })().catch((err) => {
      this.retryAt = Date.now() + 60000;
      this.log(`release download failed: ${err.message}`);
    }).finally(() => {
      this.fetching = null;
      if (!this.stopped) this.soon();
    });
  }

  /** Keeps only the three newest release folders. */
  prune(keep) {
    const { isVersion } = require('../src/shared/releases');
    const versions = fs.readdirSync(this.dir).filter(isVersion).sort((a, b) => compareVersions(b, a));
    for (const version of versions.slice(3)) {
      if (version !== keep) fs.rmSync(path.join(this.dir, version), { recursive: true, force: true });
    }
  }

  payload() {
    if (!this.current) return null;
    const { manifest, signature, mandatory } = this.current;
    const minimum = this.releases.find((r) => r.mandatory)?.manifest.version || null;
    return { manifest, signature, mandatory, minimum };
  }

  publicInfo() {
    if (!this.current) return { version: null, assets: {} };
    const { manifest } = this.current;
    const assets = {};
    for (const [kind, asset] of Object.entries(manifest.assets)) {
      assets[kind] = { file: asset.file, size: asset.size, url: `/downloads/${manifest.version}/${asset.file}` };
    }
    return { version: manifest.version, publishedAt: manifest.publishedAt, notes: manifest.notes, assets };
  }

  findAsset(version, file) {
    if (!FILE_RE.test(file)) return null;
    const release = this.releases.find((r) => r.manifest.version === version);
    const asset = release && Object.values(release.manifest.assets).find((a) => a.file === file);
    return asset ? { asset, full: path.join(this.dir, version, file) } : null;
  }

  latestAsset(kind) {
    const asset = Object.hasOwn(KINDS, kind) ? this.current?.manifest.assets[kind] : null;
    return asset ? this.findAsset(this.current.manifest.version, asset.file) : null;
  }
}

function serveAsset(req, res, { asset, full }) {
  const size = asset.size;
  const headers = {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': `attachment; filename="${asset.file}"`,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'public, max-age=3600',
    ETag: `"${asset.sha256}"`,
    'X-Content-Type-Options': 'nosniff',
  };
  let start = 0;
  let end = size - 1;
  let status = 200;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1]);
      if (range[2]) end = Math.min(Number(range[2]), size - 1);
    } else {
      start = Math.max(0, size - Number(range[2]));
    }
    if (start > end || start >= size) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      return res.end();
    }
    status = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  res.writeHead(status, { ...headers, 'Content-Length': end - start + 1 });
  if (req.method === 'HEAD') return res.end();
  const stream = fs.createReadStream(full, { start, end });
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

module.exports = { ReleaseService, serveAsset };

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { isVersion, compareVersions, verifyManifest } = require('../../shared/releases');
const v = require('../../shared/validation');

const CHECK_MS = 5 * 60 * 1000;

function detectKind({ platform = process.platform, arch = process.arch, env = process.env, execPath = process.execPath, packaged = true } = {}) {
  if (!packaged || arch !== 'x64') return null;
  if (platform === 'win32') return 'win-x64';
  if (platform === 'linux') {
    if (env.APPIMAGE && path.isAbsolute(env.APPIMAGE)) return 'linux-appimage-x64';
    if (execPath.startsWith('/opt/MatuView/')) return 'linux-deb-x64';
  }
  return null;
}

function hashFile(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (c) => hash.update(c)).on('error', reject).on('end', () => resolve(hash.digest('hex')));
  });
}

/** Downloads and installs signed releases published by the MatuView server. */
class Updater extends EventEmitter {
  constructor({ baseUrl, version, publicKey, dir, kind, installers = null, fetchImpl = fetch, checkMs = CHECK_MS }) {
    super();
    Object.assign(this, { baseUrl: String(baseUrl || '').replace(/\/+$/, ''), version, publicKey, dir, kind, fetch: fetchImpl, checkMs });
    this.installers = installers || defaultInstallers();
    this.release = null;
    this.state = { status: 'idle', current: version };
    this.timer = null;
  }

  get enabled() {
    return Boolean(this.baseUrl && this.publicKey && this.kind && isVersion(this.version));
  }

  snapshot() {
    return { ...this.state, enabled: this.enabled };
  }

  set(patch) {
    this.state = { ...this.state, ...patch };
    this.emit('change', this.snapshot());
  }

  start() {
    if (!this.enabled) return;
    fs.promises.rm(this.dir, { recursive: true, force: true }).catch(() => {}).finally(() => this.check());
    this.timer = setInterval(() => this.check(), this.checkMs);
    this.timer.unref?.();
  }

  stop() {
    clearInterval(this.timer);
    this.abort?.abort();
  }

  async check() {
    if (!this.enabled) return this.snapshot();
    try {
      const res = await this.fetch(`${this.baseUrl}/v1/updates/latest`, {
        headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) return this.snapshot();
      const text = await res.text();
      if (text.length > 64 * 1024) return this.snapshot();
      const data = JSON.parse(text);
      if (data.release) this.offer(data.release);
      else this.withdraw();
    } catch { /* offline: try again later */ }
    return this.snapshot();
  }

  withdraw() {
    if (this.state.status !== 'available' && this.state.status !== 'error') return;
    this.release = null;
    this.state = { status: 'idle', current: this.version };
    this.emit('change', this.snapshot());
  }

  offer(raw) {
    if (!this.enabled || !raw || typeof raw !== 'object') return false;
    const manifest = verifyManifest(raw.manifest, raw.signature, this.publicKey);
    if (!manifest) return false;
    const asset = manifest.assets[this.kind];
    if (!asset || compareVersions(manifest.version, this.version) <= 0) return false;
    if (['downloading', 'installing'].includes(this.state.status)) return false;
    if (this.release && compareVersions(manifest.version, this.release.manifest.version) < 0) return false;
    const minimum = isVersion(raw.minimum) ? raw.minimum : null;
    const mandatory = manifest.mandatory || raw.mandatory === true || Boolean(minimum && compareVersions(minimum, this.version) > 0);
    const same = this.release?.signature === raw.signature && this.state.mandatory === mandatory;
    if (same) return false;
    this.release = { manifest, asset, signature: raw.signature };
    this.state = {
      status: 'available', current: this.version, version: manifest.version, notes: manifest.notes,
      publishedAt: manifest.publishedAt, size: asset.size, mandatory, received: 0,
    };
    this.emit('change', this.snapshot());
    return true;
  }

  async download() {
    const { manifest, asset } = this.release;
    await fs.promises.mkdir(this.dir, { recursive: true, mode: 0o700 });
    const file = path.join(this.dir, asset.file);
    const temp = `${file}.part`;
    this.abort = new AbortController();
    let stall;
    const touch = () => { clearTimeout(stall); stall = setTimeout(() => this.abort.abort(), 60000); };
    touch();
    try {
      const res = await this.fetch(`${this.baseUrl}/downloads/${manifest.version}/${encodeURIComponent(asset.file)}`, { redirect: 'error', signal: this.abort.signal });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const out = await fs.promises.open(temp, 'w', 0o600);
      const hash = crypto.createHash('sha256');
      let received = 0;
      let shown = 0;
      try {
        for await (const chunk of res.body) {
          touch();
          received += chunk.length;
          if (received > asset.size) throw new Error('size');
          hash.update(chunk);
          await out.write(chunk);
          if (Date.now() - shown > 150) {
            shown = Date.now();
            this.set({ received });
          }
        }
      } finally {
        await out.close();
      }
      if (received !== asset.size || hash.digest('hex') !== asset.sha256) throw new Error('integrity');
      await fs.promises.rename(temp, file);
      this.set({ received });
      return file;
    } catch (err) {
      await fs.promises.rm(temp, { force: true }).catch(() => {});
      throw err;
    } finally {
      clearTimeout(stall);
      this.abort = null;
    }
  }

  async install() {
    if (!this.release) v.error('update.none');
    if (['downloading', 'installing'].includes(this.state.status)) return this.snapshot();
    this.set({ status: 'downloading', received: 0, error: null });
    let file;
    try {
      file = await this.download();
    } catch (err) {
      console.warn('update download:', err.message);
      this.set({ status: 'error', error: '@update.err.download' });
      return this.snapshot();
    }
    this.set({ status: 'installing' });
    try {
      if (await hashFile(file) !== this.release.asset.sha256) throw new Error('integrity');
      await this.installers[this.kind](file);
      this.emit('restart');
    } catch (err) {
      console.warn('update install:', err.message);
      this.set({ status: 'error', error: err.cancelled ? '@update.err.cancelled' : '@update.err.install' });
    }
    return this.snapshot();
  }
}

function defaultInstallers() {
  return {
    'win-x64': (file) => new Promise((resolve, reject) => {
      const child = spawn(file, ['/S', '--updated', '--keep-shortcuts', '--force-run'], { detached: true, stdio: 'ignore', windowsHide: false });
      child.once('error', reject);
      child.once('spawn', () => { child.unref(); resolve(); });
    }),
    'linux-appimage-x64': async (file) => {
      const target = process.env.APPIMAGE;
      const next = path.join(path.dirname(target), `.${path.basename(target)}.new`);
      try {
        await fs.promises.copyFile(file, next);
        await fs.promises.chmod(next, 0o755);
        await fs.promises.rename(next, target);
      } catch (err) {
        await fs.promises.rm(next, { force: true }).catch(() => {});
        throw err;
      }
      relaunch(target);
    },
    'linux-deb-x64': (file) => new Promise((resolve, reject) => {
      execFile('pkexec', ['/usr/bin/dpkg', '-i', file], { timeout: 10 * 60 * 1000 }, (err) => {
        if (err) {
          err.cancelled = err.code === 126 || err.code === 127;
          return reject(err);
        }
        relaunch('/opt/MatuView/matuview');
        return resolve();
      });
    }),
  };
}

function relaunch(executable) {
  const env = { ...process.env };
  for (const key of ['APPIMAGE', 'APPDIR', 'ARGV0', 'OWD', 'LD_LIBRARY_PATH']) delete env[key];
  // Wait until this process exits so the single-instance lock is free.
  const child = spawn('/bin/sh', ['-c', 'while kill -0 "$1" 2>/dev/null; do sleep 0.2; done; exec "$2" --updated', 'sh', String(process.pid), executable], {
    detached: true, stdio: 'ignore', env,
  });
  child.unref();
}

module.exports = { Updater, detectKind };

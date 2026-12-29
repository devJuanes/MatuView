'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const v = require('../../shared/validation');

const CHUNK = 16 * 1024;
const MAX_SIZE = 4 * 1024 ** 3;

function safeFileName(name) {
  const base = String(name).split(/[\\/]/).pop();
  let clean = base.replace(/[\u0000-\u001f\u007f<>:"|?*‪-‮⁦-⁩]/g, '_').replace(/^\.+/, '').replace(/[. ]+$/, '').trim();
  if (/^(con|prn|aux|nul|conin\$|conout\$|com[\d¹²³]|lpt[\d¹²³])\s*(\.|$)/i.test(clean)) clean = `_${clean}`;
  if (clean.length > 160) {
    const ext = path.extname(clean).slice(0, 16);
    clean = clean.slice(0, 160 - ext.length) + ext;
  }
  // Linux file systems limit names to 255 bytes.
  while (Buffer.byteLength(clean) > 200 && clean.length > 16) {
    const ext = path.extname(clean).slice(0, 16);
    clean = Array.from(clean.slice(0, clean.length - ext.length)).slice(0, -1).join('') + ext;
  }
  return clean || 'archivo';
}

function exists(file) {
  try { fs.lstatSync(file); return true; } catch { return false; }
}

function insideFolder(dir, name) {
  const file = path.resolve(dir, name);
  if (path.dirname(file) !== path.resolve(dir)) v.error('files.err.write');
  return file;
}

function uniquePath(dir, name) {
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  let candidate = insideFolder(dir, name);
  for (let i = 1; exists(candidate); i++) candidate = insideFolder(dir, `${stem} (${i})${ext}`);
  return candidate;
}

class TransferManager extends EventEmitter {
  constructor({ settings, records }) {
    super();
    this.settings = settings;
    this.records = records;
    this.active = new Map();
  }

  notify(t, force = false) {
    const now = Date.now();
    if (!force && now - (t.lastNotify || 0) < 100) return;
    t.lastNotify = now;
    this.emit('change', this.publicList());
  }

  publicList() {
    return [...this.active.values()].map(({ handle, hash, lastNotify, tempPath, ...rest }) => rest);
  }

  require(id, direction) {
    const t = this.active.get(v.uuid(id));
    if (!t || (direction && t.direction !== direction)) v.fail('Transferencia no encontrada');
    return t;
  }

  ensureSlot(direction) {
    for (const t of this.active.values()) {
      if (t.direction === direction) v.error('errors.transferBusy');
    }
  }

  offer(filePath, peer) {
    this.ensureSlot('send');
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) v.error('errors.pickFile');
    if (stat.size > MAX_SIZE) v.error('errors.fileSize');
    const t = {
      id: crypto.randomUUID(), direction: 'send', name: path.basename(filePath), size: stat.size,
      bytes: 0, status: 'waiting', path: filePath, peerId: peer.id, peerName: peer.name,
      startedAt: new Date().toISOString(), hash: crypto.createHash('sha256'), handle: null,
    };
    this.active.set(t.id, t);
    this.notify(t, true);
    return { id: t.id, name: t.name, size: t.size };
  }

  incoming(offer, peer) {
    v.object(offer, 'oferta');
    const id = v.uuid(offer.id);
    if (this.active.has(id)) v.fail('Transferencia duplicada');
    const prefs = this.settings.get();
    if (!prefs.allowFiles) v.error('errors.filesDisabled');
    this.ensureSlot('receive');
    const size = v.number(offer.size, 'tamaño', { min: 0, max: MAX_SIZE, integer: true });
    if (size > (prefs.fileLimitMb || 4096) * 1024 ** 2) v.error('errors.fileLimit');
    const t = {
      id, direction: 'receive', name: safeFileName(v.string(offer.name, 'nombre', { min: 1, max: 512 })),
      size,
      bytes: 0, status: 'pending', path: '', peerId: peer.id, peerName: peer.name,
      startedAt: new Date().toISOString(), hash: crypto.createHash('sha256'), handle: null,
    };
    this.active.set(id, t);
    this.notify(t, true);
    return id;
  }

  async begin(id) {
    const t = this.require(id);
    if (t.status !== (t.direction === 'send' ? 'waiting' : 'pending')) v.fail('Estado de transferencia inválido');
    t.status = 'active';
    try {
      if (t.direction === 'send') {
        t.handle = await fs.promises.open(t.path, 'r');
      } else {
        const prefs = this.settings.get();
        if (!prefs.allowFiles) {
          this.finish(t, 'rejected', '@errors.filesDisabled');
          v.error('errors.filesDisabled');
        }
        if (!path.isAbsolute(prefs.downloadsDir)) v.error('errors.folder');
        await fs.promises.mkdir(prefs.downloadsDir, { recursive: true });
        const dir = await fs.promises.realpath(prefs.downloadsDir);
        t.path = uniquePath(dir, t.name);
        const temp = insideFolder(dir, `.matuview-${t.id}.part`);
        t.handle = await fs.promises.open(temp, 'wx', 0o600);
        t.tempPath = temp;
      }
    } catch (err) {
      const reason = t.direction === 'send' ? 'errors.fileMissing' : 'files.err.write';
      if (this.active.has(t.id)) this.finish(t, 'failed', `@${reason}`);
      throw err.key ? err : v.keyed(reason);
    }
    if (!this.active.has(t.id)) {
      await t.handle.close();
      if (t.tempPath) fs.rmSync(t.tempPath, { force: true });
      v.fail('La transferencia fue cancelada');
    }
    this.notify(t, true);
    return true;
  }

  async read(id, count = 8) {
    const t = this.require(id, 'send');
    if (t.status !== 'active' || !t.handle) v.fail('Transferencia inactiva');
    const chunks = [];
    for (let i = 0; i < Math.min(count, 16) && t.bytes < t.size; i++) {
      const buf = Buffer.alloc(Math.min(CHUNK, t.size - t.bytes));
      const { bytesRead } = await t.handle.read(buf, 0, buf.length, t.bytes);
      if (!bytesRead) {
        this.finish(t, 'failed', '@files.err.changed');
        v.error('files.err.changed');
      }
      const chunk = buf.subarray(0, bytesRead);
      t.hash.update(chunk);
      t.bytes += bytesRead;
      chunks.push(new Uint8Array(chunk.buffer, chunk.byteOffset, bytesRead));
    }
    const digest = t.bytes >= t.size ? t.hash.digest('hex') : null;
    if (digest) {
      t.status = 'verifying';
      await t.handle.close();
      t.handle = null;
    }
    this.notify(t, Boolean(digest));
    return { chunks, digest };
  }

  async write(id, chunks) {
    const t = this.require(id, 'receive');
    if (t.status !== 'active' || !t.handle) v.fail('Transferencia inactiva');
    if (!Array.isArray(chunks) || chunks.length > 32) v.fail('Lote de datos inválido');
    for (const data of chunks) {
      if (!(data instanceof Uint8Array) || data.length > CHUNK) v.fail('Bloque de datos inválido');
      if (t.bytes + data.length > t.size) {
        this.finish(t, 'failed', '@files.err.overflow');
        v.fail('Datos de archivo inválidos');
      }
      for (let done = 0; done < data.length;) {
        const { bytesWritten } = await t.handle.write(data, done, data.length - done, t.bytes + done);
        if (!bytesWritten) v.error('files.err.write');
        done += bytesWritten;
      }
      if (!this.active.has(t.id)) v.fail('La transferencia fue cancelada');
      t.hash.update(data);
      t.bytes += data.length;
    }
    this.notify(t);
    return t.bytes;
  }

  async complete(id, digest) {
    const t = this.require(id, 'receive');
    v.string(digest, 'digest', { pattern: /^[0-9a-f]{64}$/ });
    if (t.status !== 'active' || !t.handle) v.fail('Transferencia inactiva');
    const handle = t.handle;
    t.handle = null;
    await handle.close();
    if (!this.active.has(t.id)) return false;
    if (t.bytes !== t.size || t.hash.digest('hex') !== digest) {
      this.finish(t, 'failed', '@files.err.integrity');
      return false;
    }
    try {
      t.path = uniquePath(path.dirname(t.tempPath), t.name);
      fs.renameSync(t.tempPath, t.path);
    } catch (err) {
      this.finish(t, 'failed', '@files.err.write');
      throw err;
    }
    t.tempPath = null;
    this.finish(t, 'done');
    return true;
  }

  end(id, status, error = '') {
    const t = this.active.get(v.uuid(id));
    if (!t) return;
    v.oneOf(status, 'status', ['done', 'failed', 'cancelled', 'rejected']);
    if (status === 'done' && (t.direction !== 'send' || t.status !== 'verifying')) status = 'failed';
    this.finish(t, status, v.string(error || '', 'error', { max: 200 }));
  }

  finish(t, status, error = '') {
    this.active.delete(t.id);
    const cleanup = () => {
      if (!t.tempPath) return;
      try { fs.rmSync(t.tempPath, { force: true, maxRetries: 3 }); } catch (err) { console.warn('transfer cleanup:', err.code); }
    };
    if (t.handle) t.handle.close().catch(() => {}).finally(cleanup);
    else cleanup();
    const { handle, hash, lastNotify, tempPath, ...record } = t;
    if (record.direction === 'receive' && status !== 'done') record.path = '';
    this.records.add({ ...record, status, error, endedAt: new Date().toISOString() });
    this.notify(t, true);
    this.emit('recorded');
  }

  abortAll(reason = '@files.err.sessionEnded') {
    for (const t of [...this.active.values()]) this.finish(t, 'cancelled', reason);
  }
}

module.exports = { TransferManager, safeFileName, uniquePath, CHUNK };

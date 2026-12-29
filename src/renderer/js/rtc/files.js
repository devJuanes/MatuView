import { t } from '../../modules/i18n.js';
import { api } from '../store.js';
import { toast } from '../ui/components.js';

// File transfer over the WebRTC data channel. Disk access stays in the main process.
export class FileChannel {
  constructor(peer) {
    this.peer = peer;
    this.queue = Promise.resolve();
    this.receiving = null;
    this.sending = null;
    this.batch = [];
    this.flushScheduled = false;
    this.closed = false;
  }

  signal(t, id, extra = {}) {
    return this.peer.sendOn('files', { t, id, ...extra });
  }

  end(id, status, error = '') {
    return api.files.end({ id, status, error }).catch(() => {});
  }

  async sendFile() {
    if (!this.peer.isOpen('files')) return toast(t('files.notReady'), 'warning');
    try {
      const offer = await api.files.send();
      if (offer) await this.announce(offer);
    } catch (err) { toast(err.message, 'error'); }
  }

  async announce(offer) {
    if (this.closed || !offer || typeof offer.id !== 'string') return;
    if (!this.signal('offer', offer.id, { name: offer.name, size: offer.size })) {
      await this.end(offer.id, 'failed', '@files.err.noSession');
      return;
    }
    this.sending = offer.id;
  }

  receive(data) {
    if (typeof data !== 'string') {
      if (!this.receiving) return;
      this.batch.push(new Uint8Array(data));
      if (this.batch.length >= 16) this.flush();
      else if (!this.flushScheduled) {
        this.flushScheduled = true;
        setTimeout(() => { this.flushScheduled = false; this.flush(); }, 30);
      }
      return;
    }
    if (data.length > 4096) return;
    this.flush();
    this.enqueue(() => this.onMessage(JSON.parse(data)));
  }

  enqueue(fn) {
    this.queue = this.queue.then(fn).catch((err) => console.error(err));
    return this.queue;
  }

  flush() {
    if (!this.batch.length || !this.receiving) return;
    const id = this.receiving;
    const chunks = this.batch;
    this.batch = [];
    this.enqueue(async () => {
      if (this.receiving !== id) return;
      try { await api.files.write({ id, chunks }); } catch (err) { await this.fail(id, err.message); }
    });
  }

  async fail(id, error) {
    if (this.receiving === id) { this.receiving = null; this.batch = []; }
    if (this.sending === id) this.sending = null;
    this.signal('cancel', id, { status: 'failed' });
    await this.end(id, 'failed', String(error).slice(0, 200));
  }

  async onMessage(msg) {
    if (this.closed || !msg || typeof msg.id !== 'string') return;
    const { id, t: type } = msg;
    switch (type) {
      case 'offer':
        try {
          const auto = await api.files.incoming({ id, name: msg.name, size: msg.size });
          if (auto === true) this.respond(id, true);
          else this.onRequest?.({ id, name: String(msg.name || '').slice(0, 200), size: msg.size });
        } catch { this.signal('reject', id); }
        break;
      case 'accept':
        if (id === this.sending && this.pumping !== id) {
          this.pumping = id;
          this.pump(id);
        }
        break;
      case 'reject':
        if (id === this.sending) { this.sending = null; await this.end(id, 'rejected', '@files.err.rejected'); }
        break;
      case 'finish':
        if (id === this.receiving) {
          this.receiving = null;
          try {
            const ok = await api.files.complete({ id, digest: msg.digest });
            this.signal('done', id, { ok });
            if (ok) toast(t('files.received'), 'success');
          } catch (err) { await this.fail(id, err.message); }
        }
        break;
      case 'done':
        if (id === this.sending) {
          this.sending = null;
          await this.end(id, msg.ok ? 'done' : 'failed', msg.ok ? '' : '@files.err.peerVerify');
          if (msg.ok) toast(t('files.sent'), 'success');
        }
        break;
      case 'cancel':
        this.onSettled?.(id);
        if (id === this.sending) this.sending = null;
        if (id === this.receiving) { this.receiving = null; this.batch = []; }
        await this.end(id, msg.status === 'failed' ? 'failed' : 'cancelled', '@files.err.peerCancelled');
        break;
    }
  }

  async pump(id) {
    try {
      await api.files.begin(id);
      while (this.sending === id && !this.closed) {
        const { chunks, digest } = await api.files.read(id);
        for (const chunk of chunks) {
          if (this.sending !== id) return;
          if (!this.peer.sendOn('files', chunk)) return this.fail(id, '@files.err.noSession');
        }
        if (digest) return void this.signal('finish', id, { digest });
        await this.peer.drain('files');
      }
    } catch (err) {
      if (this.sending === id && !this.closed) await this.fail(id, err.message);
    }
  }

  respond(id, accept) {
    this.onSettled?.(id);
    return this.enqueue(async () => {
      if (!accept) {
        this.signal('reject', id);
        return this.end(id, 'rejected');
      }
      try {
        await api.files.begin(id);
        this.receiving = id;
        if (!this.signal('accept', id)) await this.fail(id, '@files.err.noSession');
      } catch (err) { await this.fail(id, err.message); }
    });
  }

  cancel(id) {
    this.onSettled?.(id);
    if (id === this.sending) this.sending = null;
    if (id === this.receiving) { this.receiving = null; this.batch = []; }
    this.signal('cancel', id);
    return this.end(id, 'cancelled', '@files.err.cancelled');
  }

  close() {
    this.closed = true;
    this.onSettled?.();
    this.sending = null;
    this.receiving = null;
    this.batch = [];
  }
}

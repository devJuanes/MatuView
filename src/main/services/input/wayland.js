'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');
const readline = require('node:readline');
const { keyed } = require('../../../shared/validation');

class WaylandInput {
  constructor() {
    this.name = 'Portal de escritorio remoto (XDG)';
  }

  start(onClosed) {
    const script = path.join(__dirname, 'wayland-portal.py').replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
    this.child = spawn('python3', ['-u', script], { stdio: ['pipe', 'pipe', 'ignore'] });
    this.child.stdin.on('error', () => {});
    let ready = false;
    const result = new Promise((resolve, reject) => {
      this.abort = reject;
      const timer = setTimeout(() => reject(keyed('input.err.timeout')), 90000);
      this.child.on('error', () => {
        clearTimeout(timer);
        reject(keyed('input.err.python'));
      });
      this.child.on('exit', () => {
        clearTimeout(timer);
        if (ready) {
          if (!this.closing) onClosed();
        } else {
          reject(keyed('input.err.portal'));
        }
      });
      readline.createInterface({ input: this.child.stdout }).on('line', (line) => {
        let msg;
        try { msg = JSON.parse(line); } catch { return; }
        if (msg.type === 'ready') {
          ready = true;
          clearTimeout(timer);
          resolve();
        } else if (msg.type === 'error') {
          clearTimeout(timer);
          reject(keyed(/^input\.err\.[a-z]+$/.test(msg.code) ? msg.code : 'input.err.portal'));
        } else if (msg.type === 'closed' && !this.closing) {
          this.closing = true;
          onClosed();
        }
      });
    });
    return result;
  }

  write(event) {
    if (this.child && !this.child.stdin.destroyed && !this.child.stdin.writableEnded) {
      this.child.stdin.write(`${JSON.stringify(event)}\n`);
    }
  }

  move(x, y) { this.write({ t: 'move', x, y }); }
  button(b, down) { this.write({ t: 'button', b, down }); }
  wheel(dx, dy) { this.write({ t: 'wheel', dx, dy }); }
  key(_code, map, down) { this.write({ t: 'key', code: map.evdev, down }); }

  close() {
    if (this.closing && this.ended) return;
    this.closing = true;
    this.ended = true;
    const child = this.child;
    if (!child) return;
    child.stdin.end();
    const kill = setTimeout(() => child.kill('SIGTERM'), 500);
    kill.unref();
    this.abort?.(keyed('input.err.cancelled'));
  }
}

module.exports = { WaylandInput };

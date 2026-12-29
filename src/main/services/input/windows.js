'use strict';

const koffi = require('koffi');
const { WIN_EXTENDED } = require('./keymap');

const MOUSE = [[0x0002, 0x0004], [0x0020, 0x0040], [0x0008, 0x0010]]; // left, middle, right

class WindowsInput {
  constructor(display) {
    this.name = 'Windows SendInput';
    this.display = display;
    const user32 = koffi.load('user32.dll');
    this.sendInput = user32.func('uint32 __stdcall SendInput(uint32 n, void *inputs, int size)');
    this.metrics = user32.func('int __stdcall GetSystemMetrics(int index)');
    this.mapKey = user32.func('uint32 __stdcall MapVirtualKeyW(uint32 code, uint32 type)');
    this.size = process.arch === 'ia32' ? 28 : 40;
    this.offset = process.arch === 'ia32' ? 4 : 8;
  }

  send(type, fill) {
    const buf = Buffer.alloc(this.size);
    buf.writeUInt32LE(type, 0);
    fill(buf, this.offset);
    this.sendInput(1, buf, this.size);
  }

  mouse(dx, dy, data, flags) {
    this.send(0, (b, o) => {
      b.writeInt32LE(dx, o);
      b.writeInt32LE(dy, o + 4);
      b.writeInt32LE(data, o + 8);
      b.writeUInt32LE(flags, o + 12);
    });
  }

  move(nx, ny) {
    const { screen } = require('electron');
    const r = this.display.bounds;
    const point = screen.dipToScreenPoint({ x: Math.round(r.x + nx * (r.width - 1)), y: Math.round(r.y + ny * (r.height - 1)) });
    const vx = this.metrics(76), vy = this.metrics(77), vw = this.metrics(78), vh = this.metrics(79);
    const ax = Math.round(((point.x - vx) * 65535) / Math.max(1, vw - 1));
    const ay = Math.round(((point.y - vy) * 65535) / Math.max(1, vh - 1));
    this.mouse(ax, ay, 0, 0x0001 | 0x8000 | 0x4000);
  }

  button(b, down) {
    this.mouse(0, 0, 0, MOUSE[b][down ? 0 : 1]);
  }

  wheel(dx, dy) {
    if (dy) this.mouse(0, 0, Math.round(-dy * 120), 0x0800);
    if (dx) this.mouse(0, 0, Math.round(dx * 120), 0x1000);
  }

  key(code, map, down) {
    const flags = (down ? 0 : 0x0002) | (WIN_EXTENDED.has(code) ? 0x0001 : 0);
    this.send(1, (b, o) => {
      b.writeUInt16LE(map.win, o);
      b.writeUInt16LE(this.mapKey(map.win, 0), o + 2);
      b.writeUInt32LE(flags, o + 4);
    });
  }

  close() {}
}

module.exports = { WindowsInput };

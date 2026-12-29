'use strict';

const koffi = require('koffi');

const DOWN = [1, 25, 3];
const UP = [2, 26, 4];
const DRAG = [6, 27, 7];
const MODS = {
  ShiftLeft: 0x20000, ShiftRight: 0x20000, ControlLeft: 0x40000, ControlRight: 0x40000,
  AltLeft: 0x80000, AltRight: 0x80000, MetaLeft: 0x100000, MetaRight: 0x100000,
};

let cgPoint;

class MacInput {
  constructor(display) {
    this.name = 'macOS Quartz Events';
    this.bounds = display.bounds;
    const cg = koffi.load('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics');
    const cf = koffi.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
    cgPoint ||= koffi.struct({ x: 'double', y: 'double' });
    const point = cgPoint;
    this.mouseEvent = cg.func('CGEventCreateMouseEvent', 'void *', ['void *', 'uint32_t', point, 'uint32_t']);
    this.keyEvent = cg.func('CGEventCreateKeyboardEvent', 'void *', ['void *', 'uint16_t', 'bool']);
    this.scrollEvent = cg.func('CGEventCreateScrollWheelEvent2', 'void *', ['void *', 'uint32_t', 'uint32_t', 'int32_t', 'int32_t', 'int32_t']);
    this.post = cg.func('CGEventPost', 'void', ['uint32_t', 'void *']);
    this.setFlags = cg.func('CGEventSetFlags', 'void', ['void *', 'uint64_t']);
    this.setInt = cg.func('CGEventSetIntegerValueField', 'void', ['void *', 'uint32_t', 'int64_t']);
    this.release = cf.func('CFRelease', 'void', ['void *']);
    this.pos = { x: this.bounds.x, y: this.bounds.y };
    this.held = new Set();
    this.mods = new Set();
    this.lastClick = { time: 0, count: 0 };
  }

  emit(event) {
    if (!event) return;
    let flags = 0;
    for (const mod of this.mods) flags |= MODS[mod];
    this.setFlags(event, flags);
    this.post(0, event);
    this.release(event);
  }

  move(nx, ny) {
    const r = this.bounds;
    this.pos = { x: r.x + nx * (r.width - 1), y: r.y + ny * (r.height - 1) };
    const held = [...this.held][0];
    const type = held === undefined ? 5 : DRAG[held];
    this.emit(this.mouseEvent(null, type, this.pos, held === undefined ? 0 : [0, 2, 1][held]));
  }

  button(b, down) {
    if (down) {
      this.held.add(b);
      const now = Date.now();
      this.lastClick = { time: now, count: now - this.lastClick.time < 400 ? this.lastClick.count + 1 : 1 };
    } else {
      this.held.delete(b);
    }
    const event = this.mouseEvent(null, down ? DOWN[b] : UP[b], this.pos, [0, 2, 1][b]);
    if (event) this.setInt(event, 1, this.lastClick.count);
    this.emit(event);
  }

  wheel(dx, dy) {
    this.emit(this.scrollEvent(null, 1, 2, Math.round(-dy), Math.round(-dx), 0));
  }

  key(code, map, down) {
    if (MODS[code]) down ? this.mods.add(code) : this.mods.delete(code);
    this.emit(this.keyEvent(null, map.mac, down));
  }

  close() {}
}

module.exports = { MacInput };

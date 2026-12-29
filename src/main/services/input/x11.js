'use strict';

const koffi = require('koffi');

const BUTTONS = [1, 2, 3];

class X11Input {
  constructor(display) {
    this.name = 'X11 XTest';
    const x11 = koffi.load('libX11.so.6');
    const xtst = koffi.load('libXtst.so.6');
    const open = x11.func('void *XOpenDisplay(const char *name)');
    this.closeDisplay = x11.func('int XCloseDisplay(void *d)');
    this.flush = x11.func('int XFlush(void *d)');
    this.toKeycode = x11.func('uint8_t XKeysymToKeycode(void *d, unsigned long sym)');
    this.fakeMotion = xtst.func('int XTestFakeMotionEvent(void *d, int screen, int x, int y, unsigned long delay)');
    this.fakeButton = xtst.func('int XTestFakeButtonEvent(void *d, unsigned int button, int press, unsigned long delay)');
    this.fakeKey = xtst.func('int XTestFakeKeyEvent(void *d, unsigned int key, int press, unsigned long delay)');
    this.dpy = open(null);
    if (!this.dpy) throw require('../../../shared/validation').keyed('input.err.x11');
    const s = display.scaleFactor || 1;
    const b = display.bounds;
    this.rect = { x: b.x * s, y: b.y * s, w: b.width * s, h: b.height * s };
  }

  move(nx, ny) {
    const r = this.rect;
    this.fakeMotion(this.dpy, -1, Math.round(r.x + nx * (r.w - 1)), Math.round(r.y + ny * (r.h - 1)), 0);
    this.flush(this.dpy);
  }

  button(b, down) {
    this.fakeButton(this.dpy, BUTTONS[b], down ? 1 : 0, 0);
    this.flush(this.dpy);
  }

  wheel(dx, dy) {
    const click = (button, amount) => {
      for (let i = 0; i < Math.min(10, Math.ceil(Math.abs(amount))); i++) {
        this.fakeButton(this.dpy, button, 1, 0);
        this.fakeButton(this.dpy, button, 0, 0);
      }
    };
    click(dy > 0 ? 5 : 4, dy);
    click(dx > 0 ? 7 : 6, dx);
    this.flush(this.dpy);
  }

  key(code, map, down) {
    // Xorg maps evdev keycodes with an offset of 8, which preserves the physical key position.
    const keycode = map.evdev + 8;
    this.fakeKey(this.dpy, keycode <= 255 ? keycode : this.toKeycode(this.dpy, map.x11), down ? 1 : 0, 0);
    this.flush(this.dpy);
  }

  close() {
    if (this.dpy) this.closeDisplay(this.dpy);
    this.dpy = null;
  }
}

module.exports = { X11Input };

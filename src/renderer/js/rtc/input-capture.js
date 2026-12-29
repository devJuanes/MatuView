// Captures pointer and keyboard input over the remote video element.

export function normalizedPoint(video, event, fit) {
  const rect = video.getBoundingClientRect();
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return null;
  let { left, top, width, height } = rect;
  if (fit) {
    const scale = Math.min(width / vw, height / vh);
    const w = vw * scale, hh = vh * scale;
    left += (width - w) / 2;
    top += (height - hh) / 2;
    width = w;
    height = hh;
  }
  const clamp = (n) => Math.min(1, Math.max(0, n));
  return { x: clamp((event.clientX - left) / width), y: clamp((event.clientY - top) / height) };
}

export class InputCapture {
  constructor(surface, video, send) {
    this.surface = surface;
    this.video = video;
    this.sendEvent = send;
    this.enabled = false;
    this.fit = true;
    this.abort = new AbortController();
    const opt = { signal: this.abort.signal };
    const opt2 = { ...opt, passive: false };

    surface.addEventListener('pointermove', (e) => {
      if (!this.enabled) return;
      this.moveTo = normalizedPoint(video, e, this.fit);
      if (!this.frame) this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        if (this.enabled && this.moveTo) this.sendEvent({ t: 'move', ...this.moveTo });
      });
    }, opt);
    surface.addEventListener('pointerdown', (e) => {
      if (!this.enabled || e.button > 2) return;
      e.preventDefault();
      video.focus();
      surface.setPointerCapture(e.pointerId);
      const p = normalizedPoint(video, e, this.fit);
      if (p) this.sendEvent({ t: 'button', ...p, b: e.button, down: true });
    }, opt2);
    surface.addEventListener('pointerup', (e) => {
      if (!this.enabled || e.button > 2) return;
      const p = normalizedPoint(video, e, this.fit);
      if (p) this.sendEvent({ t: 'button', ...p, b: e.button, down: false });
    }, opt);
    surface.addEventListener('contextmenu', (e) => this.enabled && e.preventDefault(), opt);
    surface.addEventListener('auxclick', (e) => this.enabled && e.preventDefault(), opt);
    surface.addEventListener('wheel', (e) => {
      if (!this.enabled) return;
      e.preventDefault();
      const k = e.deltaMode === 1 ? 1 / 3 : e.deltaMode === 2 ? 3 : 1 / 100;
      this.wx = (this.wx || 0) + e.deltaX * k;
      this.wy = (this.wy || 0) + e.deltaY * k;
      const steps = (n) => Math.max(-10, Math.min(10, Math.trunc(n)));
      const dx = steps(this.wx), dy = steps(this.wy);
      if (!dx && !dy) return;
      this.wx -= dx;
      this.wy -= dy;
      this.sendEvent({ t: 'wheel', dx, dy });
    }, opt2);
    const key = (down) => (e) => {
      if (!this.enabled || document.activeElement !== video || !e.code) return;
      e.preventDefault();
      e.stopPropagation();
      this.sendEvent({ t: 'key', code: e.code, down });
    };
    window.addEventListener('keydown', key(true), { ...opt, capture: true });
    window.addEventListener('keyup', key(false), { ...opt, capture: true });
    video.addEventListener('blur', () => this.reset(), opt);
    window.addEventListener('blur', () => this.reset(), opt);
  }

  setEnabled(enabled) {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    this.surface.classList.toggle('controlling', enabled);
    if (enabled) this.video.focus();
  }

  reset() {
    if (this.enabled) this.sendEvent({ t: 'reset' });
  }

  destroy() {
    cancelAnimationFrame(this.frame);
    this.abort.abort();
    this.enabled = false;
  }
}

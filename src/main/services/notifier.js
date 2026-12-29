'use strict';

const { Notification } = require('electron');
const { ICON } = require('../core/windowing');

class Notifier {
  constructor({ settings, pin }) {
    this.settings = settings;
    this.pin = pin;
    this.live = new Set();
    this.last = 0;
  }

  /** Shows a system notification. Returns whether the interface should play its sound. */
  notify({ title, body, privateBody, onClick }) {
    const prefs = this.settings.get();
    if (!prefs.notifications) return false;
    const now = Date.now();
    const sound = prefs.notificationSound && now - this.last > 800;
    if (sound) this.last = now;
    if (Notification.isSupported()) {
      try {
        const note = new Notification({
          title: String(title).slice(0, 120),
          body: String(this.pin.locked && privateBody ? privateBody : body).slice(0, 240),
          icon: ICON,
          silent: true,
        });
        this.live.add(note);
        const drop = () => this.live.delete(note);
        note.on('close', drop);
        note.on('failed', drop);
        note.on('click', () => { drop(); onClick?.(); });
        if (this.live.size > 5) {
          const oldest = this.live.values().next().value;
          this.live.delete(oldest);
          oldest.close();
        }
        note.show();
      } catch (err) {
        console.warn('notification:', err.message);
      }
    }
    return sound;
  }

  clear() {
    for (const note of this.live) note.close();
    this.live.clear();
  }
}

module.exports = { Notifier };

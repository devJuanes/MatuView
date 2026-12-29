'use strict';

const { desktopCapturer, screen, systemPreferences } = require('electron');
const { detectBackend } = require('./input');
const { keyed } = require('../../shared/validation');

class CaptureService {
  constructor() {
    this.sources = [];
    this.selected = null;
    this.usesSystemPicker = detectBackend() === 'wayland';
  }

  async list() {
    if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('screen') === 'denied') {
      throw keyed('input.err.recording');
    }
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 320, height: 200 } });
    this.sources = sources;
    return sources.map((s) => ({ id: s.id, name: s.name, thumbnail: s.thumbnail.isEmpty() ? null : s.thumbnail.toDataURL() }));
  }

  select(id) {
    const source = this.sources.find((s) => s.id === id);
    if (!source) throw require('../../shared/validation').keyed('input.err.screenGone');
    this.selected = source;
    this.consumed = false;
    return source;
  }

  display() {
    const displays = screen.getAllDisplays();
    const id = this.selected?.display_id;
    return displays.find((d) => String(d.id) === id) || screen.getPrimaryDisplay();
  }

  installHandler(session, isAllowed) {
    session.setDisplayMediaRequestHandler((request, callback) => {
      if (!this.selected || this.consumed || !request.videoRequested || !isAllowed(request.frame)) {
        callback(null);
        return;
      }
      this.consumed = true;
      callback({ video: this.selected });
    });
  }

  reset() {
    this.sources = [];
    this.selected = null;
    this.consumed = true;
  }
}

module.exports = { CaptureService };

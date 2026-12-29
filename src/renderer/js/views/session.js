import { t, language } from '../../modules/i18n.js';
import { h, icon, mount } from '../ui/dom.js';
import { api, state } from '../store.js';
import { formatId, formatDuration, formatTime, deviceName, platformName } from '../format.js';
import { button, iconButton, badge, attempt, toast } from '../ui/components.js';
import { saveDevice } from '../ui/connection.js';
import { rtc, sendChat, sendInput } from '../rtc/controller.js';
import { InputCapture } from '../rtc/input-capture.js';
import { activeTransfer } from './transfers.js';

const STATES = ['locating', 'outgoing', 'incoming', 'accepting', 'sharing', 'negotiating', 'reconnecting', 'connected'];
export function sessionLabel(s) {
  return STATES.includes(s.state) ? t(`session.state.${s.state}`) : '';
}

export class SessionView {
  constructor(session, { deferred = false } = {}) {
    this.role = session.role;
    this.video = h('video', { autoplay: true, playsinline: true, muted: true, tabindex: 0, class: 'remote-video' });
    this.video.muted = true;
    this.surface = h('div', { class: 'surface fit' }, this.video);
    this.overlay = h('div', { class: 'surface-overlay' });
    this.toolbar = h('div', { class: 'session-bar' });
    this.title = h('div', { class: 'session-title' });
    this.tools = h('div', { class: 'session-tools' });
    this.clock = h('span', { class: 'mono muted session-clock' });
    this.toolbar.append(this.title, this.clock, this.tools);
    this.side = h('aside', { class: 'session-side', hidden: true });
    this.buildSide();
    this.stage = h('div', { class: 'session-stage' }, this.surface, this.overlay);
    this.el = h('div', { class: `session session-${this.role}` }, this.toolbar, h('div', { class: 'session-body' }, this.stage, this.side));
    if (this.role === 'viewer') this.input = new InputCapture(this.surface, this.video, sendInput);
    if (this.role === 'host') {
      this.hostInfo = h('div', { class: 'host-info' });
      this.stage.prepend(this.hostInfo);
      this.stage.classList.add('hosting');
    }
    this.openChat = this.role === 'host';
    this.sideMode = this.openChat ? 'chat' : null;
    this.tick = setInterval(() => this.updateClock(), 1000);
    if (!deferred) this.update();
  }

  buildSide() {
    this.messages = h('div', { class: 'chat-messages' });
    this.chatInput = h('input', { class: 'input', maxlength: 2000, placeholder: t('chat.placeholder'), 'aria-label': t('chat.input') });
    this.chatForm = h('form', {
      class: 'chat-form', onSubmit: (e) => {
        e.preventDefault();
        if (!this.chatInput.value.trim()) return;
        if (sendChat(this.chatInput.value)) this.chatInput.value = '';
        else toast(t('chat.unavailable'), 'warning');
      },
    }, this.chatInput, iconButton('send', t('chat.send'), () => this.chatForm.requestSubmit(), { variant: 'primary' }));
    this.chatPanel = h('div', { class: 'side-panel' }, this.messages, this.chatForm);
    this.filesPanel = h('div', { class: 'side-panel' });
    this.tabs = h('div', { class: 'side-tabs' });
    this.side.append(this.tabs, this.chatPanel, this.filesPanel);
  }

  setSide(mode) {
    this.sideMode = this.sideMode === mode ? null : mode;
    this.update();
    if (this.sideMode === 'chat') this.chatInput.focus();
  }

  updateClock() {
    const s = state.session;
    this.clock.textContent = s.startedAt && (s.state === 'connected' || s.state === 'reconnecting') ? formatDuration((Date.now() - new Date(s.startedAt)) / 1000) : '';
  }

  update() {
    const s = state.session;
    const id = s.peer?.id || s.target;
    const connected = s.state === 'connected';
    const link = state.link;
    mount(this.title,
      h('div', { class: 'avatar small' }, icon('monitor', 16)),
      h('div', { class: 'grow' },
        h('strong', { class: 'truncate' }, deviceName(state, id, s.peer?.name)),
        h('small', { class: 'muted' }, h('span', { class: 'mono' }, formatId(id)), ' · ',
          connected ? (link ? (t(link.relay ? 'session.relay' : 'session.direct')) : t('session.state.connected')) : sessionLabel(s))),
      s.peer && connected && h('span', { class: 'lock-pill', title: t('session.encryption', { fingerprint: s.peer.fingerprint }) }, icon('lock', 14)),
      s.peer && s.sessionId && !s.peer.saved && iconButton('plus', t('devices.saveThis'), () => saveDevice(id)));

    const tools = [];
    if (this.role === 'viewer' && connected) {
      if (s.control === 'off') tools.push(button(t('control.request'), { size: 'sm', variant: 'primary', iconName: 'mouse-pointer-2', onClick: () => attempt(() => api.control.request()) }));
      if (s.control === 'pending') tools.push(h('span', { class: 'pending-chip' }, icon('loader-circle', 14, 'spin'), t('control.pending')), iconButton('x', t('control.cancelRequest'), () => attempt(() => api.control.stop())));
      if (s.control === 'granted') tools.push(button(t('control.release'), { size: 'sm', iconName: 'pointer-off', onClick: () => attempt(() => api.control.stop()) }));
    }
    if (this.role === 'host' && s.control !== 'off') tools.push(button(t('control.revoke'), { size: 'sm', iconName: 'pointer-off', onClick: () => attempt(() => api.control.stop()) }));
    if (connected) {
      const filesPending = state.transfers.some((x) => x.status === 'pending');
      if (filesPending && !this.notifiedFile) this.sideMode = 'files';
      this.notifiedFile = filesPending;
      if (this.sideMode === 'chat') rtc.unread = 0;
      tools.push(this.toolToggle('message-square', t('chat.title'), 'chat', rtc.unread), this.toolToggle('folder-sync', t('files.tab'), 'files', state.transfers.length));
      if (this.role === 'viewer') {
        tools.push(iconButton('scan', t(this.input.fit ? 'session.actualSize' : 'session.fit'), () => this.toggleFit()));
        tools.push(iconButton(state.window.fullscreen ? 'minimize-2' : 'maximize-2', t(state.window.fullscreen ? 'session.exitFullscreen' : 'session.fullscreen'), () => api.window.action('fullscreen')));
      }
    }
    rtc.chatOpen = connected && this.sideMode === 'chat';
    tools.push(button(t(s.sessionId ? 'session.end' : 'common.cancel'), { size: 'sm', variant: 'danger', iconName: 'phone-off', onClick: () => attempt(() => api.session.end()) }));
    mount(this.tools, tools);

    this.input?.setEnabled(s.control === 'granted' && connected);
    this.updateStage(s);
    this.updateSide(s);
    this.updateClock();
  }

  refreshTransfers() {
    const key = state.transfers.map((x) => `${x.id}:${x.status}`).join();
    if (key !== this.transferKey) {
      this.transferKey = key;
      this.update();
    } else {
      this.updateSide(state.session);
    }
  }

  toolToggle(name, label, mode, count) {
    const b = iconButton(name, label, () => this.setSide(mode), { variant: this.sideMode === mode ? 'active' : '' });
    if (count && this.sideMode !== mode) b.append(h('span', { class: 'count' }, count > 9 ? '9+' : count));
    return b;
  }

  toggleFit() {
    this.input.fit = !this.input.fit;
    this.surface.classList.toggle('fit', this.input.fit);
    if (this.input.fit) this.video.scrollIntoView({ block: 'center', inline: 'center' });
    this.update();
  }

  updateStage(s) {
    const stream = this.role === 'viewer' ? rtc.stream : rtc.local;
    if (this.video.srcObject !== stream) {
      this.video.srcObject = stream || null;
      if (stream) this.video.play().catch(() => {});
    }
    const ready = s.state === 'connected' && stream;
    this.overlay.hidden = Boolean(ready) || (this.role === 'host' && Boolean(s.sessionId));
    if (!this.overlay.hidden) {
      const peerName = deviceName(state, s.target, s.peer?.name);
      const key = s.state === 'negotiating' && this.role === 'viewer' && !stream ? 'waitingScreen' : s.state;
      const text = t(`session.wait.${key}`, { name: peerName });
      mount(this.overlay, h('div', { class: 'overlay-card' }, icon('loader-circle', 28, 'spin'), h('h2', {}, sessionLabel(s)), h('p', {}, text),
        s.peer && h('div', { class: 'fp-block' }, h('small', {}, t('session.peerFingerprint')), h('code', {}, s.peer.fingerprint))));
    }
    if (this.hostInfo) {
      this.surface.hidden = !stream;
      const control = s.control === 'granted'
        ? badge(t('control.granted'), 'warning', true)
        : s.control === 'pending' ? badge(t('control.requested'), 'warning', true) : badge(t('session.viewOnly'), 'primary', true);
      mount(this.hostInfo,
        h('div', { class: 'eyebrow' }, icon('eye', 14), t('session.hosting')),
        h('h2', {}, s.peer ? deviceName(state, s.peer.id, s.peer.name) : ''),
        h('p', { class: 'muted' }, s.peer ? `${platformName(s.peer.platform)} · ${formatId(s.peer.id)}` : ''),
        control,
        state.info.endShortcut && h('p', { class: 'muted small' }, t('session.shortcut', { shortcut: state.info.endShortcut })),
        !stream && state.info.capabilities?.capture === 'portal' && s.state === 'negotiating' && h('p', { class: 'muted small' }, t('platform.capturePortal')),
        s.peer && h('div', { class: 'fp-block' }, h('small', {}, t('session.visitorFingerprint')), h('code', {}, s.peer.fingerprint)));
    }
  }

  updateSide(s) {
    const visible = s.state === 'connected' && this.sideMode;
    this.side.hidden = !visible;
    if (!visible) return;
    const tab = (mode, label) => h('button', { type: 'button', class: `tab${this.sideMode === mode ? ' active' : ''}`, onClick: () => { this.sideMode = mode; this.update(); } }, label);
    mount(this.tabs, tab('chat', t('chat.title')), tab('files', t('files.tab')), h('span', { class: 'grow' }), iconButton('x', t('session.closePanel'), () => this.setSide(this.sideMode)));
    this.chatPanel.hidden = this.sideMode !== 'chat';
    this.filesPanel.hidden = this.sideMode !== 'files';
    const chatKey = `${rtc.chat.length}:${language()}`;
    if (this.sideMode === 'chat') {
      this.chatInput.placeholder = t('chat.placeholder');
      this.chatInput.setAttribute('aria-label', t('chat.input'));
      const send = this.chatForm.querySelector('button');
      send.title = t('chat.send');
      send.setAttribute('aria-label', send.title);
    }
    if (this.sideMode === 'chat' && this.renderedChat !== chatKey) {
      this.renderedChat = chatKey;
      mount(this.messages, rtc.chat.length ? rtc.chat.map((m) => h('div', { class: `msg ${m.mine ? 'mine' : ''}` },
        h('p', {}, m.text), h('small', {}, `${m.mine ? t('chat.you') : deviceName(state, s.peer.id, s.peer.name)} · ${formatTime(m.at)}`)))
        : h('p', { class: 'chat-empty muted small' }, t('chat.empty')));
      this.messages.scrollTop = this.messages.scrollHeight;
    }
    if (this.sideMode === 'files') {
      const busy = state.transfers.some((x) => x.direction === 'send');
      mount(this.filesPanel, h('div', { class: 'side-files' },
        button(t('files.send'), { variant: 'primary', iconName: 'upload', disabled: busy, onClick: () => rtc.files?.sendFile() }),
        state.transfers.length ? state.transfers.map((x) => activeTransfer(x, true)) : h('p', { class: 'muted small' }, t('files.none'))));
    }
  }

  destroy() {
    clearInterval(this.tick);
    this.input?.destroy();
    this.video.srcObject = null;
    this.el.remove();
  }
}

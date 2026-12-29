import { h, icon, mount } from './ui/dom.js';
import { api, state, set, subscribe } from './store.js';
import { iconButton, button, toast, attempt } from './ui/components.js';
import { saveDevice } from './ui/connection.js';
import { formatId, deviceName } from './format.js';
import { rtc, startRtc, stopRtc, sendInput, requestQuality, QUALITY, chatVisible } from './rtc/controller.js';
import { chime, handleIncoming } from './ui/notify.js';
import { SessionView, sessionLabel } from './views/session.js';
import { applyTheme } from '../modules/theme.js';
import { initI18n, setLanguage, language, t } from '../modules/i18n.js';

const VIEWS = [['fit', null], ['100', 1], ['125', 1.25], ['150', 1.5]];

class DesktopView extends SessionView {
  constructor(session) {
    super(session, { deferred: true });
    this.view = 'fit';
    this.quality = 'auto';
    this.barHidden = false;
    this.menuOpen = false;
    this.dot = h('span', { class: 'desktop-dot' });
    this.latency = h('span', { class: 'mono muted desktop-latency' });
    this.clock.before(this.latency);
    this.controls = h('div', { class: 'window-controls' });
    this.toolbar.append(this.controls);
    this.menu = h('div', { class: 'desktop-menu', role: 'menu', hidden: true });
    this.handle = iconButton('chevron-down', t('desktop.showBar'), () => this.setBar(false), { variant: 'desktop-handle' });
    this.edge = h('div', { class: 'desktop-edge', onPointerenter: () => this.reveal(true) }, this.handle);
    this.toolbar.addEventListener('pointerleave', () => this.reveal(false));
    this.el.classList.add('desktop');
    this.el.append(this.edge, this.menu);
    this.observer = new ResizeObserver(() => this.layoutVideo());
    this.observer.observe(this.surface);
    this.video.addEventListener('resize', () => this.layoutVideo());
    document.addEventListener('pointerdown', (e) => {
      if (this.menuOpen && !this.menu.contains(e.target) && !e.target.closest?.('.desktop-view-btn')) this.toggleMenu(false);
    }, true);
    this.update();
  }

  setBar(hidden) {
    this.barHidden = hidden;
    this.revealed = false;
    this.toggleMenu(false);
  }

  reveal(on) {
    if (!this.barHidden) return;
    clearTimeout(this.revealTimer);
    if (on) {
      this.revealed = true;
      this.syncBar();
    } else {
      this.revealTimer = setTimeout(() => {
        if (this.menuOpen) return;
        this.revealed = false;
        this.syncBar();
      }, 600);
    }
  }

  syncBar() {
    this.el.classList.toggle('bar-hidden', this.barHidden);
    this.el.classList.toggle('bar-revealed', Boolean(this.barHidden && this.revealed));
    this.edge.hidden = !this.barHidden;
  }

  toggleMenu(on = !this.menuOpen) {
    this.menuOpen = on;
    this.update();
  }

  setView(view) {
    this.view = view;
    this.input.fit = view === 'fit';
    this.surface.classList.toggle('fit', this.input.fit);
    this.layoutVideo();
    this.update();
  }

  layoutVideo() {
    const { video } = this;
    const scale = VIEWS.find(([id]) => id === this.view)?.[1];
    if (!scale || !video.videoWidth) {
      video.style.width = '';
      video.style.height = '';
      return;
    }
    // One remote pixel per physical screen pixel keeps the image sharp on scaled displays.
    const dpr = window.devicePixelRatio || 1;
    video.style.width = `${Math.round((video.videoWidth * scale) / dpr)}px`;
    video.style.height = `${Math.round((video.videoHeight * scale) / dpr)}px`;
  }

  updateClock() {
    super.updateClock();
    if (this.latency) this.latency.textContent = state.session.state === 'connected' && Number.isFinite(rtc.latency) ? `${rtc.latency} ms` : '';
  }

  sendSecureKeys() {
    const keys = ['ControlLeft', 'AltLeft', 'Delete'];
    sendInput({ t: 'reset' });
    for (const code of keys) sendInput({ t: 'key', code, down: true });
    for (const code of [...keys].reverse()) sendInput({ t: 'key', code, down: false });
    this.video.focus();
  }

  renderMenu() {
    this.menu.hidden = !this.menuOpen;
    if (!this.menuOpen) return;
    const anchor = this.viewBtn.getBoundingClientRect();
    this.menu.style.top = `${anchor.bottom + 6}px`;
    this.menu.style.left = `${Math.max(8, Math.min(anchor.left, window.innerWidth - 252))}px`;
    const option = (label, active, run) => h('button', { type: 'button', role: 'menuitemradio', 'aria-checked': String(active), class: `desktop-option${active ? ' active' : ''}`, onClick: run },
      h('span', {}, label), active && icon('check', 14));
    mount(this.menu,
      h('div', { class: 'desktop-menu-title' }, t('desktop.view')),
      VIEWS.map(([id]) => option(id === 'fit' ? t('session.fit') : `${id} %`, this.view === id, () => this.setView(id))),
      h('div', { class: 'desktop-menu-title' }, t('desktop.quality')),
      QUALITY.map((level) => option(t(`desktop.quality.${level}`), this.quality === level, () => {
        if (requestQuality(level)) this.quality = level;
        this.update();
      })));
  }

  update() {
    const s = state.session;
    const id = s.peer?.id || s.target;
    const connected = s.state === 'connected';
    const locked = Boolean(state.settings.pin?.locked);
    const full = state.window.fullscreen;
    const link = state.link;
    this.dot.dataset.state = connected ? 'connected' : 'waiting';
    const status = connected ? (link ? t(link.relay ? 'session.relay' : 'session.direct') : t('session.state.connected')) : sessionLabel(s);
    mount(this.title, this.dot,
      h('strong', { class: 'truncate' }, deviceName(state, id, s.peer?.name)),
      h('span', { class: 'desktop-status muted' }, status),
      h('span', { class: 'mono muted desktop-id' }, formatId(id)),
      s.peer && connected && h('span', { class: 'lock-pill', title: t('session.encryption') }, icon('lock', 13)),
      s.peer && s.sessionId && !s.peer.saved && iconButton('plus', t('devices.saveThis'), () => saveDevice(id)));

    const tools = [];
    if (connected) {
      if (s.control === 'off') tools.push(button(t('control.request'), { size: 'sm', variant: 'primary', iconName: 'mouse-pointer-2', onClick: () => attempt(() => api.control.request()) }));
      if (s.control === 'pending') tools.push(h('span', { class: 'pending-chip' }, icon('loader-circle', 14, 'spin'), t('control.pending')), iconButton('x', t('control.cancelRequest'), () => attempt(() => api.control.stop())));
      if (s.control === 'granted') {
        tools.push(iconButton('pointer-off', t('control.release'), () => attempt(() => api.control.stop()), { variant: 'active' }));
        // Windows reserves this sequence to privileged system services, so it is only offered for Linux hosts.
        if (s.peer?.platform === 'linux') tools.push(iconButton('keyboard', t('desktop.secureKeys'), () => this.sendSecureKeys()));
      }
      const filesPending = state.transfers.some((x) => x.status === 'pending');
      if (filesPending && !this.notifiedFile) this.sideMode = 'files';
      this.notifiedFile = filesPending;
      rtc.chatOpen = this.sideMode === 'chat';
      if (chatVisible()) rtc.unread = 0;
      const files = state.transfers.length;
      const mode = files && !rtc.unread ? 'files' : 'chat';
      const count = rtc.unread + files;
      const panel = iconButton(mode === 'files' ? 'folder-sync' : 'message-square', `${t('chat.title')} · ${t('files.tab')}`, () => this.setSide(this.sideMode || mode), { variant: this.sideMode ? 'active' : '' });
      if ((count && !this.sideMode) || (rtc.unread && this.sideMode === 'files')) panel.append(h('span', { class: 'count' }, count > 9 ? '9+' : count));
      tools.push(panel);
      this.viewBtn = iconButton('scan', t('desktop.view'), () => this.toggleMenu(), { variant: `desktop-view-btn${this.menuOpen ? ' active' : ''}` });
      this.viewBtn.setAttribute('aria-expanded', String(this.menuOpen));
      tools.push(this.viewBtn, iconButton('chevron-up', t('desktop.hideBar'), () => this.setBar(!this.barHidden)));
    } else {
      this.menuOpen = false;
      this.barHidden = false;
    }
    this.handle.title = t('desktop.showBar');
    this.handle.setAttribute('aria-label', this.handle.title);
    tools.push(iconButton(full ? 'minimize-2' : 'maximize-2', t(full ? 'session.exitFullscreen' : 'session.fullscreen'), () => this.toggleFullscreen()));
    tools.push(iconButton('phone-off', t(s.sessionId ? 'desktop.end' : 'common.cancel'), () => attempt(() => api.session.end()), { variant: 'danger-solid' }));
    rtc.chatOpen = connected && this.sideMode === 'chat';
    mount(this.tools, tools);

    mount(this.controls, state.info.platform !== 'darwin' && !full && [
      iconButton('minus', t('window.minimize'), () => api.window.action('minimize')),
      iconButton(state.window.maximized ? 'copy-minus' : 'square', t(state.window.maximized ? 'window.restore' : 'window.maximize'), () => api.window.action('maximize')),
      iconButton('x', t('common.close'), () => api.window.action('close'), { variant: 'close' }),
    ]);
    this.el.classList.toggle('is-full', Boolean(full));
    this.syncBar();
    this.renderMenu();
    this.input.setEnabled(!locked && s.control === 'granted' && connected);
    this.updateStage(s);
    this.updateSide(s);
    this.updateClock();
  }

  toggleFullscreen() {
    attempt(() => api.window.action('fullscreen'));
  }

  updateStage(s) {
    super.updateStage(s);
    // Keep the last frame visible underneath the reconnecting notice.
    this.overlay.classList.toggle('translucent', s.state === 'reconnecting' && Boolean(rtc.stream));
    if (!s.sessionId && !this.overlay.hidden) {
      this.overlay.firstChild?.append(button(t('common.cancel'), { size: 'sm', onClick: () => attempt(() => api.session.end()) }));
    }
  }
}

let view = null;

function syncLock() {
  const host = document.getElementById('desktop-lock');
  const locked = Boolean(state.settings.pin?.locked);
  host.hidden = !locked;
  view.el.inert = locked;
  if (locked) {
    mount(document.getElementById('toasts'));
    mount(host, h('div', { class: 'overlay-card' }, icon('lock', 28), h('h2', {}, t('errors.appLocked')), h('p', {}, t('desktop.locked')),
      h('div', { class: 'actions-row' },
        button(t('desktop.openMain'), { variant: 'primary', onClick: () => attempt(() => api.showMain()) }),
        button(t('desktop.end'), { variant: 'danger', onClick: () => attempt(() => api.session.end()) }))));
  } else mount(host);
}

const FILE_ACTIONS = {
  send: ({ offer }) => rtc.files?.announce(offer),
  accept: ({ id }) => rtc.files?.respond(id, true),
  reject: ({ id }) => rtc.files?.respond(id, false),
  cancel: ({ id }) => rtc.files?.cancel(id),
};

const HANDLERS = {
  session: (session) => set({ session }),
  rtc: (config) => startRtc(config),
  signal: (payload) => rtc.peer?.handleSignal(payload),
  ice: (servers) => rtc.peer?.updateIce(servers),
  transfers: (transfers) => set({ transfers }),
  devices: (devices) => set({ devices }),
  settings: (settings) => set({ settings }),
  theme: (resolved) => { if (state.settings.theme === 'system') applyTheme(resolved); },
  notice: ({ message, tone }) => { if (!state.settings.pin?.locked) toast(message, tone); },
  fileAction: (data) => FILE_ACTIONS[data.action]?.(data),
  chime: (kind) => chime(kind),
  openPanel: (mode) => view?.openPanel(mode),
  window: (patch) => {
    const wasFull = state.window.fullscreen;
    set({ window: { ...state.window, ...patch } });
    if (state.window.fullscreen !== wasFull) view.setBar(Boolean(state.window.fullscreen) && state.session.state === 'connected');
  },
};

subscribe((keys) => {
  if (!view || !state.session.peer) return;
  if (keys.includes('settings')) {
    applyTheme(state.settings.theme);
    syncLock();
    if (state.settings.language !== language()) {
      setLanguage(state.settings.language).then(() => { syncLock(); view.update(); });
      return;
    }
  }
  if (keys.length === 1 && keys[0] === 'transfers') view.refreshTransfers();
  else view.update();
});

window.addEventListener('keydown', (e) => {
  if (!view || state.settings.pin?.locked) return;
  // Keep this shortcut available unless the keyboard is being sent to the remote computer.
  const capturing = view.input.enabled && document.activeElement === view.video;
  if (capturing) return;
  if (e.key === 'F11' || (e.key === 'Escape' && state.window.fullscreen && !view.menuOpen && !view.sideMode)) {
    e.preventDefault();
    view.toggleFullscreen();
  } else if (e.key === 'Escape' && view.menuOpen) view.toggleMenu(false);
});
window.addEventListener('beforeunload', () => stopRtc());
window.addEventListener('focus', () => { if (view && rtc.unread) view.update(); });
rtc.onIncoming = (event) => {
  const peer = state.session.peer;
  if (!peer) return;
  handleIncoming(event, { api, state, peerName: deviceName(state, peer.id, peer.name), open: (mode) => view?.openPanel(mode) });
};

async function boot() {
  api.onEvent(({ type, data }) => HANDLERS[type]?.(data));
  const init = await api.init();
  Object.assign(state, init, { route: 'remote', window: { maximized: true, fullscreen: false } });
  document.documentElement.dataset.platform = init.info.platform;
  applyTheme(state.settings.theme);
  await initI18n(state.settings.language);
  view = new DesktopView(state.session);
  mount(document.getElementById('desktop'), view.el);
  syncLock();
  await api.ready();
}

boot().catch((err) => {
  console.error(err);
  api.session.end('@reason.uiCrashed').catch(() => {});
});

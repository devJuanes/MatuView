import { h, icon, mount } from './ui/dom.js';
import { api, state, set, subscribe, navigate } from './store.js';
import { iconButton, button, toast, attempt, confirmDialog, closeModals } from './ui/components.js';
import { serverBadge, copyIdButton, serverLabel, showSession } from './ui/connection.js';
import { syncDialogs, showSourcePicker, resetDialogs, showControlRequest } from './ui/dialogs.js';
import { syncUpdates } from './ui/updates.js';
import { chime, handleIncoming } from './ui/notify.js';
import { formatId, deviceName } from './format.js';
import { rtc, startRtc, stopRtc } from './rtc/controller.js';
import { renderHome } from './views/home.js';
import { renderRemote } from './views/remote.js';
import { renderDevices } from './views/devices.js';
import { renderHistory } from './views/history.js';
import { renderTransfers } from './views/transfers.js';
import { renderSettings, settingsNeeds } from './views/settings.js';
import { SessionView, sessionLabel } from './views/session.js';
import { configureNavigation, go, initialView, currentView } from '../modules/navigation.js';
import { loadAccount, getAccount, setAccount } from '../modules/storage.js';
import { logout } from '../modules/authentication.js';
import { applyTheme } from '../modules/theme.js';
import { initI18n, setLanguage, language, t } from '../modules/i18n.js';
import { showLock, hideLock, isLocked } from '../views/lock/lock.js';

const ROUTES = [
  { id: 'home', icon: 'house', render: renderHome, deps: ['server', 'session', 'history', 'devices', 'settings'] },
  { id: 'remote', icon: 'monitor-play', render: renderRemote, deps: ['server', 'session', 'history', 'devices'] },
  { id: 'devices', icon: 'laptop', render: renderDevices, deps: ['server', 'session', 'devices', 'settings'] },
  { id: 'history', icon: 'history', render: renderHistory, deps: ['server', 'session', 'history', 'devices'] },
  { id: 'transfers', icon: 'folder-sync', render: renderTransfers, deps: ['session', 'transfers', 'transferRecords', 'devices'] },
  { id: 'settings', icon: 'settings', render: renderSettings, deps: ['settings'], needs: settingsNeeds },
];

const app = document.getElementById('app');
const content = document.getElementById('content');
const sidebar = document.getElementById('sidebar');
let sessionView = null;
let currentRoute = null;
let collapsed = window.innerWidth < 960;

function renderWindowControls() {
  const host = document.getElementById('window-controls');
  if (state.info.platform === 'darwin') return;
  mount(host,
    iconButton('minus', t('window.minimize'), () => api.window.action('minimize')),
    iconButton(state.window.maximized ? 'copy-minus' : 'square', t(state.window.maximized ? 'window.restore' : 'window.maximize'), () => api.window.action('maximize')),
    iconButton('x', t('common.close'), () => api.window.action('close'), { variant: 'close' }));
}

function openPanel(mode) {
  const s = state.session;
  if (s.state === 'idle') return;
  if (s.role === 'viewer') return navigate(mode === 'files' ? 'transfers' : 'remote');
  navigate('remote');
  sessionView?.openPanel(mode);
  return undefined;
}

function renderTitle() {
  const s = state.session;
  const host = document.getElementById('titlebar-session');
  const hosting = s.role === 'host' && Boolean(s.sessionId);
  if (s.state === 'idle' || (isLocked() && !hosting)) return mount(host);
  const name = s.peer ? deviceName(state, s.peer.id, s.peer.name) : '';
  if (hosting) {
    const controlling = s.control === 'granted';
    const status = s.state !== 'connected' ? sessionLabel(s) : t(controlling ? 'indicator.control' : 'indicator.viewOnly');
    const label = t(controlling ? 'indicator.controlling' : 'indicator.viewing', { name });
    const pendingFiles = state.transfers.filter((x) => x.status === 'pending').length;
    return mount(host, h('div', { class: `session-chip${controlling ? ' controlling' : ''}`, role: 'status' },
      h('button', { type: 'button', class: 'session-chip-main', title: label, disabled: isLocked(), onClick: showSession },
        h('span', { class: 'dot' }),
        h('strong', { class: 'truncate' }, label),
        h('span', { class: 'session-chip-status' }, status)),
      !isLocked() && rtc.unread > 0 && h('button', { type: 'button', class: 'chip-alert', title: t('chat.title'), 'aria-label': t('chat.title'), onClick: () => openPanel('chat') },
        icon('message-square', 14), h('span', {}, rtc.unread > 9 ? '9+' : rtc.unread)),
      !isLocked() && pendingFiles > 0 && h('button', { type: 'button', class: 'chip-alert', title: t('files.tab'), 'aria-label': t('files.tab'), onClick: () => openPanel('files') },
        icon('download', 14), h('span', {}, pendingFiles)),
      s.control !== 'off' && button(t('indicator.revoke'), { size: 'sm', variant: 'ghost', iconName: 'pointer-off', onClick: () => attempt(() => api.control.stop()) }),
      button(t('indicator.end'), { size: 'sm', variant: 'danger', iconName: 'phone-off', onClick: () => attempt(() => api.session.end()) })));
  }
  const text = s.state === 'reconnecting' || (s.sessionId && s.state !== 'connected' && s.role === 'viewer') ? sessionLabel(s) : t(!s.sessionId ? (s.role === 'host' ? 'incoming.title' : `session.state.${s.state}`) : 'title.active');
  return mount(host, h('button', { type: 'button', class: 'title-pill', onClick: showSession },
    h('span', { class: 'dot' }), h('span', { class: 'truncate' }, name && s.sessionId ? `${text} · ${name}` : text)));
}

function lockButton() {
  const s = state.settings;
  return s.pin?.configured && s.lockEnabled ? iconButton('lock', t('security.lockNow'), () => attempt(() => api.security.lock())) : null;
}

function renderSidebar() {
  app.classList.toggle('collapsed', collapsed);
  sidebar.setAttribute('aria-label', t('nav.label'));
  const item = (r) => {
    const pending = r.id === 'transfers' ? state.transfers.filter((x) => x.status === 'pending').length : r.id === 'remote' ? rtc.unread : 0;
    const live = r.id === 'remote' && state.session.state !== 'idle';
    return h('button', {
      type: 'button', class: `nav-item${state.route === r.id ? ' active' : ''}`, title: collapsed ? t(`nav.${r.id}`) : null,
      'aria-label': t(`nav.${r.id}`), 'aria-current': state.route === r.id ? 'page' : null, onClick: () => navigate(r.id),
    }, icon(r.icon, 18), h('span', { class: 'nav-label' }, t(`nav.${r.id}`)),
    live && !pending && h('span', { class: 'nav-live' }), pending > 0 && h('span', { class: 'nav-count' }, pending));
  };
  mount(sidebar,
    h('div', { class: 'nav-group' }, ROUTES.slice(0, 5).map(item)),
    h('div', { class: 'grow' }),
    h('div', { class: 'nav-group' }, ROUTES.slice(5).map(item)),
    h('button', { type: 'button', class: 'nav-item nav-collapse', 'aria-label': t(collapsed ? 'nav.expand' : 'nav.collapse'), onClick: () => { collapsed = !collapsed; renderSidebar(); } },
      icon(collapsed ? 'panel-left-open' : 'panel-left-close', 18), h('span', { class: 'nav-label' }, t('nav.collapse'))),
    h('div', { class: 'sidebar-foot', title: `ID ${formatId(state.identity.id)} · ${serverLabel()[0]}` },
      collapsed ? [h('span', { class: `status-dot ${state.server.state}` }), lockButton(), iconButton('log-out', t('auth.logout'), signOut)] : [
        h('div', { class: 'foot-row' }, h('span', { class: 'mono' }, formatId(state.identity.id)), copyIdButton(state.identity.id)),
        serverBadge(),
        getAccount().user && h('div', { class: 'account-row', title: getAccount().user.email },
          icon('circle-user-round', 20),
          h('div', { class: 'grow' }, h('strong', { class: 'truncate' }, getAccount().user.name), h('small', { class: 'truncate' }, getAccount().user.email)),
          lockButton(),
          iconButton('log-out', t('auth.logout'), signOut)),
      ]));
}

async function signOut() {
  const active = state.session.state !== 'idle';
  if (active && !(await confirmDialog({ title: t('auth.logout'), text: t('auth.logoutActive'), confirm: t('auth.logout') }))) return;
  try {
    await logout();
    await go('login');
  } catch (err) { toast(err.message, 'error'); }
}

function syncSessionView() {
  const s = state.session;
  if (s.state === 'idle') {
    if (sessionView) {
      sessionView.destroy();
      sessionView = null;
      if (state.window.fullscreen) api.window.action('fullscreen');
    }
    return;
  }
  // Outgoing sessions live in their own window.
  if (s.role === 'viewer') return;
  if (!sessionView || sessionView.requestId !== s.requestId) {
    sessionView?.destroy();
    sessionView = new SessionView(s);
    sessionView.requestId = s.requestId;
  }
}

function settingsEditing() {
  const el = document.activeElement;
  return el && content.contains(el) && el.tagName === 'INPUT' && el.type !== 'checkbox';
}

function renderContent(keys, force = false) {
  const route = ROUTES.find((r) => r.id === state.route) || ROUTES[0];
  const changed = currentRoute !== route.id;
  syncSessionView();
  const inSession = route.id === 'remote' && sessionView;
  content.classList.toggle('no-pad', Boolean(inSession));
  if (inSession) {
    if (changed || sessionView.el.parentNode !== content) mount(content, sessionView.el);
    if (keys.length === 1 && keys[0] === 'transfers') sessionView.refreshTransfers();
    else sessionView.update();
    currentRoute = route.id;
    return;
  }
  const needed = route.needs ? route.needs(keys) : route.deps.some((d) => keys.includes(d));
  if (!force && !changed && !needed && content.firstChild?.classList.contains('view')) return;
  if (!force && !changed && route.id === 'settings' && !keys.includes('settings') && settingsEditing()) return;

  const scroll = content.scrollTop;
  const focusKey = document.activeElement?.dataset?.focusKey;
  const caret = focusKey ? document.activeElement.selectionStart : 0;
  const view = route.render();
  if (changed || force) view.classList.add('enter');
  mount(content, view);
  content.scrollTop = changed ? 0 : scroll;
  if (!changed && focusKey) {
    const el = content.querySelector(`[data-focus-key="${focusKey}"]`);
    if (el) {
      el.focus();
      try { el.setSelectionRange(caret, caret); } catch { /* unsupported */ }
    }
  }
  currentRoute = route.id;
}

function applyLockState() {
  const locked = Boolean(state.settings.pin?.locked);
  if (locked === isLocked()) return false;
  if (locked) {
    resetDialogs();
    closeModals();
    mount(document.getElementById('toasts'));
    syncSessionView();
    showLock();
    renderTitle();
  } else {
    hideLock();
    renderSidebar();
    renderTitle();
    renderContent([], true);
    syncDialogs();
  }
  return true;
}

async function switchLanguage(code) {
  await setLanguage(code);
  if (state.settings.language !== language()) return switchLanguage(state.settings.language);
  renderWindowControls();
  syncUpdates();
  if (currentView() === 'dashboard') {
    hideLock();
    resetDialogs();
    if (applyLockState()) return;
    renderSidebar();
    renderTitle();
    renderContent(['settings', 'language']);
    syncDialogs();
  } else if (currentView() && currentView() !== 'setup') {
    go(currentView(), { force: true });
  }
}

subscribe((keys) => {
  if (keys.includes('update')) syncUpdates();
  if (keys.includes('window')) {
    app.classList.toggle('fullscreen', state.window.fullscreen);
    renderWindowControls();
  }
  if (keys.includes('settings')) {
    applyTheme(state.settings.theme);
    if (state.settings.language !== language()) {
      if (currentView() !== 'setup') switchLanguage(state.settings.language);
      return;
    }
    if (currentView() === 'dashboard' && applyLockState()) return;
  }
  if (currentView() !== 'dashboard') return;
  if (isLocked()) {
    syncSessionView();
    if (keys.includes('session')) renderTitle();
    return;
  }
  if (state.route !== 'remote' && sessionView && keys.includes('rtcTick')) sessionView.update();
  renderContent(keys);
  if (['route', 'server', 'session', 'transfers', 'chatTick', 'settings', 'devices'].some((k) => keys.includes(k))) {
    renderSidebar();
    renderTitle();
  }
});

const HANDLERS = {
  auth: (account) => {
    setAccount(account);
    if (!account.authenticated && currentView() === 'dashboard') go('login');
  },
  theme: (resolved) => { if (state.settings.theme === 'system') applyTheme(resolved); },
  server: (server) => set({ server }),
  shortcut: (endShortcut) => set({ info: { ...state.info, endShortcut } }),
  settings: (settings) => {
    // The wizard applies appearance changes optimistically; late echoes must not revert them.
    if (currentView() === 'setup' && settings.onboarding === 'setup') {
      set({ settings: { ...settings, theme: state.settings.theme, language: state.settings.language } });
      return;
    }
    set({ settings });
  },
  devices: (devices) => set({ devices }),
  history: (history) => set({ history }),
  transfers: (transfers) => set({ transfers }),
  transferRecords: (transferRecords) => set({ transferRecords }),
  session: (session) => {
    if (session.state === 'idle') stopRtc();
    set({ session });
    if (currentView() !== 'dashboard' || isLocked()) return syncSessionView();
    syncDialogs();
  },
  rtc: (config) => { if (config.role === 'host') startRtc(config); },
  link: (link) => set({ link }),
  signal: (payload) => rtc.peer?.handleSignal(payload),
  ice: (servers) => rtc.peer?.updateIce(servers),
  sources: (sources) => showSourcePicker(sources),
  notice: ({ message, tone }) => { if (!isLocked()) toast(message, tone); },
  mismatch: ({ id }) => !isLocked() && toast(t('devices.mismatchToast', { id: formatId(id) }), 'error', {
    action: { label: t('devices.review'), run: () => attempt(() => api.devices.forgetKey(id)) },
  }),
  ended: ({ reason, outcome }) => {
    stopRtc();
    set({ link: null, rtcTick: Date.now() });
    if (getAccount().authenticated && reason !== '@reason.signedOut' && !isLocked()) toast(reason, outcome === 'failed' ? 'error' : outcome === 'rejected' ? 'warning' : 'info');
  },
  window: (patch) => set({ window: { ...state.window, ...patch } }),
  update: (update) => set({ update }),
  controlAsk: (request) => showControlRequest(request),
  chime: (kind) => chime(kind),
  openPanel: (mode) => { if (currentView() === 'dashboard' && !isLocked()) openPanel(mode); },
};

rtc.onIncoming = (event) => {
  const peer = state.session.peer;
  if (!peer) return;
  handleIncoming(event, { api, state, peerName: deviceName(state, peer.id, peer.name), open: (mode) => { openPanel(mode); renderSidebar(); renderTitle(); } });
};
window.addEventListener('focus', () => {
  if (sessionView && rtc.unread && currentView() === 'dashboard' && !isLocked() && state.route === 'remote') {
    sessionView.update();
    renderSidebar();
    renderTitle();
  }
});

async function boot() {
  const queue = [];
  let ready = false;
  api.onEvent(({ type, data }) => {
    if (!HANDLERS[type]) return;
    if (ready) HANDLERS[type](data); else queue.push([type, data]);
  });
  const init = await api.init();
  Object.assign(state, {
    info: init.info, identity: init.identity, settings: init.settings, server: init.server, session: init.session,
    devices: init.devices, history: init.history, transfers: init.transfers.active, transferRecords: init.transfers.records, input: init.input, update: init.update || { status: 'idle' },
  });
  document.documentElement.dataset.platform = init.info.platform;
  if (init.info.profile) document.title = `MatuView (${init.info.profile})`;
  applyTheme(state.settings.theme);
  await initI18n(state.settings.language);
  renderWindowControls();
  configureNavigation({
    onDashboard: () => {
      Object.assign(state, { route: 'home', settingsTab: 'account', accountDevices: null, diagnostics: null, draftId: '' });
      currentRoute = null;
      if (applyLockState()) return;
      renderSidebar();
      renderTitle();
      renderContent([], true);
      syncDialogs();
    },
    onLeaveDashboard: () => {
      hideLock();
      resetDialogs();
      closeModals();
      mount(document.getElementById('toasts'));
      mount(document.getElementById('titlebar-session'));
    },
  });
  await go(initialView(await loadAccount()));
  syncUpdates();
  ready = true;
  for (const [type, data] of queue) HANDLERS[type](data);
}

window.addEventListener('resize', (() => {
  let narrow = window.innerWidth < 960;
  return () => {
    const now = window.innerWidth < 960;
    if (now !== narrow && currentView() === 'dashboard') { collapsed = now; renderSidebar(); }
    narrow = now;
  };
})());

window.addEventListener('keydown', (e) => {
  if (document.getElementById('update-gate').hidden && currentView() === 'dashboard' && !isLocked() && (e.ctrlKey || e.metaKey) && /^[1-6]$/.test(e.key) && !document.querySelector('.overlay')) {
    e.preventDefault();
    navigate(ROUTES[Number(e.key) - 1].id);
  }
});

boot().catch((err) => {
  const host = document.getElementById('entry');
  host.hidden = false;
  document.querySelector('.shell').hidden = true;
  mount(host, h('div', { class: 'view load-error' }, h('p', {}, `${t('errors.startup')}: ${err.message}`)));
});

import { t, msg } from '../../modules/i18n.js';
import { h, icon, mount } from './dom.js';
import { api, state, set } from '../store.js';
import { formatBytes, formatDate } from '../format.js';
import { modal, button, attempt, progressBar, toast, confirmDialog } from './components.js';

let dialog = null;
let announced = null;
let gate = null;

const available = (u) => Boolean(u && u.status !== 'idle' && u.version);
const busy = (u) => u.status === 'downloading' || u.status === 'installing';

async function install() {
  const u = state.update;
  if (busy(u)) return;
  if (state.session.state !== 'idle' && !(await confirmDialog({ title: t('update.sessionTitle'), text: t('update.sessionText'), confirm: t('update.now') }))) return;
  const next = await attempt(() => api.update.install());
  if (next) set({ update: next });
}

function notes(u) {
  const lines = String(u.notes || '').split('\n').map((l) => l.replace(/^[-*•]\s*/, '').trim()).filter(Boolean);
  if (!lines.length) return h('p', { class: 'muted' }, t('update.defaultNotes'));
  return h('ul', { class: 'update-notes' }, lines.slice(0, 12).map((l) => h('li', {}, icon('check', 14), h('span', {}, l))));
}

function progress(u) {
  if (u.status === 'downloading') {
    const ratio = u.size ? (u.received || 0) / u.size : 0;
    return h('div', { class: 'update-progress', role: 'status' },
      h('div', { class: 'update-progress-head' }, h('span', {}, t('update.downloading')), h('span', { class: 'mono' }, `${Math.round(ratio * 100)}%`)),
      progressBar(ratio),
      h('small', { class: 'muted' }, t('files.progress', { done: formatBytes(u.received || 0), total: formatBytes(u.size) })));
  }
  if (u.status === 'installing') {
    return h('div', { class: 'update-progress', role: 'status' },
      h('div', { class: 'update-progress-head' }, h('span', { class: 'loading-line' }, icon('loader-circle', 16, 'spin'), t('update.installing'))),
      progressBar(1),
      h('small', { class: 'muted' }, t('update.restartHint')));
  }
  if (u.status === 'error') return h('div', { class: 'notice error', role: 'alert' }, icon('circle-alert', 16), h('span', {}, msg(u.error)));
  return null;
}

function body(u) {
  return h('div', { class: 'update-body' },
    h('div', { class: 'update-versions' },
      h('div', {}, h('small', { class: 'muted' }, t('update.current')), h('strong', { class: 'mono' }, u.current)),
      icon('arrow-right', 18),
      h('div', { class: 'next' }, h('small', {}, t('update.new')), h('strong', { class: 'mono' }, u.version)),
      h('span', { class: 'grow' }),
      h('div', { class: 'update-meta' }, h('small', { class: 'muted' }, formatBytes(u.size || 0)), u.publishedAt && h('small', { class: 'muted' }, formatDate(u.publishedAt)))),
    h('div', { class: 'update-whatsnew' }, h('h3', {}, t('update.whatsNew')), notes(u)),
    progress(u));
}

function installButton(u) {
  return button(t(u.status === 'error' ? 'common.retry' : 'update.now'), {
    variant: 'primary', iconName: busy(u) ? 'loader-circle' : 'download', disabled: busy(u), onClick: install,
  });
}

export function openUpdate() {
  const u = state.update;
  if (!available(u) || u.mandatory) return;
  if (dialog?.m.el.isConnected) return;
  const content = h('div', {});
  const actions = h('div', { class: 'update-actions' });
  const close = () => { dialog?.m.close(); dialog = null; };
  const m = modal({
    title: t('update.title'), iconName: 'sparkles', wide: true,
    body: [content, actions],
    onDismiss: () => { dialog = null; },
  });
  m.el.classList.add('update-modal');
  dialog = { m, content, actions, close };
  renderDialog();
}

function renderDialog() {
  if (!dialog) return;
  if (!dialog.m.el.isConnected) { dialog = null; return; }
  const u = state.update;
  if (!available(u) || u.mandatory) return dialog.close();
  mount(dialog.content, body(u));
  mount(dialog.actions,
    button(t(busy(u) ? 'update.hide' : 'update.later'), { variant: 'ghost', onClick: dialog.close }),
    installButton(u));
  return undefined;
}

function renderGate() {
  const u = state.update;
  const host = document.getElementById('update-gate');
  const app = document.getElementById('app');
  const on = available(u) && u.mandatory;
  host.hidden = !on;
  app.classList.toggle('updating', on);
  for (const el of app.querySelectorAll(':scope > .shell, :scope > .entry, :scope > .lock-screen')) el.inert = on;
  if (!on) {
    if (gate) mount(host);
    gate = null;
    return;
  }
  if (!gate) {
    gate = h('div', { class: 'update-card', role: 'alertdialog', 'aria-modal': 'true' });
    mount(host, gate);
  }
  mount(gate,
    h('div', { class: 'update-logo' }, h('img', { src: 'assets/logo.svg', alt: '', width: 56, height: 56 })),
    h('h1', {}, t('update.requiredTitle')),
    h('p', { class: 'muted' }, t('update.requiredText')),
    body(u),
    h('div', { class: 'update-actions' },
      !busy(u) && button(t('update.quit'), { variant: 'ghost', onClick: () => api.window.action('close') }),
      installButton(u)));
}

function renderButton() {
  const u = state.update;
  const host = document.getElementById('titlebar-update');
  if (!available(u) || u.mandatory) return mount(host);
  const label = u.status === 'downloading' ? t('update.percent', { percent: Math.round(((u.received || 0) / (u.size || 1)) * 100) })
    : u.status === 'installing' ? t('update.installing') : t('update.button');
  return mount(host, h('button', { type: 'button', class: `update-btn${busy(u) ? ' busy' : ''}`, title: t('update.available', { version: u.version }), onClick: openUpdate },
    icon(busy(u) ? 'loader-circle' : 'circle-arrow-up', 15, busy(u) ? 'spin' : ''), h('span', {}, label)));
}

export function syncUpdates() {
  const u = state.update;
  if (!u) return;
  renderButton();
  renderGate();
  renderDialog();
  if (available(u) && !u.mandatory && announced !== u.version && u.status === 'available') {
    announced = u.version;
    // An ongoing remote session is not interrupted; the header button stays available.
    if (state.session.state === 'idle' && !state.settings.pin?.locked) openUpdate();
  }
}

export async function checkUpdates() {
  const next = await attempt(() => api.update.check());
  if (!next) return;
  set({ update: next });
  if (available(next)) openUpdate();
  else toast(t(next.enabled ? 'update.latest' : 'update.unsupported'), next.enabled ? 'success' : 'info');
}

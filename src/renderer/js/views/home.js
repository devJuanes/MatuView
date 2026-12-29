import { t } from '../../modules/i18n.js';
import { h, icon } from '../ui/dom.js';
import { api, state, navigate } from '../store.js';
import { formatId, formatDate, deviceName, platformName } from '../format.js';
import { button, iconButton, emptyState, attempt } from '../ui/components.js';
import { connectForm, connectTo, canConnect, copyIdButton, serverBadge, saveDevice } from '../ui/connection.js';

export function recentDevices() {
  const seen = new Map();
  for (const entry of state.history) {
    if (seen.has(entry.peerId) || !entry.peerName) continue;
    seen.set(entry.peerId, entry);
  }
  return [...seen.values()];
}

function deviceCard(entry) {
  const saved = state.devices.some((d) => d.id === entry.peerId);
  return h('article', { class: 'device-card' },
    h('div', { class: 'device-top' },
      h('div', { class: 'avatar' }, icon('monitor', 20)),
      h('div', { class: 'grow' },
        h('strong', { class: 'truncate' }, deviceName(state, entry.peerId, entry.peerName)),
        h('span', { class: 'mono muted' }, formatId(entry.peerId))),
      !saved && iconButton('plus', t('devices.saveThis'), () => saveDevice(entry.peerId))),
    h('div', { class: 'device-meta' },
      h('span', {}, platformName(entry.platform)),
      h('span', {}, formatDate(entry.startedAt))),
    button(t('common.connect'), { size: 'sm', disabled: !canConnect(), onClick: () => connectTo(entry.peerId) }));
}

export function renderHome() {
  const recent = recentDevices().slice(0, 6);
  return h('div', { class: 'view' },
    h('section', { class: 'hero' },
      h('div', { class: 'hero-head' },
        h('div', {},
          h('h1', {}, t('home.title')),
          h('p', {}, t('home.subtitle'))),
        serverBadge()),
      h('div', { class: 'hero-grid' },
        h('div', { class: 'hero-block' },
          h('div', { class: 'eyebrow' }, icon('laptop', 14), t('home.myId')),
          h('div', { class: 'my-id' },
            h('span', { class: 'mono', id: 'my-id' }, formatId(state.identity.id)),
            copyIdButton(state.identity.id)),
          h('div', { class: 'hero-foot' },
            h('span', { class: 'muted truncate' }, state.settings.deviceName),
            button(state.server.state === 'online' ? t('server.disconnect') : t('server.connect'), {
              size: 'sm', variant: 'ghost',
              onClick: () => attempt(() => api.server.connect(state.server.state !== 'online')),
              disabled: state.server.state === 'connecting',
              title: t('server.toggleHint'),
            }))),
        h('div', { class: 'hero-block' },
          h('div', { class: 'eyebrow' }, icon('monitor-play', 14), t('home.remote')),
          connectForm()))),
    h('section', {},
      h('div', { class: 'section-head' },
        h('h2', {}, t('home.recent')),
        recent.length > 0 && h('button', { class: 'link', type: 'button', onClick: () => navigate('history') }, t('home.viewHistory'))),
      recent.length
        ? h('div', { class: 'card-grid' }, recent.map(deviceCard))
        : h('div', { class: 'panel' }, emptyState('clock', t('home.emptyTitle'),
          t('home.emptyText')))));
}

import { t } from '../../modules/i18n.js';
import { h, icon } from '../ui/dom.js';
import { state } from '../store.js';
import { formatId, deviceName } from '../format.js';
import { pageHeader, button, emptyState } from '../ui/components.js';
import { connectForm, connectTo, canConnect, serverBadge } from '../ui/connection.js';
import { recentDevices } from './home.js';

const STEPS = [['shield-check', 'request'], ['lock', 'encrypted'], ['keyboard', 'control']];

export function renderRemote() {
  const saved = state.devices.slice(0, 5).map((d) => ({ id: d.id, name: d.name, online: d.online }));
  const extra = recentDevices().filter((e) => !saved.some((d) => d.id === e.peerId)).slice(0, 5 - saved.length).map((e) => ({ id: e.peerId, name: e.peerName, online: null }));
  const quick = [...saved, ...extra];
  return h('div', { class: 'view' },
    pageHeader(t('nav.remote'), t('remote.subtitle'), serverBadge()),
    h('section', { class: 'panel remote-connect' },
      h('div', { class: 'eyebrow' }, icon('monitor-play', 14), t('remote.new')),
      connectForm()),
    h('div', { class: 'split' },
      h('section', {},
        h('div', { class: 'section-head' }, h('h2', {}, t('remote.quick'))),
        quick.length
          ? h('div', { class: 'panel list' }, quick.map((d) => h('div', { class: 'list-row' },
            h('div', { class: 'avatar small' }, icon('monitor', 16)),
            h('div', { class: 'grow' }, h('strong', { class: 'truncate' }, deviceName(state, d.id, d.name)), h('div', { class: 'row-sub mono' }, formatId(d.id))),
            d.online && h('span', { class: 'presence', title: t('server.state.online') }),
            button(t('common.connect'), { size: 'sm', disabled: !canConnect() || d.online === false, onClick: () => connectTo(d.id) }))))
          : h('div', { class: 'panel' }, emptyState('monitor', t('remote.emptyTitle'), t('remote.emptyText')))),
      h('section', {},
        h('div', { class: 'section-head' }, h('h2', {}, t('remote.how'))),
        h('ol', { class: 'panel steps' }, STEPS.map(([name, key]) => h('li', {},
          h('div', { class: 'avatar small' }, icon(name, 16)), h('div', {}, h('strong', {}, t(`remote.step.${key}`)), h('p', { class: 'muted small' }, t(`remote.step.${key}Text`)))))))));
}

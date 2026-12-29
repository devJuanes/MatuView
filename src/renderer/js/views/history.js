import { t, msg } from '../../modules/i18n.js';
import { h, icon, mount } from '../ui/dom.js';
import { api, state } from '../store.js';
import { formatId, formatDate, formatDuration, deviceName } from '../format.js';
import { button, iconButton, pageHeader, emptyState, badge, select, attempt, confirmDialog } from '../ui/components.js';
import { connectTo, canConnect, saveDevice } from '../ui/connection.js';

const OUTCOME = { completed: 'success', ended: 'neutral', rejected: 'warning', cancelled: 'neutral', failed: 'danger' };
const filters = { q: '', direction: 'all' };

function row(entry) {
  const outgoing = entry.direction === 'outgoing';
  const saved = state.devices.some((d) => d.id === entry.peerId);
  const outcome = OUTCOME[entry.outcome] ? entry.outcome : 'ended';
  return h('div', { class: 'list-row' },
    h('div', { class: `avatar ${outgoing ? 'out' : 'in'}`, title: t(outgoing ? 'history.outgoing' : 'history.incoming') }, icon(outgoing ? 'arrow-up-right' : 'arrow-down-left', 18)),
    h('div', { class: 'grow' },
      h('div', { class: 'row-title' }, h('strong', { class: 'truncate' }, deviceName(state, entry.peerId, entry.peerName)), badge(t(`history.outcome.${outcome}`), OUTCOME[outcome]), entry.control && badge(t('history.withControl'), 'primary'), entry.unattended && badge(t('history.unattended'), 'neutral')),
      h('div', { class: 'row-sub' },
        h('span', { class: 'mono' }, formatId(entry.peerId)),
        h('span', {}, t(outgoing ? 'history.outgoing' : 'history.incoming')),
        entry.reason && entry.outcome !== 'completed' && h('span', { class: 'truncate' }, msg(entry.reason)))),
    h('div', { class: 'col-meta' }, h('span', {}, formatDate(entry.startedAt)), entry.duration > 0 && h('small', { class: 'muted mono' }, formatDuration(entry.duration))),
    h('div', { class: 'row-actions' },
      iconButton('monitor-play', t('common.connect'), () => connectTo(entry.peerId), { disabled: !canConnect() }),
      !saved && entry.peerName && iconButton('plus', t('devices.saveThis'), () => saveDevice(entry.peerId)),
      iconButton('x', t('history.remove'), () => attempt(() => api.history.remove(entry.id)))));
}

export function renderHistory() {
  const clear = state.history.length > 0 && button(t('history.clear'), {
    iconName: 'trash-2',
    onClick: async () => {
      if (await confirmDialog({ title: t('history.clear'), text: t('history.clearText'), confirm: t('common.clear'), danger: true })) {
        attempt(() => api.history.clear(), t('history.cleared'));
      }
    },
  });
  const refresh = button(t('common.refresh'), { iconName: 'refresh-cw', disabled: state.server.state !== 'online', onClick: () => attempt(() => api.history.refresh()) });
  const header = pageHeader(t('nav.history'), t('history.subtitle'), [refresh, clear]);
  if (!state.history.length) {
    return h('div', { class: 'view' }, header, h('div', { class: 'panel' }, emptyState('history', t('history.emptyTitle'), t('history.emptyText'))));
  }
  const list = h('div', { class: 'panel list' });
  const draw = () => {
    const q = filters.q.trim().toLowerCase();
    const qDigits = q.replace(/\s/g, '');
    const items = state.history.filter((e) => (filters.direction === 'all' || e.direction === filters.direction) &&
      (!q || deviceName(state, e.peerId, e.peerName).toLowerCase().includes(q) || e.peerId.includes(qDigits)));
    mount(list, items.length ? items.map(row) : emptyState('search', t('history.noResults'), t('history.noResultsText')));
  };
  draw();
  return h('div', { class: 'view' }, header,
    h('div', { class: 'toolbar' },
      h('label', { class: 'search' }, icon('search', 16), h('input', {
        class: 'input', type: 'search', placeholder: t('history.search'), value: filters.q, dataset: { focusKey: 'history-q' },
        onInput: (e) => { filters.q = e.target.value; draw(); },
      })),
      select([['all', t('history.all')], ['outgoing', t('history.outgoingAll')], ['incoming', t('history.incomingAll')]], filters.direction, (v) => { filters.direction = v; draw(); })),
    list);
}

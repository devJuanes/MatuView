import { t, msg } from '../../modules/i18n.js';
import { h, icon } from '../ui/dom.js';
import { api, state, navigate } from '../store.js';
import { formatBytes, formatDate, deviceName } from '../format.js';
import { button, iconButton, pageHeader, emptyState, badge, progressBar, attempt, confirmDialog } from '../ui/components.js';
import { rtc } from '../rtc/controller.js';

const STATUS = { waiting: 'warning', pending: 'warning', active: 'primary', verifying: 'primary', done: 'success', failed: 'danger', cancelled: 'neutral', rejected: 'warning' };
const statusLabel = (s) => t(`files.status.${STATUS[s] ? s : 'failed'}`);
const statusBadge = (s) => badge(statusLabel(s), STATUS[s] || 'danger');
const direction = (tr) => t(tr.direction === 'send' ? 'files.to' : 'files.from', { name: deviceName(state, tr.peerId, tr.peerName) });

const forwarded = {
  sendFile: () => attempt(() => api.files.remote({ action: 'send' })),
  respond: (id, accept) => attempt(() => api.files.remote({ action: accept ? 'accept' : 'reject', id })),
  cancel: (id) => attempt(() => api.files.remote({ action: 'cancel', id })),
};
const fileChannel = () => rtc.files || (state.session.role === 'viewer' && state.session.sessionId && api.files.remote ? forwarded : null);

export function transferActions(tr) {
  const files = fileChannel();
  if (!files) return [];
  if (tr.status === 'pending') {
    return [
      button(t('common.reject'), { size: 'sm', onClick: () => files.respond(tr.id, false) }),
      button(t('common.accept'), { size: 'sm', variant: 'primary', iconName: 'download', onClick: () => files.respond(tr.id, true) }),
    ];
  }
  return [iconButton('x', t('files.cancel'), () => files.cancel(tr.id))];
}

export function activeTransfer(tr, compact = false) {
  const ratio = tr.size ? tr.bytes / tr.size : tr.status === 'verifying' ? 1 : 0;
  const sending = tr.direction === 'send';
  return h('div', { class: compact ? 'transfer compact' : 'list-row transfer' },
    h('div', { class: 'avatar' }, icon(sending ? 'upload' : 'download', 18)),
    h('div', { class: 'grow' },
      h('div', { class: 'row-title' }, h('strong', { class: 'truncate' }, tr.name), !compact && statusBadge(tr.status)),
      (tr.status === 'active' || tr.status === 'verifying') && progressBar(ratio),
      h('div', { class: 'row-sub' }, compact && h('span', {}, statusLabel(tr.status)),
        h('span', {}, tr.status === 'active' || tr.status === 'verifying' ? t('files.progress', { done: formatBytes(tr.bytes), total: formatBytes(tr.size) }) : formatBytes(tr.size)),
        !compact && h('span', {}, direction(tr))),
      compact && tr.status === 'pending' && h('div', { class: 'actions-row' }, transferActions(tr))),
    (!compact || tr.status !== 'pending') && h('div', { class: 'row-actions' }, transferActions(tr)));
}

function recordRow(tr) {
  const sending = tr.direction === 'send';
  return h('div', { class: 'list-row' },
    h('div', { class: `avatar ${sending ? 'out' : 'in'}` }, icon(sending ? 'upload' : 'download', 18)),
    h('div', { class: 'grow' },
      h('div', { class: 'row-title' }, h('strong', { class: 'truncate' }, tr.name), statusBadge(tr.status)),
      h('div', { class: 'row-sub' }, h('span', {}, formatBytes(tr.size)),
        h('span', {}, direction(tr)),
        tr.error && h('span', { class: 'truncate' }, msg(tr.error)))),
    h('div', { class: 'col-meta' }, formatDate(tr.endedAt || tr.startedAt)),
    h('div', { class: 'row-actions' }, tr.path && tr.status === 'done' && iconButton('folder-open', t('files.reveal'), () => attempt(() => api.files.reveal(tr.id)))));
}

export function renderTransfers() {
  const connected = state.session.state === 'connected';
  const busy = state.transfers.some((x) => x.direction === 'send');
  const peer = state.session.peer;
  return h('div', { class: 'view' },
    pageHeader(t('nav.transfers'), t('files.subtitle'), [
      button(t('files.openFolder'), { iconName: 'folder-open', onClick: () => attempt(() => api.files.openFolder()) }),
      connected && button(t('files.send'), { variant: 'primary', iconName: 'upload', disabled: busy, onClick: () => fileChannel()?.sendFile() }),
    ]),
    connected
      ? h('div', { class: 'notice' }, icon('lock', 16), h('span', {}, t('files.active', { name: deviceName(state, peer.id, peer.name) })))
      : h('div', { class: 'panel' }, emptyState('folder-sync', t('files.emptyTitle'), t('files.emptyText'),
        button(t(state.session.state === 'idle' ? 'files.goRemote' : 'files.viewSession'), { iconName: 'monitor-play', onClick: () => (state.session.role === 'viewer' && state.session.peer ? attempt(() => api.session.focusRemote()) : navigate('remote')) }))),
    state.transfers.length > 0 && h('section', {},
      h('div', { class: 'section-head' }, h('h2', {}, t('files.inProgress'))),
      h('div', { class: 'panel list' }, state.transfers.map((x) => activeTransfer(x)))),
    h('section', {},
      h('div', { class: 'section-head' }, h('h2', {}, t('files.records')),
        state.transferRecords.length > 0 && h('button', {
          class: 'link', type: 'button', onClick: async () => {
            if (await confirmDialog({ title: t('files.clear'), text: t('files.clearText'), confirm: t('common.clear'), danger: true })) attempt(() => api.files.clear());
          },
        }, t('files.clear'))),
      state.transferRecords.length
        ? h('div', { class: 'panel list' }, state.transferRecords.map(recordRow))
        : h('div', { class: 'panel pad muted small' }, t('files.noRecords'))));
}

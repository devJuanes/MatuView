import { t, msg } from '../../modules/i18n.js';
import { h, icon, mount } from '../ui/dom.js';
import { api, state, navigate } from '../store.js';
import { formatBytes, formatDate, deviceName } from '../format.js';
import { button, iconButton, pageHeader, emptyState, badge, progressBar, attempt, confirmDialog, modal, input } from '../ui/components.js';
import { rtc } from '../rtc/controller.js';

const STATUS = { waiting: 'warning', pending: 'warning', active: 'primary', verifying: 'primary', done: 'success', failed: 'danger', cancelled: 'neutral', rejected: 'warning' };
const statusLabel = (s) => t(`files.status.${STATUS[s] ? s : 'failed'}`);
const statusBadge = (s) => badge(statusLabel(s), STATUS[s] || 'danger');
const direction = (tr) => t(tr.direction === 'send' ? 'files.to' : 'files.from', { name: deviceName(state, tr.peerId, tr.peerName) });

const TYPES = [
  ['image', 'image', ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'heic', 'ico']],
  ['pdf', 'file-text', ['pdf']],
  ['document', 'file-text', ['doc', 'docx', 'odt', 'rtf', 'txt', 'md']],
  ['sheet', 'file-spreadsheet', ['xls', 'xlsx', 'csv', 'ods']],
  ['slides', 'presentation', ['ppt', 'pptx', 'odp', 'key']],
  ['archive', 'file-archive', ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz']],
  ['video', 'file-video', ['mp4', 'mov', 'mkv', 'webm', 'avi', 'wmv']],
  ['audio', 'file-audio', ['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac']],
  ['code', 'file-code', ['js', 'ts', 'json', 'html', 'css', 'py', 'java', 'c', 'cpp', 'cs', 'php', 'go', 'rs', 'sql', 'xml', 'yml', 'yaml', 'sh']],
  ['app', 'package', ['exe', 'msi', 'deb', 'rpm', 'appimage', 'dmg', 'apk']],
];
const PREVIEW_IMAGE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp']);
const PREVIEW_TEXT = new Set(['txt', 'md', 'csv', 'json', 'log', 'xml', 'yml', 'yaml', 'ini']);
const OPENABLE = new Set([...PREVIEW_IMAGE, ...PREVIEW_TEXT, 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp',
  'mp3', 'wav', 'ogg', 'm4a', 'flac', 'mp4', 'webm', 'mkv', 'mov', 'avi', 'zip', '7z', 'rar', 'rtf']);

export function fileType(name) {
  const ext = /\.([a-z0-9]{1,10})$/i.exec(String(name || ''))?.[1].toLowerCase() || '';
  const [kind, iconName] = TYPES.find(([, , list]) => list.includes(ext)) || ['other', 'file'];
  return { ext, kind, iconName };
}

const typeLabel = (name) => {
  const { kind, ext } = fileType(name);
  return ext ? `${t(`files.type.${kind}`)} · ${ext.toUpperCase()}` : t(`files.type.${kind}`);
};

const thumbs = new Map();
function thumbnail(id) {
  if (!thumbs.has(id)) {
    if (thumbs.size > 200) thumbs.delete(thumbs.keys().next().value);
    thumbs.set(id, api.files.preview({ id }).catch(() => null));
  }
  return thumbs.get(id);
}

function fileIcon(tr, { local = false, large = false } = {}) {
  const { kind, iconName, ext } = fileType(tr.name);
  const box = h('div', { class: `file-thumb type-${kind}${large ? ' large' : ''}` }, icon(iconName, large ? 26 : 20),
    ext && h('span', { class: 'file-ext' }, ext.slice(0, 4).toUpperCase()));
  if (local && PREVIEW_IMAGE.has(ext) && api.files.preview) {
    thumbnail(tr.id).then((preview) => {
      if (preview?.kind === 'image') {
        box.classList.add('has-image');
        mount(box, h('img', { src: preview.url, alt: '', draggable: 'false' }));
      }
    });
  }
  return box;
}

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
  const moving = tr.status === 'active' || tr.status === 'verifying';
  return h('div', { class: `${compact ? 'transfer compact' : 'list-row transfer'}${tr.status === 'pending' ? ' awaiting' : ''}` },
    fileIcon(tr, { local: sending }),
    h('div', { class: 'grow' },
      h('div', { class: 'row-title' }, h('strong', { class: 'truncate', title: tr.name }, tr.name), !compact && statusBadge(tr.status)),
      h('div', { class: 'row-sub' },
        h('span', { class: 'file-dir' }, icon(sending ? 'arrow-up-right' : 'arrow-down-left', 13), direction(tr)),
        h('span', {}, typeLabel(tr.name))),
      moving && progressBar(ratio),
      h('div', { class: 'row-sub' }, compact && h('span', {}, statusLabel(tr.status)),
        h('span', {}, moving ? t('files.progress', { done: formatBytes(tr.bytes), total: formatBytes(tr.size) }) : formatBytes(tr.size)),
        moving && h('span', { class: 'mono' }, `${Math.round(ratio * 100)}%`)),
      compact && tr.status === 'pending' && h('div', { class: 'actions-row' }, transferActions(tr))),
    (!compact || tr.status !== 'pending') && h('div', { class: 'row-actions' }, transferActions(tr)));
}

async function openPreview(tr) {
  const { ext } = fileType(tr.name);
  const stage = h('div', { class: 'file-preview' }, icon('loader-circle', 24, 'spin'));
  const canOpen = OPENABLE.has(ext);
  const m = modal({
    title: tr.name, iconName: fileType(tr.name).iconName, wide: true,
    body: h('div', { class: 'stack' }, stage,
      h('div', { class: 'preview-meta' },
        h('span', {}, typeLabel(tr.name)), h('span', {}, formatBytes(tr.size)), h('span', {}, direction(tr)), h('span', {}, formatDate(tr.endedAt || tr.startedAt)))),
    actions: [
      button(t('files.reveal'), { iconName: 'folder-open', onClick: () => attempt(() => api.files.reveal(tr.id)) }),
      canOpen && button(t('files.open'), { variant: 'primary', iconName: 'external-link', onClick: () => { m.close(); attempt(() => api.files.open(tr.id)); } }),
    ].filter(Boolean),
  });
  const preview = await api.files.preview({ id: tr.id, large: true }).catch(() => null);
  if (preview?.kind === 'image') mount(stage, h('img', { src: preview.url, alt: tr.name }));
  else if (preview?.kind === 'text') mount(stage, h('pre', { class: 'selectable' }, preview.text + (preview.truncated ? '\n…' : '')));
  else mount(stage, h('div', { class: 'preview-empty' }, fileIcon(tr, { large: true }), h('p', { class: 'muted' }, t('files.noPreview'))));
}

function recordCard(tr) {
  const sending = tr.direction === 'send';
  const { ext } = fileType(tr.name);
  const available = Boolean(tr.path) && tr.status === 'done';
  const previewable = available && (PREVIEW_IMAGE.has(ext) || PREVIEW_TEXT.has(ext));
  const primary = available ? () => (previewable || !OPENABLE.has(ext) ? openPreview(tr) : attempt(() => api.files.open(tr.id))) : null;
  return h('article', { class: `file-card${available ? '' : ' muted-card'}` },
    h(available ? 'button' : 'div', { class: 'file-card-main', type: available ? 'button' : null, onClick: primary, title: tr.name },
      fileIcon(tr, { local: available, large: true }),
      h('div', { class: 'file-card-body' },
        h('strong', { class: 'truncate' }, tr.name),
        h('small', { class: 'muted truncate' }, `${typeLabel(tr.name)} · ${formatBytes(tr.size)}`),
        h('small', { class: 'file-dir muted' }, icon(sending ? 'arrow-up-right' : 'arrow-down-left', 13), h('span', { class: 'truncate' }, direction(tr))),
        tr.error && h('small', { class: 'danger-text truncate', title: msg(tr.error) }, msg(tr.error)))),
    h('footer', { class: 'file-card-foot' },
      tr.status === 'done' ? h('small', { class: 'muted' }, formatDate(tr.endedAt || tr.startedAt)) : statusBadge(tr.status),
      h('span', { class: 'grow' }),
      (previewable || (available && !OPENABLE.has(ext))) && iconButton('eye', t('files.preview'), () => openPreview(tr)),
      available && OPENABLE.has(ext) && iconButton('external-link', t('files.open'), () => attempt(() => api.files.open(tr.id))),
      available && iconButton('folder-open', t('files.reveal'), () => attempt(() => api.files.reveal(tr.id)))));
}

const filter = { direction: 'all', query: '' };

export function renderTransfers() {
  const connected = state.session.state === 'connected';
  const busy = state.transfers.some((x) => x.direction === 'send');
  const peer = state.session.peer;
  const grid = h('div', { class: 'file-grid' });
  const draw = () => {
    const q = filter.query.trim().toLowerCase();
    const list = state.transferRecords.filter((r) => (filter.direction === 'all' || r.direction === filter.direction)
      && (!q || r.name.toLowerCase().includes(q) || deviceName(state, r.peerId, r.peerName).toLowerCase().includes(q)));
    mount(grid, list.length ? list.map(recordCard) : h('p', { class: 'muted small file-none' }, t('files.noMatch')));
  };
  draw();
  const tabs = h('div', { class: 'segmented' }, [['all', 'files.filter.all'], ['receive', 'files.filter.receive'], ['send', 'files.filter.send']].map(([id, key]) =>
    h('button', { type: 'button', class: filter.direction === id ? 'active' : '', onClick: (e) => {
      filter.direction = id;
      for (const b of tabs.children) b.classList.toggle('active', b === e.currentTarget);
      draw();
    } }, t(key))));

  return h('div', { class: 'view' },
    pageHeader(t('nav.transfers'), t('files.subtitle'), [
      button(t('files.openFolder'), { iconName: 'folder-open', onClick: () => attempt(() => api.files.openFolder()) }),
    ]),
    connected
      ? h('div', { class: 'transfer-hero' },
        h('div', { class: 'transfer-hero-icon' }, icon('folder-sync', 22)),
        h('div', { class: 'grow' },
          h('strong', {}, t('files.active', { name: deviceName(state, peer.id, peer.name) })),
          h('p', { class: 'muted small' }, t(state.session.trusted ? 'files.activeTrusted' : 'files.activeHint'))),
        button(t('files.send'), { variant: 'primary', iconName: 'upload', disabled: busy, onClick: () => fileChannel()?.sendFile() }))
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
        ? [h('div', { class: 'file-toolbar' }, tabs,
          h('div', { class: 'search' }, icon('search', 16), input({
            value: filter.query, placeholder: t('files.search'), 'aria-label': t('files.search'), dataset: { focusKey: 'file-search' },
            onInput: (e) => { filter.query = e.target.value; draw(); },
          }))), grid]
        : h('div', { class: 'panel pad muted small' }, t('files.noRecords'))));
}

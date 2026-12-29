import { t } from '../../modules/i18n.js';
import { askPin } from '../ui/security.js';
import { h, icon } from '../ui/dom.js';
import { api, state, navigate } from '../store.js';
import { setTrust } from '../ui/trust.js';
import { formatId, deviceName, platformName, isValidId } from '../format.js';
import { button, iconButton, pageHeader, emptyState, badge, modal, field, input, attempt, confirmDialog, toast } from '../ui/components.js';
import { idInput, connectTo, canConnect, copyIdButton } from '../ui/connection.js';

export function openDeviceForm(device, presetId = '') {
  let id = device?.id || presetId;
  const idField = idInput({ value: id, onInput: (v) => { id = v; } });
  idField.disabled = Boolean(device);
  const alias = input({ value: device?.alias || '', maxlength: 48, placeholder: t('devices.aliasPlaceholder') });
  const submit = async (e) => {
    e?.preventDefault();
    if (!device && !isValidId(id)) return toast(t('errors.invalidId'), 'warning');
    try {
      const name = alias.value.trim();
      if (device) await api.devices.rename({ id, alias: name });
      else await api.devices.add({ id, alias: name });
      form.close();
      toast(t(device ? 'common.saved' : 'devices.added'), 'success');
    } catch (err) { toast(err.message, 'error'); }
  };
  const form = modal({
    title: t(device ? 'devices.edit' : 'devices.add'),
    iconName: 'laptop',
    body: h('form', { class: 'stack', id: 'device-form', onSubmit: submit },
      field(t('devices.id'), idField), field(t('devices.alias'), alias), h('button', { type: 'submit', hidden: true })),
    actions: [button(t('common.cancel'), { onClick: () => form.close() }), button(t('common.save'), { variant: 'primary', onClick: submit })],
  });
}

export function toggleAuthorization(d) {
  const next = !d.authorized;
  if (!next) return attempt(() => api.devices.authorize({ id: d.id, authorized: false }));
  return confirmDialog({ title: t('dialog.authorizeTitle', { name: deviceName(state, d.id) }), text: t('dialog.authorizeDetail'), confirm: t('devices.authorize') }).then((ok) => {
    if (!ok) return undefined;
    if (state.settings.pin?.configured) return askPin({ title: t('security.confirmWithPin'), run: (pin) => api.devices.authorize({ id: d.id, authorized: true, pin }) });
    return attempt(() => api.devices.authorize({ id: d.id, authorized: true }));
  });
}

function row(d) {
  const presence = state.server.state !== 'online' || d.online === null ? [t('devices.unknown'), 'neutral'] : d.online ? [t('server.state.online'), 'success'] : [t('server.state.offline'), 'neutral'];
  return h('article', { class: 'list-row device-row' },
    h('div', { class: `avatar${d.authorized ? ' trusted' : ''}` }, icon(d.authorized ? 'shield-check' : 'monitor', 20)),
    h('div', { class: 'grow' },
      h('div', { class: 'row-title' },
        h('strong', { class: 'truncate' }, deviceName(state, d.id)),
        badge(...presence, true),
        d.trusted ? badge(t('trust.badge'), 'success') : d.authorized && badge(t('devices.authorized'), 'primary')),
      h('div', { class: 'row-sub' },
        h('span', { class: 'mono' }, formatId(d.id)),
        d.platform && h('span', {}, platformName(d.platform)),
        !d.fingerprint && h('span', {}, t('devices.unlinked')))),
    h('div', { class: 'row-actions' },
      state.settings.accessPolicy === 'authorized' && !d.trusted && button(t(d.authorized ? 'devices.unauthorize' : 'devices.authorize'), {
        size: 'sm', iconName: d.authorized ? 'shield' : 'shield-check', disabled: !d.fingerprint,
        title: t(d.fingerprint ? 'devices.authorizeHint' : 'devices.firstConnect'),
        onClick: () => toggleAuthorization(d),
      }),
      iconButton(d.trusted ? 'shield-check' : 'shield', t(!d.fingerprint ? 'devices.firstConnect' : d.trusted ? 'trust.disable' : 'trust.enable'),
        () => setTrust(d, !d.trusted), { disabled: !d.fingerprint, variant: d.trusted ? 'active' : '' }),
      button(t('common.connect'), { size: 'sm', variant: 'primary', disabled: !canConnect() || d.online === false, onClick: () => connectTo(d.id) }),
      copyIdButton(d.id),
      iconButton('pencil', t('common.edit'), () => openDeviceForm(d)),
      iconButton('trash-2', t('common.delete'), async () => {
        if (await confirmDialog({ title: t('devices.deleteTitle'), text: t('devices.deleteText', { name: deviceName(state, d.id) }), confirm: t('common.delete'), danger: true })) {
          attempt(() => api.devices.remove(d.id), t('devices.deleted'));
        }
      }, { variant: 'danger' })));
}

export function renderDevices() {
  const list = state.devices;
  const policy = state.settings.accessPolicy === 'authorized';
  const note = policy ? 'devices.noteAuthorized' : 'devices.noteDefault';
  return h('div', { class: 'view' },
    pageHeader(t('nav.devices'), t('devices.subtitle'), [
      list.length > 0 && button(t('common.refresh'), { iconName: 'refresh-cw', disabled: state.server.state !== 'online', onClick: () => attempt(() => api.devices.refresh()) }),
      button(t('devices.add'), { variant: 'primary', iconName: 'plus', onClick: () => openDeviceForm() }),
    ]),
    list.length > 0 && h('div', { class: 'notice' }, icon('shield', 16),
      h('span', { class: 'grow' }, t(note)),
      button(t('trust.manage'), { size: 'sm', variant: 'ghost', onClick: () => navigate('settings', 'trust') })),
    list.length
      ? h('div', { class: 'panel list' }, list.map(row))
      : h('div', { class: 'panel' }, emptyState('laptop', t('devices.emptyTitle'), t('devices.emptyText'),
        button(t('devices.add'), { iconName: 'plus', onClick: () => openDeviceForm() }))));
}

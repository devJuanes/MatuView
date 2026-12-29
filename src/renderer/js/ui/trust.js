import { t } from '../../modules/i18n.js';
import { h, icon } from './dom.js';
import { api, state, set } from '../store.js';
import { deviceName } from '../format.js';
import { modal, button, attempt, toast } from './components.js';
import { askPin } from './security.js';

const PERKS = [['zap', 'trust.perk.connect'], ['mouse-pointer-2', 'trust.perk.control'], ['folder-sync', 'trust.perk.files']];

export function trustPerks() {
  return h('ul', { class: 'perk-list' }, PERKS.map(([name, key]) => h('li', {}, h('span', { class: 'perk-icon' }, icon(name, 16)), h('span', {}, t(key)))));
}

const reset = () => set({ devices: [...state.devices] });

export function setTrust(device, trusted) {
  const name = deviceName(state, device.id, device.name);
  if (!trusted) {
    return attempt(() => api.devices.trust({ id: device.id, trusted: false }), t('trust.disabled', { name }));
  }
  const done = () => toast(t('trust.enabled', { name }), 'success');
  const dialog = modal({
    title: t('trust.confirmTitle', { name }),
    iconName: 'shield-check',
    onDismiss: reset,
    body: h('div', { class: 'stack' },
      h('p', {}, t('trust.confirmText')),
      trustPerks(),
      h('p', { class: 'muted small' }, t('trust.confirmHint'))),
    actions: [
      button(t('common.cancel'), { onClick: () => { dialog.close(); reset(); } }),
      button(t('trust.enable'), { variant: 'primary', iconName: 'shield-check', onClick: async () => {
        dialog.close();
        if (state.settings.pin?.configured) {
          reset();
          askPin({ title: t('security.confirmWithPin'), text: t('security.confirmWithPinText'), run: (pin) => api.devices.trust({ id: device.id, trusted: true, pin }), onDone: done });
          return;
        }
        if (await attempt(() => api.devices.trust({ id: device.id, trusted: true }))) done();
        else reset();
      } }),
    ],
  });
  return dialog;
}

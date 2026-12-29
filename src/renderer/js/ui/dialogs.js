import { h, icon } from './dom.js';
import { t } from '../../modules/i18n.js';
import { api, state, navigate } from '../store.js';
import { formatId, platformName, deviceName } from '../format.js';
import { modal, button, attempt, badge } from './components.js';
import { pinInput, isPin } from './security.js';
import { setLoading } from '../../views/auth/form.js';

let incoming = null;
let picker = null;
let pendingSources = null;

export function resetDialogs() {
  incoming?.m.close();
  incoming = null;
  picker?.close();
  picker = null;
}

export function syncDialogs() {
  const s = state.session;
  if (s.state !== 'sharing') pendingSources = null;
  if (state.settings.pin?.locked) return resetDialogs();
  if (pendingSources && !picker) showSourcePicker(pendingSources);
  if (s.state === 'incoming' && incoming?.requestId !== s.requestId) {
    incoming?.m.close();
    const p = s.peer;
    const authorized = state.devices.find((d) => d.id === p.id && d.authorized && d.publicKey === p.publicKey);
    const close = () => { incoming?.m.close(); incoming = null; };
    const reject = () => { close(); attempt(() => api.session.reject()); };
    const pin = s.requiresPin && !s.keyMismatch ? pinInput({ label: t('incoming.pinLabel') }) : null;
    const accept = button(t('common.accept'), { variant: 'primary', iconName: 'check', onClick: () => submit() });
    const submit = async () => {
      if (accept.disabled) return;
      if (pin && !isPin(pin.value)) { pin.setError(t('errors.pinFormat')); return pin.input.focus(); }
      setLoading(accept, true);
      try {
        await api.session.accept(pin ? pin.value : null);
        close();
        navigate('remote');
      } catch (err) {
        setLoading(accept, false);
        if (pin) { pin.clear(); pin.setError(err.message); pin.input.focus(); }
        else { close(); attempt(() => Promise.reject(err)); }
      }
      return undefined;
    };
    const m = modal({
      title: t(s.keyMismatch ? 'incoming.mismatchTitle' : 'incoming.title'),
      iconName: s.keyMismatch ? 'shield-alert' : 'monitor-up',
      tone: s.keyMismatch ? 'danger' : 'info',
      dismissable: false,
      body: h('form', { class: 'stack', novalidate: true, onSubmit: (e) => { e.preventDefault(); if (!s.keyMismatch) submit(); } },
        h('p', {}, h('strong', {}, deviceName(state, p.id, p.name)), ' ', t('incoming.wants')),
        h('div', { class: 'peer-box' },
          h('div', { class: 'peer-line' }, h('span', { class: 'mono' }, formatId(p.id)), h('span', { class: 'muted' }, platformName(p.platform)),
            authorized ? badge(t('incoming.authorized'), 'success') : p.known ? badge(t('incoming.known'), 'primary') : badge(t('incoming.first'), 'neutral')),
          h('small', { class: 'muted' }, t('common.fingerprint')), h('code', { class: 'selectable' }, p.fingerprint)),
        s.keyMismatch
          ? h('p', { class: 'danger-text' }, t('incoming.mismatchText'))
          : h('p', { class: 'muted small' }, t('incoming.hint')),
        !s.keyMismatch && state.info.capabilities?.capture === 'portal' && h('p', { class: 'muted small' }, t('platform.capturePortal')),
        pin?.el,
        pin && h('button', { type: 'submit', hidden: true })),
      actions: [
        s.keyMismatch && button(t('incoming.forgetKey'), { variant: 'ghost', onClick: async () => {
          if (await attempt(() => api.devices.forgetKey(p.id))) reject();
        } }),
        button(t('common.reject'), { onClick: reject }),
        !s.keyMismatch && accept,
      ].filter(Boolean),
    });
    pin?.input.focus();
    incoming = { m, requestId: s.requestId };
  } else if (s.state !== 'incoming' && incoming) {
    incoming.m.close();
    incoming = null;
  }
  if (s.state !== 'sharing' && picker) {
    picker.close();
    picker = null;
  }
}

export function showSourcePicker(sources) {
  pendingSources = sources;
  if (state.settings.pin?.locked) return;
  picker?.close();
  const choose = (id) => {
    pendingSources = null;
    picker.close();
    picker = null;
    attempt(() => api.session.chooseSource(id));
  };
  picker = modal({
    title: t('session.chooseScreen'), iconName: 'monitor', dismissable: false, wide: true,
    body: h('div', { class: 'sources' }, sources.map((src) => h('button', { type: 'button', class: 'source', onClick: () => choose(src.id) },
      src.thumbnail ? h('img', { src: src.thumbnail, alt: '' }) : h('div', { class: 'source-ph' }, icon('monitor', 32)),
      h('span', {}, src.name)))),
    actions: [button(t('session.cancel'), { onClick: () => attempt(() => api.session.end()) })],
  });
}

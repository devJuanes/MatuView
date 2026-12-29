import { h, icon, mount } from '../../js/ui/dom.js';
import { api, state, subscribe } from '../../js/store.js';
import { button, attempt } from '../../js/ui/components.js';
import { pinInput, isPin } from '../../js/ui/security.js';
import { t } from '../../modules/i18n.js';
import { getAccount } from '../../modules/storage.js';
import { setLoading } from '../auth/form.js';

let active = false;
let unsubscribe = null;

export const isLocked = () => active;

export function showLock() {
  if (active) return;
  active = true;
  const host = document.getElementById('lock');
  const shell = document.querySelector('.shell');
  shell.hidden = true;
  shell.inert = true;
  host.hidden = false;

  const pin = pinInput();
  const submit = button(t('lock.unlock'), { variant: 'primary', size: 'lg', type: 'submit', iconName: 'lock-open' });
  submit.classList.add('block', 'entry-cta');
  const remote = h('div', { class: 'lock-remote' });
  const renderRemote = () => {
    const s = state.session;
    if (s.state === 'idle') return mount(remote);
    mount(remote, h('div', { class: 'form-alert alert-warning' }, icon('monitor-up', 16),
      h('span', {}, t(s.state === 'incoming' ? 'lock.incoming' : 'lock.sessionActive')),
      button(t(s.state === 'incoming' ? 'common.reject' : 'session.end'), {
        size: 'sm', onClick: () => attempt(() => (s.state === 'incoming' ? api.session.reject() : api.session.end())),
      })));
    return remote;
  };
  const user = getAccount().user;
  const form = h('form', { class: 'lock-form', novalidate: true }, pin.el, submit);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (submit.disabled) return;
    if (!isPin(pin.value)) { pin.setError(t('errors.pinFormat')); pin.input.focus(); return; }
    setLoading(submit, true);
    try {
      await api.security.unlock(pin.value);
    } catch (err) {
      setLoading(submit, false);
      pin.clear();
      pin.setError(err.message);
      form.classList.remove('shake');
      void form.offsetWidth;
      form.classList.add('shake');
      pin.input.focus();
    }
  });
  mount(host, h('section', { class: 'lock-card', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'lock-title' },
    h('div', { class: 'lock-logo' }, h('img', { src: 'assets/logo.svg', alt: 'MatuView', width: 56, height: 56 }), h('span', { class: 'lock-badge' }, icon('lock', 14))),
    h('h1', { id: 'lock-title' }, t('lock.title')),
    h('p', { class: 'muted' }, user ? t('lock.subtitleFor', { name: user.name }) : t('lock.subtitle')),
    remote, form,
    h('button', { type: 'button', class: 'link', onClick: () => attempt(() => api.security.resetPin()) }, t('lock.forgot'))));
  renderRemote();
  unsubscribe = subscribe((keys) => { if (keys.includes('session')) renderRemote(); });
  pin.input.focus();
}

export function hideLock() {
  if (!active) return;
  active = false;
  unsubscribe?.();
  unsubscribe = null;
  const host = document.getElementById('lock');
  const shell = document.querySelector('.shell');
  mount(host);
  host.hidden = true;
  shell.inert = false;
  shell.hidden = false;
}

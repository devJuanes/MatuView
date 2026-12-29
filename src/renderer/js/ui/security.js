import { h, icon, mount } from './dom.js';
import { t } from '../../modules/i18n.js';
import { api } from '../store.js';
import { modal, button } from './components.js';
import { setLoading, showAlert } from '../../views/auth/form.js';

export const isPin = (value) => /^\d{4,8}$/.test(value);

export function pinInput({ label = t('pin.label'), placeholder = t('pin.placeholder'), autofocus = false } = {}) {
  const id = `pin-${Math.random().toString(36).slice(2, 8)}`;
  const error = h('small', { class: 'field-error', id: `${id}-error` });
  let timer = null;
  const input = h('input', {
    id, class: 'input mono pin-input', type: 'password', inputmode: 'numeric', maxlength: 8, placeholder,
    autocomplete: 'off', autofocus, 'aria-describedby': `${id}-error`,
    onInput: () => { input.value = input.value.replace(/\D/g, '').slice(0, 8); setError(''); },
  });
  const toggle = h('button', { type: 'button', class: 'icon-btn entry-toggle', onClick: () => reveal(input.type === 'password') });
  function reveal(show) {
    clearTimeout(timer);
    input.type = show ? 'text' : 'password';
    const title = t(show ? 'pin.hide' : 'pin.show');
    toggle.title = title;
    toggle.setAttribute('aria-label', title);
    toggle.setAttribute('aria-pressed', String(show));
    mount(toggle, icon(show ? 'eye-off' : 'eye', 16));
    if (show) timer = setTimeout(() => reveal(false), 4000);
  }
  reveal(false);
  const el = h('div', { class: 'entry-field' },
    h('label', { for: id }, label),
    h('div', { class: 'entry-control has-toggle' }, h('span', { class: 'entry-lead' }, icon('key-round', 16)), input, toggle),
    error);
  function setError(message) {
    error.textContent = message;
    el.classList.toggle('invalid', Boolean(message));
    input.setAttribute('aria-invalid', String(Boolean(message)));
  }
  return { el, input, setError, get value() { return input.value; }, clear() { input.value = ''; reveal(false); } };
}

/** Two PIN fields validated for format and equality. */
export function newPinFields() {
  const first = pinInput({ label: t('pin.new') });
  const second = pinInput({ label: t('pin.confirm') });
  return {
    el: h('div', { class: 'pin-pair' }, first.el, second.el),
    focus: () => first.input.focus(),
    validate() {
      if (!isPin(first.value)) { first.setError(t('errors.pinFormat')); first.input.focus(); return null; }
      if (first.value !== second.value) { second.setError(t('pin.mismatch')); second.input.focus(); return null; }
      return first.value;
    },
    clear() { first.clear(); second.clear(); },
  };
}

function pinDialog({ title, text, fields, run, confirm, danger, onDone }) {
  const alert = h('div');
  const submit = button(confirm || t('common.confirm'), { variant: danger ? 'danger' : 'primary' });
  const form = h('form', { class: 'stack', novalidate: true },
    text && h('p', { class: 'muted' }, text), alert, fields.map((f) => f.el), h('button', { type: 'submit', hidden: true }));
  submit.addEventListener('click', () => form.requestSubmit());
  const dialog = modal({ title, iconName: 'key-round', body: form, actions: [button(t('common.cancel'), { onClick: () => dialog.close() }), submit] });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (submit.disabled) return;
    showAlert(alert);
    const args = [];
    for (const f of fields) {
      const value = f.validate ? f.validate() : isPin(f.value) ? f.value : null;
      if (!value) { if (!f.validate) { f.setError(t('errors.pinFormat')); f.input.focus(); } return; }
      args.push(value);
    }
    setLoading(submit, true);
    try {
      const result = await run(...args);
      dialog.close();
      onDone?.(result);
    } catch (err) {
      setLoading(submit, false);
      showAlert(alert, 'error', err.message);
      fields[0].clear();
    }
  });
  (fields[0].input || fields[0].el.querySelector('input'))?.focus();
  return dialog;
}

export function askPin({ title, text, run, confirm, danger, onDone }) {
  return pinDialog({ title, text, confirm, danger, run, onDone, fields: [pinInput({ label: t('pin.current') })] });
}

export function createPinDialog(onDone) {
  return pinDialog({ title: t('pin.setup'), text: t('pin.setupHint'), fields: [newPinFields()], confirm: t('pin.save'), run: (pin) => api.security.setPin(pin), onDone });
}

export function changePinDialog(onDone) {
  return pinDialog({
    title: t('pin.change'), fields: [pinInput({ label: t('pin.current') }), newPinFields()], confirm: t('pin.save'),
    run: (current, next) => api.security.changePin({ current, next }), onDone,
  });
}

import { t, msg } from '../../modules/i18n.js';
import { h, icon, mount } from '../../js/ui/dom.js';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export const rules = {
  name(value) {
    const v = value.trim();
    if (!v) return t('auth.valid.nameRequired');
    if (v.length < 2) return t('auth.valid.nameShort');
    return '';
  },
  email(value) {
    const v = value.trim();
    if (!v) return t('auth.valid.emailRequired');
    if (!EMAIL.test(v) || v.length > 254) return t('auth.valid.emailInvalid');
    return '';
  },
  password(value) {
    return value ? '' : t('auth.valid.passwordRequired');
  },
  newPassword(value) {
    if (!value) return t('auth.valid.passwordCreate');
    if (value.length < 8) return t('auth.valid.passwordShort');
    if (!/[a-zA-Z]/.test(value) || !/\d/.test(value)) return t('auth.valid.passwordMix');
    return '';
  },
};

export function passwordStrength(value) {
  if (!value) return { score: 0, label: '' };
  let score = 0;
  if (value.length >= 8) score++;
  if (/[a-z]/.test(value) && /[A-Z]/.test(value)) score++;
  if (/\d/.test(value) && /[a-zA-Z]/.test(value)) score++;
  if (/[^a-zA-Z0-9]/.test(value)) score++;
  if (value.length >= 14) score++;
  score = Math.max(1, Math.min(4, score));
  if (value.length < 8) score = 1;
  return { score, label: t(`auth.strength.${score}`) };
}

export function setLoading(button, loading, label) {
  if (loading) {
    if (button.dataset.loading) return;
    button.dataset.loading = '1';
    button._content = [...button.childNodes];
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.replaceChildren(icon('loader-circle', 16, 'spin'), h('span', {}, label || t('common.processing')));
  } else if (button.dataset.loading) {
    delete button.dataset.loading;
    button.disabled = false;
    button.removeAttribute('aria-busy');
    button.replaceChildren(...button._content);
  }
}

export function showAlert(host, tone, message) {
  if (!message) return mount(host);
  const name = { error: 'circle-alert', success: 'circle-check', warning: 'triangle-alert', info: 'info' }[tone];
  mount(host, h('div', { class: `form-alert alert-${tone}`, role: tone === 'error' ? 'alert' : 'status' }, icon(name, 16), h('span', {}, msg(message))));
}

export function bindPasswordToggles(root) {
  for (const toggle of root.querySelectorAll('[data-toggle-password]')) {
    const input = root.querySelector(`#${toggle.dataset.togglePassword}`);
    toggle.addEventListener('click', () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      const label = t(show ? 'auth.hidePassword' : 'auth.showPassword');
      toggle.setAttribute('aria-label', label);
      toggle.setAttribute('aria-pressed', String(show));
      toggle.title = label;
      toggle.replaceChildren(icon(show ? 'eye-off' : 'eye', 16));
      input.focus({ preventScroll: true });
    });
  }
}

/** validators: { fieldName: (value, form) => errorMessage } */
export function validateForm(form, validators) {
  const touched = new Set();
  const check = (name) => {
    const input = form.elements[name];
    const value = input.type === 'checkbox' ? input.checked : input.value;
    const error = validators[name](value, form);
    const field = input.closest('.entry-field');
    const out = field.querySelector('.field-error');
    field.classList.toggle('invalid', Boolean(error));
    field.classList.toggle('valid', !error && input.type !== 'checkbox' && Boolean(value));
    input.setAttribute('aria-invalid', String(Boolean(error)));
    if (out) out.textContent = error;
    return error;
  };
  for (const name of Object.keys(validators)) {
    const input = form.elements[name];
    input.addEventListener('blur', () => { if (input.value && input.type !== 'checkbox') { touched.add(name); check(name); } });
    input.addEventListener(input.type === 'checkbox' ? 'change' : 'input', () => { if (touched.has(name)) check(name); });
  }
  return {
    recheck(name) { if (touched.has(name)) check(name); },
    validate() {
      let first = null;
      for (const name of Object.keys(validators)) {
        touched.add(name);
        if (check(name) && !first) first = form.elements[name];
      }
      first?.focus();
      return !first;
    },
  };
}

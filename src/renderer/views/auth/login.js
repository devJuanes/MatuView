import { t } from '../../modules/i18n.js';
import { h } from '../../js/ui/dom.js';
import { modal, button, field, input, toast } from '../../js/ui/components.js';
import { login, resetPassword } from '../../modules/authentication.js';
import { getAccount } from '../../modules/storage.js';
import { rules, validateForm, bindPasswordToggles, setLoading, showAlert } from './form.js';

export const template = 'auth/login.html';

function openRecovery(prefill) {
  const email = input({ type: 'email', maxlength: 254, value: prefill, placeholder: t('auth.emailPlaceholder'), autocomplete: 'email' });
  const error = h('small', { class: 'field-error' });
  const status = h('div');
  const submit = button(t('recover.send'), { variant: 'primary' });
  const cancel = button(t('common.back'), { onClick: () => dialog.close() });
  const form = h('form', { class: 'stack', novalidate: true },
    h('p', { class: 'muted' }, t('recover.text')),
    status, h('div', { class: 'entry-field' }, field(t('auth.email'), email), error), h('button', { type: 'submit', hidden: true }));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const value = email.value.trim();
    const message = rules.email(value);
    error.textContent = message;
    email.setAttribute('aria-invalid', String(Boolean(message)));
    if (message) return email.focus();
    showAlert(status);
    setLoading(submit, true, t('recover.sending'));
    try {
      await resetPassword(value);
      setLoading(submit, false);
      submit.hidden = true;
      email.disabled = true;
      showAlert(status, 'success', t('recover.sent'));
    } catch (err) {
      setLoading(submit, false);
      showAlert(status, 'error', err.message);
    }
  });
  submit.addEventListener('click', () => form.requestSubmit());
  const dialog = modal({ title: t('recover.title'), iconName: 'key-round', body: form, actions: [cancel, submit] });
}

export function mount(root, { go, params }) {
  const account = getAccount();
  const form = root.querySelector('form');
  const alert = root.querySelector('.form-alert-host');
  const submit = form.querySelector('[type="submit"]');
  const { email, password, remember } = form.elements;

  email.value = params.email || account.lastEmail || '';
  remember.checked = account.canRemember;
  if (!account.canRemember) {
    remember.closest('.check').title = t('login.rememberUnavailable');
  }
  if (params.success) showAlert(alert, 'success', params.success);
  else if (account.notice) showAlert(alert, 'warning', account.notice);
  else if (!account.available) showAlert(alert, 'info', t('auth.error.unavailable'));

  bindPasswordToggles(root);
  const validator = validateForm(form, { email: rules.email, password: rules.password });

  root.querySelector('[data-action="register"]').addEventListener('click', () => go('register', { email: email.value.trim() }));
  root.querySelector('[data-action="recover"]').addEventListener('click', () => openRecovery(email.value.trim()));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (submit.disabled || !validator.validate()) return;
    showAlert(alert);
    setLoading(submit, true, t('login.submitting'));
    try {
      const result = await login({ email: email.value.trim(), password: password.value, remember: remember.checked });
      password.value = '';
      if (remember.checked && !result.remembered) toast(t('login.notRemembered'), 'warning');
      await go('dashboard');
    } catch (err) {
      setLoading(submit, false);
      showAlert(alert, 'error', err.message);
      password.select();
    }
  });

  (email.value ? password : email).focus({ preventScroll: true });
}

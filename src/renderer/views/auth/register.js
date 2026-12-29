import { t } from '../../modules/i18n.js';
import { h } from '../../js/ui/dom.js';
import { modal, button, toast } from '../../js/ui/components.js';
import { register } from '../../modules/authentication.js';
import { getAccount } from '../../modules/storage.js';
import { rules, validateForm, bindPasswordToggles, setLoading, showAlert, passwordStrength } from './form.js';

export const template = 'auth/register.html';

const TERMS = ['responsible', 'consent', 'account', 'data'].map((k) => [`terms.${k}`, `terms.${k}Text`]);

export function mount(root, { go, params }) {
  root.querySelector('[data-pitch-title]').textContent = t('register.pitchTitle');
  root.querySelector('[data-pitch-text]').textContent = t('register.pitchText');

  const form = root.querySelector('form');
  const alert = root.querySelector('.form-alert-host');
  const submit = form.querySelector('[type="submit"]');
  const f = form.elements;
  const strength = root.querySelector('#reg-strength');
  f.email.value = params.email || '';
  if (!getAccount().available) showAlert(alert, 'info', t('auth.error.unavailable'));

  bindPasswordToggles(root);
  const validator = validateForm(form, {
    name: rules.name,
    email: rules.email,
    password: rules.newPassword,
    confirm: (value) => {
      if (!value) return t('auth.valid.confirmRequired');
      return value === f.password.value ? '' : t('auth.valid.mismatch');
    },
    terms: (checked) => (checked ? '' : t('auth.valid.terms')),
  });

  f.password.addEventListener('input', () => {
    const { score, label } = passwordStrength(f.password.value);
    strength.dataset.score = score;
    strength.querySelector('.strength-label').textContent = score ? t('auth.strength.value', { label }) : t('auth.strength.hint');
    validator.recheck('confirm');
  });

  root.querySelector('[data-action="terms"]').addEventListener('click', (e) => {
    e.preventDefault();
    const dialog = modal({
      title: t('terms.title'), iconName: 'file-text',
      body: h('div', { class: 'terms' }, TERMS.map(([title, text]) => h('section', {}, h('strong', {}, t(title)), h('p', { class: 'muted' }, t(text))))),
      actions: [
        button(t('common.close'), { onClick: () => dialog.close() }),
        button(t('common.accept'), { variant: 'primary', onClick: () => { f.terms.checked = true; validator.recheck('terms'); dialog.close(); } }),
      ],
    });
  });

  root.querySelector('[data-action="login"]').addEventListener('click', () => go('login', { email: f.email.value.trim() }));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (submit.disabled || !validator.validate()) return;
    showAlert(alert);
    setLoading(submit, true, t('register.submitting'));
    try {
      const email = f.email.value.trim();
      const result = await register({ name: f.name.value.trim(), email, password: f.password.value, acceptTerms: f.terms.checked });
      f.password.value = '';
      f.confirm.value = '';
      if (result.authenticated) {
        await go('dashboard');
        toast(t('register.ready'), 'success');
      } else {
        await go('login', { email, success: t('register.created') });
      }
    } catch (err) {
      setLoading(submit, false);
      showAlert(alert, 'error', err.message);
      alert.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  });

  f.name.focus({ preventScroll: true });
}

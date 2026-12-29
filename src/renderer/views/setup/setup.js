import { h, icon, mount as fill } from '../../js/ui/dom.js';
import { api, state, set } from '../../js/store.js';
import { button, badge, toast } from '../../js/ui/components.js';
import { themePicker, languagePicker, themeLabel, choiceGroup } from '../../js/ui/preferences.js';
import { newPinFields } from '../../js/ui/security.js';
import { applyTheme } from '../../modules/theme.js';
import { t, setLanguage, language, languageInfo, applyTranslations } from '../../modules/i18n.js';
import { setLoading, showAlert } from '../auth/form.js';

export const template = 'setup/setup.html';

const STEPS = [['appearance', 'palette'], ['language', 'languages'], ['security', 'shield-check'], ['done', 'circle-check']];

export function mount(root, { go }) {
  const steps = root.querySelector('[data-steps]');
  const card = root.querySelector('[data-card]');
  let index = 0;
  let theme = state.settings.theme;
  let lang = language();
  let security = state.settings.pin.configured ? 'pin' : null;
  let pinFields = null;
  let queue = Promise.resolve();

  const save = (patch) => {
    const job = queue.then(() => api.setup.update(patch));
    queue = job.catch(() => {});
    return job;
  };
  const persist = (patch) => save(patch).catch((err) => toast(err.message, 'error'));

  function renderSteps() {
    steps.setAttribute('aria-label', t('setup.progress', { current: index + 1, total: STEPS.length }));
    fill(steps, h('ol', {}, STEPS.map(([id], i) => h('li', {
      class: i < index ? 'done' : i === index ? 'current' : '', 'aria-current': i === index ? 'step' : null,
    }, h('span', { class: 'step-dot' }, i < index ? icon('check', 13) : String(i + 1)), h('span', { class: 'step-label' }, t(`setup.step.${id}`))))));
  }

  function keepFocus(fn) {
    const key = document.activeElement?.dataset?.focusKey;
    fn();
    if (key) card.querySelector(`[data-focus-key="${key}"]`)?.focus();
  }

  function body(alert) {
    const id = STEPS[index][0];
    if (id === 'appearance') {
      return h('div', { class: 'stack-sm' }, themePicker(theme, (value) => {
        theme = value;
        applyTheme(value);
        state.settings = { ...state.settings, theme: value };
        keepFocus(() => render());
        persist({ theme: value });
      }), h('p', { class: 'muted small' }, t('theme.systemHint')));
    }
    if (id === 'language') {
      return languagePicker(lang, async (value) => {
        lang = value;
        state.settings = { ...state.settings, language: value };
        persist({ language: value });
        await setLanguage(value);
        if (lang !== value) return;
        applyTranslations(root);
        set({ settings: state.settings });
        keepFocus(() => render());
      });
    }
    if (id === 'security') {
      const option = (value, name) => ({
        value,
        content: [h('span', { class: 'choice-icon' }, icon(name, 20)), h('span', { class: 'lang-text' }, h('strong', {}, t(`setup.pin.${value}`)), h('small', {}, t(`setup.pin.${value}Text`)))],
      });
      pinFields = security === 'pin' ? newPinFields() : null;
      return h('div', { class: 'stack-lg' },
        choiceGroup(t('setup.step.security'), [option('pin', 'key-round'), option('later', 'clock')], security, (value) => {
          security = value;
          showAlert(alert);
          keepFocus(() => render());
          pinFields?.focus();
        }, 'options'),
        pinFields && h('div', { class: 'setup-pin' },
          pinFields.el,
          h('p', { class: 'muted small' }, t(state.settings.pin.configured ? 'setup.pin.keep' : 'pin.setupHint'))),
        h('p', { class: 'setup-note' }, icon('info', 15), t(state.settings.pin.secureStorage ? 'pin.note' : 'pin.noteFallback')));
    }
    const configured = state.settings.pin.configured;
    const row = (name, label, value) => h('div', { class: 'summary-row' }, icon(name, 18), h('span', {}, label), h('strong', {}, value));
    return h('div', { class: 'summary' },
      row('palette', t('settings.theme'), themeLabel(theme)),
      row('languages', t('settings.language'), languageInfo(lang).name),
      row('shield-check', t('setup.summary.pin'), badge(t(configured ? 'common.enabled' : 'common.disabled'), configured ? 'success' : 'neutral', true)));
  }

  async function next(submit, alert) {
    if (submit.disabled) return;
    showAlert(alert);
    const id = STEPS[index][0];
    try {
      if (id === 'security') {
        if (!security) return showAlert(alert, 'warning', t('setup.pin.choose'));
        let patch = null;
        if (security === 'later') {
          if (state.settings.pin.configured) patch = { pin: null };
        } else {
          const empty = [...pinFields.el.querySelectorAll('input')].every((i) => !i.value);
          if (!(empty && state.settings.pin.configured)) {
            const pin = pinFields.validate();
            if (!pin) return undefined;
            patch = { pin };
          }
        }
        if (patch) {
          setLoading(submit, true);
          const prefs = await save(patch);
          state.settings = { ...prefs, theme, language: lang };
          pinFields?.clear();
        }
      }
      if (id === 'done') {
        setLoading(submit, true);
        await save({ theme, language: lang });
        const prefs = await api.setup.complete();
        set({ settings: prefs });
        return go('login');
      }
      index += 1;
      render(true);
    } catch (err) {
      setLoading(submit, false);
      showAlert(alert, 'error', err.message);
    }
    return undefined;
  }

  function render(enter = false) {
    renderSteps();
    const [id, name] = STEPS[index];
    const last = id === 'done';
    const alert = h('div');
    const submit = button(t(last ? 'setup.finish' : 'common.continue'), { variant: 'primary', size: 'lg', type: 'submit', iconRight: 'arrow-right' });
    submit.classList.add('entry-cta');
    const heading = h('h1', { tabindex: '-1' }, t(`setup.${id}.title`));
    fill(card, h('form', { class: `setup-step${enter ? ' step-enter' : ''}`, novalidate: true, onSubmit: (e) => { e.preventDefault(); next(submit, alert); } },
      h('header', { class: `setup-head${last ? ' final' : ''}` },
        h('div', { class: 'setup-icon' }, icon(name, 22)),
        heading, h('p', {}, t(`setup.${id}.description`))),
      body(alert), alert,
      h('div', { class: 'setup-actions' },
        index > 0 ? button(t('common.back'), { variant: 'ghost', iconName: 'arrow-left', onClick: () => { index -= 1; render(true); } }) : h('span'),
        submit)));
    if (enter) heading.focus({ preventScroll: true });
  }

  render(true);
  return () => pinFields?.clear();
}

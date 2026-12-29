import { h, icon } from './dom.js';
import { t, languages, locale } from '../../modules/i18n.js';

const THEMES = [['light', 'sun'], ['dark', 'moon'], ['system', 'monitor']];

export const themeLabel = (value) => t(`theme.${value}`);

export function preview() {
  return h('div', { class: 'theme-preview', 'aria-hidden': 'true' },
    h('div', { class: 'tp-side' }, h('i'), h('i'), h('i')),
    h('div', { class: 'tp-main' }, h('b'), h('span'), h('span', { class: 'short' })));
}

export function choiceGroup(label, items, value, onPick, cls = '') {
  const group = h('div', { class: `choices ${cls}`.trim(), role: 'radiogroup', 'aria-label': label });
  for (const item of items) {
    const selected = item.value === value;
    group.append(h('button', {
      type: 'button', role: 'radio', class: `choice${selected ? ' selected' : ''}`, 'aria-checked': String(selected),
      title: item.title,
      dataset: { value: item.value, focusKey: `${cls.split(' ')[0]}-${item.value}` },
      onClick: () => onPick(item.value),
    }, item.content, h('span', { class: 'choice-check' }, selected && icon('check', 12))));
  }
  return group;
}

export function themePicker(value, onPick) {
  return choiceGroup(t('settings.theme'), THEMES.map(([v, name]) => ({
    value: v,
    title: v === 'system' ? t('theme.systemHint') : null,
    content: [
      h('div', { class: `theme-card ${v}` }, preview(), v === 'system' && h('div', { class: 'theme-half' }, preview())),
      h('span', { class: 'choice-label' }, icon(name, 16), themeLabel(v)),
    ],
  })), value, onPick, 'themes');
}

function nativeRegion(code) {
  try {
    const name = new Intl.DisplayNames([locale()], { type: 'language' }).of(code);
    return name.charAt(0).toLocaleUpperCase(locale()) + name.slice(1);
  } catch { return code.toUpperCase(); }
}

export function languagePicker(value, onPick, compact = false) {
  return choiceGroup(t('settings.language'), languages().map((l) => ({
    value: l.code,
    content: [
      h('span', { class: 'lang-code', 'aria-hidden': 'true' }, l.code.toUpperCase()),
      h('span', { class: 'lang-text' }, h('strong', { lang: l.code }, l.name), h('small', {}, l.greeting || nativeRegion(l.code))),
    ],
  })), value, onPick, `langs${compact ? ' compact' : ''}`);
}

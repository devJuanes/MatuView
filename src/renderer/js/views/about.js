import { t } from '../../modules/i18n.js';
import { h, icon } from '../ui/dom.js';
import { api, state } from '../store.js';
import { attempt } from '../ui/components.js';

export function renderAbout() {
  const { version, website } = state.info;
  let host = '';
  try { host = new URL(website).host; } catch { /* no website configured */ }
  return h('section', { class: 'panel about' },
    h('div', { class: 'about-hero' },
      h('img', { src: 'assets/logo.svg', alt: '', width: 64, height: 64 }),
      h('h2', {}, 'MatuView'),
      h('p', { class: 'muted' }, t('about.description'))),
    h('dl', { class: 'props' },
      h('dt', {}, t('about.version')), h('dd', { class: 'selectable' }, version),
      h('dt', {}, t('about.developer')), h('dd', {}, 'MatuByte S.A.S.'),
      host && [h('dt', {}, t('about.website')), h('dd', {},
        h('button', { type: 'button', class: 'link about-link', onClick: () => attempt(() => api.openWebsite()) }, host, icon('external-link', 14)))]),
    h('p', { class: 'about-rights muted small' }, t('about.rights', { year: new Date().getFullYear() })));
}

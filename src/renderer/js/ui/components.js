import { t, msg } from '../../modules/i18n.js';
import { h, icon } from './dom.js';

export function button(label, { variant = 'secondary', iconName, onClick, disabled, title, size, type = 'button', iconRight } = {}) {
  return h('button', { class: `btn btn-${variant}${size ? ` btn-${size}` : ''}`, type, disabled, title, onClick },
    iconName && icon(iconName, 16), label && h('span', {}, label), iconRight && icon(iconRight, 16));
}

export function iconButton(name, title, onClick, { disabled, variant = '' } = {}) {
  return h('button', { class: `icon-btn ${variant}`.trim(), type: 'button', title, 'aria-label': title, onClick, disabled }, icon(name, 16));
}

export function pageHeader(title, subtitle, actions) {
  return h('div', { class: 'page-header' },
    h('div', {}, h('h1', {}, title), subtitle && h('p', {}, subtitle)),
    actions && h('div', { class: 'page-actions' }, actions));
}

export function emptyState(name, title, text, action) {
  return h('div', { class: 'empty' }, h('div', { class: 'empty-icon' }, icon(name, 22)), h('h3', {}, title), h('p', {}, text), action);
}

export function badge(text, tone = 'neutral', dot = false) {
  return h('span', { class: `badge badge-${tone}` }, dot && h('span', { class: 'dot' }), text);
}

export function field(label, control, hint) {
  const id = control.id || `f-${Math.random().toString(36).slice(2, 8)}`;
  control.id = id;
  return h('div', { class: 'field' }, h('label', { for: id }, label), control, hint && h('small', {}, hint));
}

export function input(props = {}) {
  return h('input', { class: 'input', type: 'text', autocomplete: 'off', ...props });
}

export function select(options, value, onChange) {
  const el = h('select', { class: 'input', onChange: (e) => onChange(e.target.value) },
    options.map(([v, label]) => h('option', { value: v }, label)));
  el.value = value;
  return el;
}

export function toggle(label, description, checked, onChange) {
  const box = h('input', { type: 'checkbox', class: 'switch', checked, onChange: (e) => onChange(e.target.checked, e.target) });
  return h('label', { class: 'toggle-row' }, h('div', {}, h('strong', {}, label), description && h('small', {}, description)), box);
}

export function toast(message, tone = 'info', { action } = {}) {
  const host = document.getElementById('toasts');
  const name = { success: 'circle-check', error: 'circle-x', warning: 'triangle-alert', info: 'info' }[tone] || 'info';
  const close = () => {
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 180);
  };
  const el = h('div', { class: `toast toast-${tone}` }, icon(name), h('span', {}, msg(message)),
    action && button(action.label, { size: 'sm', onClick: () => { close(); action.run(); } }),
    iconButton('x', t('common.closeNotice'), close));
  host.append(el);
  while (host.children.length > 4) host.firstChild.remove();
  setTimeout(close, action ? 12000 : tone === 'error' ? 7000 : 4000);
}

export async function attempt(fn, success) {
  try {
    const result = await fn();
    if (success) toast(success, 'success');
    return result;
  } catch (err) {
    toast(err.message || String(err), 'error');
    return undefined;
  }
}

const modalStack = [];

export function modal({ title, body, actions = [], tone = 'info', iconName, dismissable = true, onDismiss, wide }) {
  const previous = document.activeElement;
  const close = () => {
    const i = modalStack.indexOf(handle);
    if (i < 0) return;
    modalStack.splice(i, 1);
    overlay.remove();
    previous?.focus?.();
  };
  const dismiss = () => { if (dismissable) { close(); onDismiss?.(); } };
  const dialog = h('div', { class: `modal${wide ? ' modal-wide' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabindex: '-1' },
    h('div', { class: `modal-head tone-${tone}` }, iconName && h('div', { class: 'modal-icon' }, icon(iconName, 20)), h('h2', {}, title),
      dismissable && iconButton('x', t('common.close'), dismiss)),
    h('div', { class: 'modal-body' }, body),
    actions.length > 0 && h('div', { class: 'modal-actions' }, actions));
  const overlay = h('div', { class: 'overlay', onMousedown: (e) => { if (e.target === overlay) dismiss(); } }, dialog);
  overlay.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); dismiss(); }
    if (e.key === 'Tab') {
      const items = [...dialog.querySelectorAll('button:not(:disabled):not([hidden]), input:not(:disabled), select')];
      if (!items.length) return;
      const first = items[0], last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });
  const handle = { close, el: dialog };
  modalStack.push(handle);
  document.getElementById('modals').append(overlay);
  (dialog.querySelector('[autofocus]') || dialog.querySelector('.modal-body input') || dialog).focus();
  return handle;
}

export function closeModals() {
  for (const m of [...modalStack]) m.close();
}

export function confirmDialog({ title, text, confirm = t('common.confirm'), danger = false }) {
  return new Promise((resolve) => {
    let m;
    m = modal({
      title, iconName: danger ? 'triangle-alert' : 'info', tone: danger ? 'danger' : 'info', body: h('p', {}, text),
      onDismiss: () => resolve(false),
      actions: [
        button(t('common.cancel'), { onClick: () => { m.close(); resolve(false); } }),
        button(confirm, { variant: danger ? 'danger' : 'primary', onClick: () => { m.close(); resolve(true); } }),
      ],
    });
  });
}

export function progressBar(value) {
  const fill = h('div', { class: 'progress-fill' });
  fill.style.width = `${Math.round(Math.min(1, Math.max(0, value)) * 100)}%`;
  return h('div', { class: 'progress', role: 'progressbar', 'aria-valuenow': Math.round(value * 100) }, fill);
}

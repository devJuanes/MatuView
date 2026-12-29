import { t, msg } from '../../modules/i18n.js';
import { h, icon } from './dom.js';
import { api, state, navigate } from '../store.js';
import { digits, formatId, isValidId } from '../format.js';
import { button, iconButton, badge, attempt, toast } from './components.js';

const TONES = { online: 'success', connecting: 'warning', error: 'danger', offline: 'neutral' };
export const serverLabel = (s = state.server.state) => [t(`server.state.${TONES[s] ? s : 'offline'}`), TONES[s] || 'neutral'];

export function serverBadge() {
  const [label, tone] = serverLabel();
  return badge(label, tone, true);
}

export function canConnect() {
  return state.server.state === 'online' && state.session.state === 'idle';
}

export async function connectTo(id) {
  const clean = digits(id);
  if (!isValidId(clean)) return toast(t('errors.invalidId'), 'warning');
  if (clean === state.identity.id) return toast(t('reason.self'), 'warning');
  try {
    await api.session.connect(clean);
    state.draftId = '';
  } catch (err) {
    toast(err.message, 'error');
  }
}

export function idInput({ value = state.draftId, onInput, placeholder = t('connect.placeholder') } = {}) {
  const el = h('input', {
    class: 'input mono id-input', inputmode: 'numeric', maxlength: 11, placeholder, autocomplete: 'off',
    'aria-label': t('connect.placeholder'), value: formatId(value),
    onInput: () => {
      const clean = digits(el.value);
      el.value = formatId(clean);
      onInput?.(clean);
    },
  });
  return el;
}

const LOOKUP = { available: 'ok', busy: 'warn', offline: 'warn', unknown: 'warn', rate: 'warn', self: 'warn' };
let lookup = null;

function checkDevice(id, done) {
  const fresh = lookup?.id === id && Date.now() - lookup.at < 8000;
  if (!fresh) {
    const entry = { id, at: Date.now(), status: 'checking', listeners: new Set() };
    entry.timer = setTimeout(async () => {
      entry.status = await api.devices.lookup(id).catch(() => null);
      entry.at = Date.now();
      for (const fn of entry.listeners) fn();
      entry.listeners.clear();
    }, 350);
    if (lookup) clearTimeout(lookup.timer);
    lookup = entry;
  }
  if (lookup.status === 'checking') lookup.listeners.add(done);
  return lookup.status;
}

export function showSession() {
  const s = state.session;
  if (s.role === 'viewer' && s.peer) return attempt(() => api.session.focusRemote());
  return navigate('remote');
}

function activeSession() {
  const s = state.session;
  const name = state.devices.find((d) => d.id === s.target)?.alias || s.peer?.name || formatId(s.target);
  return h('div', { class: 'active-session' },
    h('div', { class: 'avatar small' }, icon(s.state === 'connected' ? 'monitor-play' : 'loader-circle', 16, s.state === 'connected' ? '' : 'spin')),
    h('div', { class: 'grow' }, h('strong', { class: 'truncate' }, name), h('small', { class: 'muted' }, t(`session.state.${s.state}`))),
    s.peer && button(t('desktop.open'), { size: 'sm', variant: 'primary', iconName: 'external-link', onClick: showSession }),
    button(t(s.sessionId ? 'session.end' : 'common.cancel'), { size: 'sm', onClick: () => attempt(() => api.session.end()) }));
}

export function connectForm() {
  if (state.session.role === 'viewer') return activeSession();
  const ready = canConnect();
  const submit = button(t('common.connect'), { type: 'submit', variant: 'primary', size: 'lg', iconRight: 'arrow-right' });
  const note = h('span', { class: 'connect-status', 'aria-live': 'polite' });
  const field = idInput({
    onInput: (clean) => {
      state.draftId = clean;
      sync();
    },
  });
  field.dataset.focusKey = 'remote-id';
  let hint = t('connect.hint');
  if (state.server.state !== 'online') hint = msg(state.server.detail) || t('connect.needServer');
  else if (state.session.state !== 'idle') hint = t('connect.busy');

  function sync() {
    const id = digits(field.value);
    const valid = isValidId(id);
    const self = valid && id === state.identity.id;
    submit.disabled = !ready || !valid || self;
    let text = hint;
    let tone = '';
    if (self) {
      text = t('reason.self');
      tone = 'warn';
    } else if (valid && ready) {
      const status = checkDevice(id, () => { if (note.isConnected) sync(); });
      if (status === 'checking') text = t('connect.checking');
      else if (LOOKUP[status]) {
        text = t(`connect.lookup.${status}`);
        tone = LOOKUP[status];
      }
    }
    note.textContent = text;
    note.className = `connect-status ${tone}`.trim();
  }
  sync();

  return h('form', { class: 'connect-form', onSubmit: (e) => { e.preventDefault(); connectTo(field.value); } },
    h('div', { class: 'connect-row' }, field, submit),
    h('div', { class: 'connect-hint' },
      note,
      state.server.state === 'offline' || state.server.state === 'error'
        ? h('span', { class: 'inline-actions' },
          h('button', { type: 'button', class: 'link', onClick: () => attempt(() => api.server.connect(true)) }, state.server.state === 'error' ? t('common.retry') : t('server.connect')),
          state.server.state === 'error' && h('button', { type: 'button', class: 'link', onClick: () => navigate('settings', 'connection') }, t('connect.diagnose')))
        : null));
}

export function copyIdButton(id) {
  const btn = iconButton('copy', t('connect.copyId'), async () => {
    try {
      await api.clipboard.copy(id);
      btn.replaceChildren(icon('check', 16));
      toast(t('connect.copied'), 'success');
      setTimeout(() => btn.replaceChildren(icon('copy', 16)), 1500);
    } catch (err) { toast(err.message, 'error'); }
  });
  return btn;
}

export function saveDevice(id) {
  return attempt(() => api.devices.add({ id }), t('devices.saved'));
}

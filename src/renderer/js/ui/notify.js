import { t } from '../../modules/i18n.js';
import { h, icon } from './dom.js';
import { iconButton } from './components.js';

let audio = null;

/** A short two-tone chime generated locally. */
export function chime(kind = 'chat') {
  try {
    audio ||= new AudioContext();
    if (audio.state === 'suspended') audio.resume().catch(() => {});
    const notes = kind === 'file' ? [660, 880, 1100] : [880, 1320];
    const start = audio.currentTime + 0.01;
    notes.forEach((freq, i) => {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      const at = start + i * 0.11;
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.12, at + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.28);
      osc.connect(gain).connect(audio.destination);
      osc.start(at);
      osc.stop(at + 0.3);
    });
  } catch { /* audio unavailable */ }
}

let current = null;

/** In-app banner for an incoming chat message or file request. */
export function dismissBanner(id) {
  if (current && (id === undefined || current.dataset.id === id)) current.dismiss();
}

export function banner({ id = '', kind = 'chat', title, text, action, onOpen }) {
  const host = document.getElementById('toasts');
  if (!host) return;
  current?.remove();
  const close = () => {
    clearTimeout(timer);
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 180);
    if (current === el) current = null;
  };
  const el = h('div', { class: `toast notice-banner banner-${kind}`, role: 'status' },
    h('span', { class: 'banner-icon' }, icon(kind === 'file' ? 'download' : 'message-square', 18)),
    h('button', { type: 'button', class: 'banner-body', onClick: () => { close(); onOpen?.(); } },
      h('strong', { class: 'truncate' }, title),
      h('span', { class: 'banner-text' }, text),
      action && h('small', {}, action)),
    iconButton('x', t('common.closeNotice'), close));
  el.dataset.id = id;
  el.dismiss = close;
  const timer = setTimeout(close, kind === 'file' ? 15000 : 7000);
  host.append(el);
  current = el;
}

export function handleIncoming(event, { api, state, peerName, open }) {
  if (event.kind === 'chat') {
    api.chat.received(event.text).then((r) => { if (r?.sound) chime('chat'); }).catch(() => {});
    if (!event.seen && !state.settings.pin?.locked && state.settings.notifications !== false) {
      banner({ kind: 'chat', title: t('notify.chatTitle', { name: peerName }), text: event.text, action: t('notify.reply'), onOpen: () => open('chat') });
    }
  } else if (event.kind === 'file' && !state.settings.pin?.locked && state.settings.notifications !== false) {
    banner({ id: event.id, kind: 'file', title: t('notify.fileTitle', { name: peerName }), text: event.name, action: t('notify.review'), onOpen: () => open('files') });
  }
}

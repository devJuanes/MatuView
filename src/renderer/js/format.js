import { t, locale } from '../modules/i18n.js';

export const formatId = (id) => String(id || '').replace(/\D/g, '').replace(/(\d{3})(?=\d)/g, '$1 ');
export const digits = (value) => String(value || '').replace(/\D/g, '').slice(0, 9);
export const isValidId = (id) => /^[1-9]\d{8}$/.test(id);

export const formatDate = (iso) => new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
export const formatTime = (iso) => new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

export function formatDuration(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return hh ? `${hh}:${pad(mm)}:${pad(ss)}` : `${pad(mm)}:${pad(ss)}`;
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) { value /= 1024; i++; }
  return `${value.toLocaleString(locale(), { maximumFractionDigits: value < 10 ? 1 : 0 })} ${units[i]}`;
}

export const platformName = (p) => ({ win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[p] || t('common.computer'));

export function deviceName(state, id, fallback) {
  const saved = state.devices.find((d) => d.id === id);
  return saved?.alias || saved?.name || fallback || t('common.deviceWithId', { id: formatId(id) });
}

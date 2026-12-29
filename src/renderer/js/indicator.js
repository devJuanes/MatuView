const api = window.indicator;
const root = document.getElementById('indicator');
const title = document.getElementById('title');
const detail = document.getElementById('detail');
const revoke = document.getElementById('revoke');
const fmt = (id) => String(id).replace(/(\d{3})(?=\d)/g, '$1 ');

document.getElementById('end').addEventListener('click', () => api.action('end'));
revoke.addEventListener('click', () => api.action('revoke'));
document.getElementById('summary').addEventListener('click', () => api.action('show'));

const end = document.getElementById('end');
const summary = document.getElementById('summary');

api.onState((s) => {
  const strings = s.strings || {};
  const t = (key, params = {}) => (strings[`indicator.${key}`] || '').replace(/\{(\w+)\}/g, (m, n) => params[n] ?? m);
  if (s.language) document.documentElement.lang = s.language;
  summary.title = t('open');
  revoke.textContent = t('revoke');
  end.textContent = t('end');
  if (s.theme) document.documentElement.dataset.theme = s.theme;
  if (!s.peer) return;
  const controlled = s.control === 'granted';
  root.classList.toggle('controlled', controlled);
  title.textContent = t(controlled ? 'controlling' : 'viewing', { name: s.peer.name });
  detail.textContent = `${fmt(s.peer.id)} · ${t(controlled ? 'control' : s.state === 'connected' ? (s.unattended ? 'unattended' : 'viewOnly') : 'connecting')}`;
  revoke.hidden = s.control === 'off';
});

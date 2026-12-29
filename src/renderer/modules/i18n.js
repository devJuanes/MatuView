const base = new URL('../locales/', import.meta.url);
const cache = new Map();
let manifest = { fallback: 'es', languages: [] };
let current = 'es';
let dict = {};
let fallback = {};

async function fetchJson(name) {
  const res = await fetch(new URL(name, base));
  if (!res.ok) throw new Error(`Locale ${name} not found`);
  return res.json();
}

async function load(code) {
  if (!cache.has(code)) cache.set(code, await fetchJson(`${code}.json`));
  return cache.get(code);
}

export async function initI18n(code) {
  manifest = await fetchJson('index.json');
  fallback = await load(manifest.fallback);
  await setLanguage(code);
}

export async function setLanguage(code) {
  const next = manifest.languages.some((l) => l.code === code) ? code : manifest.fallback;
  dict = await load(next);
  current = next;
  document.documentElement.lang = next;
}

export const languages = () => manifest.languages;
export const language = () => current;
export const languageInfo = (code = current) => manifest.languages.find((l) => l.code === code) || manifest.languages[0];
export const locale = () => languageInfo()?.locale || current;

export function t(key, params = {}) {
  const text = dict[key] ?? fallback[key];
  if (text === undefined) {
    console.warn(`Missing translation: ${key}`);
    return key;
  }
  return text.replace(/\{(\w+)\}/g, (m, name) => (Object.hasOwn(params, name) ? String(params[name]) : m));
}

/** Resolves "@key" messages produced by the main process or by older stored records. */
export function msg(value) {
  if (typeof value !== 'string' || !value.startsWith('@')) return value;
  const body = value.slice(1);
  const cut = body.indexOf('|');
  const key = cut < 0 ? body : body.slice(0, cut);
  if (!Object.hasOwn(fallback, key)) return value;
  let params = {};
  if (cut >= 0) { try { params = JSON.parse(body.slice(cut + 1)); } catch { /* ignore */ } }
  return t(key, params);
}

export function applyTranslations(root) {
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll('[data-i18n-placeholder]')) el.placeholder = t(el.dataset.i18nPlaceholder);
  for (const el of root.querySelectorAll('[data-i18n-title]')) {
    el.title = t(el.dataset.i18nTitle);
    el.setAttribute('aria-label', el.title);
  }
}

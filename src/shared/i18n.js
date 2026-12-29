'use strict';

const fs = require('node:fs');
const path = require('node:path');

const LOCALES_DIR = path.join(__dirname, '..', 'renderer', 'locales');
const manifest = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, 'index.json'), 'utf8'));
const LANGUAGES = manifest.languages.map((l) => l.code);
const cache = new Map();
let current = manifest.fallback;

function load(code) {
  if (!cache.has(code)) cache.set(code, JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, `${code}.json`), 'utf8')));
  return cache.get(code);
}

function setLanguage(code) {
  current = LANGUAGES.includes(code) ? code : manifest.fallback;
}

function has(key) {
  return Object.hasOwn(load(manifest.fallback), key);
}

function t(key, params = {}) {
  const text = load(current)[key] ?? load(manifest.fallback)[key] ?? key;
  return text.replace(/\{(\w+)\}/g, (m, name) => (Object.hasOwn(params, name) ? String(params[name]) : m));
}

// Persisted and remote messages are carried as keys so they follow the active language.
const msg = (key, params) => (params ? `@${key}|${JSON.stringify(params)}` : `@${key}`);

function resolve(value) {
  if (typeof value !== 'string' || !value.startsWith('@')) return value;
  const body = value.slice(1);
  const cut = body.indexOf('|');
  const key = cut < 0 ? body : body.slice(0, cut);
  const raw = cut < 0 ? '' : body.slice(cut + 1);
  if (!has(key)) return value;
  let params = {};
  if (raw) { try { params = JSON.parse(raw); } catch { /* ignore */ } }
  return t(key, params);
}

function detect(locale = '') {
  const code = String(locale).toLowerCase().split(/[-_]/)[0];
  return LANGUAGES.includes(code) ? code : manifest.fallback;
}

function strings(prefix) {
  return Object.fromEntries(Object.keys(load(manifest.fallback)).filter((k) => k.startsWith(prefix)).map((k) => [k, t(k)]));
}

module.exports = { LANGUAGES, LOCALES_DIR, setLanguage, t, has, msg, resolve, detect, strings, get language() { return current; } };

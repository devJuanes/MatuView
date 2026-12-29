import { getAccount } from './storage.js';
import { t, applyTranslations } from './i18n.js';
import { mount, icon } from '../js/ui/dom.js';
import { state } from '../js/store.js';
import * as welcome from '../views/welcome/welcome.js';
import * as setup from '../views/setup/setup.js';
import * as login from '../views/auth/login.js';
import * as register from '../views/auth/register.js';

const VIEWS = { welcome, setup, login, register };
const templates = new Map();
let current = null;
let cleanup = null;
let hooks = {};

export function initialView(account = getAccount(), prefs = state.settings) {
  if (prefs.onboarding === 'welcome') return 'welcome';
  if (prefs.onboarding === 'setup') return 'setup';
  return account.authenticated ? 'dashboard' : 'login';
}

export function currentView() {
  return current;
}

export function configureNavigation(options) {
  hooks = options;
}

async function template(path) {
  if (!templates.has(path)) {
    const res = await fetch(new URL(`../views/${path}`, import.meta.url));
    if (!res.ok) throw new Error(t('errors.viewLoad', { path }));
    templates.set(path, await res.text());
  }
  const doc = new DOMParser().parseFromString(templates.get(path), 'text/html');
  const root = document.importNode(doc.body.firstElementChild, true);
  applyTranslations(root);
  for (const slot of root.querySelectorAll('[data-icon]')) {
    slot.replaceWith(icon(slot.dataset.icon, Number(slot.dataset.size) || 18));
  }
  return root;
}

export async function go(view, params = {}) {
  const account = getAccount();
  const stage = state.settings.onboarding;
  if (stage !== 'done') view = initialView(account);
  else if (view === 'welcome' || view === 'setup' || (view === 'dashboard' && !account.authenticated)) view = initialView(account);
  if (current === view && !params.force) return;

  const shell = document.querySelector('.shell');
  const host = document.getElementById('entry');
  const app = document.getElementById('app');
  const from = current;
  current = view;
  cleanup?.();
  cleanup = null;

  if (view === 'dashboard') {
    host.hidden = true;
    mount(host);
    shell.hidden = false;
    app.classList.remove('is-entry');
    hooks.onDashboard?.(from);
    return;
  }

  if (from === 'dashboard') hooks.onLeaveDashboard?.();
  const module = VIEWS[view];
  const root = await template(module.template);
  const slot = root.querySelector('[data-brand]');
  if (slot) {
    const brand = await template('auth/brand.html');
    slot.replaceWith(brand);
  }
  if (current !== view) return;
  shell.hidden = true;
  host.hidden = false;
  app.classList.add('is-entry');
  const authSwitch = ['login', 'register'].includes(from) && ['login', 'register'].includes(view);
  root.classList.add('screen', authSwitch ? 'screen-switch' : from && from !== view ? 'screen-enter' : 'screen-first');
  mount(host, root);
  cleanup = module.mount(root, { go, params }) || null;
  host.scrollTop = 0;
}

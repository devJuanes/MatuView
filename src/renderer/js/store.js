const listeners = new Set();

export const api = window.matuview;
export const state = {
  route: 'home',
  info: {},
  identity: {},
  settings: {},
  server: { state: 'offline' },
  session: { state: 'idle' },
  devices: [],
  history: [],
  transfers: [],
  transferRecords: [],
  input: {},
  window: { maximized: false, fullscreen: false },
  sources: null,
  draftId: '',
  settingsTab: 'account',
  diagnostics: null,
  accountDevices: null,
  knownDevices: null,
  update: { status: 'idle' },
};

export function set(patch) {
  Object.assign(state, patch);
  const keys = Object.keys(patch);
  for (const fn of listeners) fn(keys);
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function navigate(route, section) {
  set(route === 'settings' && section ? { route, settingsTab: section } : { route });
}

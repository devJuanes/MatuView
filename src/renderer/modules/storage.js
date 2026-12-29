import { api } from '../js/store.js';

// Onboarding and account data live in the main process; the renderer only sees public state.
let account = { expiresAt: null, persistent: false, renewable: false, authenticated: false, user: null, lastEmail: '', available: false, canRemember: false, notice: '' };

export const getAccount = () => account;

export function setAccount(next) {
  account = { ...account, ...next };
  return account;
}

export async function loadAccount() {
  return setAccount(await api.auth.state());
}


import { api } from '../js/store.js';
import { setAccount } from './storage.js';

export async function login({ email, password, remember }) {
  return setAccount(await api.auth.login({ email, password, remember }));
}

export async function register({ name, email, password, acceptTerms }) {
  return setAccount(await api.auth.register({ name, email, password, acceptTerms }));
}

export function resetPassword(email) {
  return api.auth.resetPassword(email);
}

export async function logout() {
  return setAccount(await api.auth.logout());
}

export async function revokeAllSessions() {
  return setAccount(await api.auth.revokeAll());
}

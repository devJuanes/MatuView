'use strict';

// HTTP client for the official MatuView account service. See docs/AUTH.md for the contract.

class AuthError extends Error {
  constructor(code) {
    super(`auth.error.${code}`);
    this.name = 'AuthError';
    this.code = code;
    this.key = `auth.error.${code}`;
  }
}

function resolveBaseUrl(value) {
  if (!value) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password) return null;
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null;
  return url.href.replace(/\/+$/, '');
}

const ERRORS = ['unavailable', 'wrong_password', 'same_password', 'device_not_found', 'invalid_credentials', 'email_taken', 'weak_password', 'account_disabled', 'rate_limited', 'unauthorized', 'session_revoked'];

class HttpAuthProvider {
  constructor(baseUrl, { fetchImpl = fetch, timeoutMs = 25000 } = {}) {
    this.baseUrl = resolveBaseUrl(baseUrl);
    this.fetch = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  get configured() {
    return Boolean(this.baseUrl);
  }

  async request(method, path, { body, token, maxSize = 64 * 1024 } = {}) {
    if (!this.configured) {
      throw new AuthError('unavailable');
    }
    const headers = { accept: 'application/json', 'user-agent': `MatuView (${process.platform})` };
    if (body) headers['content-type'] = 'application/json';
    if (token) headers.authorization = `Bearer ${token}`;
    let res;
    try {
      res = await this.fetch(`${this.baseUrl}${path}`, {
        method, headers, body: body ? JSON.stringify(body) : undefined,
        redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new AuthError('network');
    }
    const text = await res.text().catch(() => '');
    let data = {};
    if (text && text.length < maxSize) {
      try { data = JSON.parse(text); } catch { data = {}; }
    }
    if (res.ok) return data && typeof data === 'object' ? data : {};
    const code = typeof data?.error?.code === 'string' ? data.error.code : '';
    if (ERRORS.includes(code)) throw new AuthError(code);
    if (res.status === 401) {
      const fallback = token ? 'unauthorized' : 'invalid_credentials';
      throw new AuthError(fallback);
    }
    if (res.status === 409) throw new AuthError('email_taken');
    if (res.status === 429) throw new AuthError('rate_limited');
    throw new AuthError('server');
  }

  login(credentials) { return this.request('POST', '/v1/auth/login', { body: credentials }); }
  register(account) { return this.request('POST', '/v1/auth/register', { body: account }); }
  session(token) { return this.request('GET', '/v1/auth/session', { token }); }
  refresh(refreshToken) { return this.request('POST', '/v1/auth/refresh', { body: { refreshToken } }); }
  revokeAll(token) { return this.request('POST', '/v1/auth/sessions/revoke', { token }); }
  logout(token) { return this.request('POST', '/v1/auth/logout', { token }); }
  changePassword(token, current, next) { return this.request('POST', '/v1/auth/password', { token, body: { current, next } }); }
  devices(token) { return this.request('GET', '/v1/auth/devices', { token }); }
  revokeDevice(token, id) { return this.request('POST', '/v1/auth/devices/revoke', { token, body: { id } }); }
  history(token) { return this.request('GET', '/v1/auth/history', { token, maxSize: 512 * 1024 }); }
  hideHistory(token, id) { return this.request('POST', '/v1/auth/history/hide', { token, body: id ? { id } : { all: true } }); }
  resetPassword(email) { return this.request('POST', '/v1/auth/password-reset', { body: { email } }); }
}

module.exports = { AuthError, HttpAuthProvider, resolveBaseUrl };

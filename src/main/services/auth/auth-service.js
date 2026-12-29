'use strict';

const { EventEmitter } = require('node:events');
const v = require('../../../shared/validation');
const rules = require('../../../shared/auth-rules');
const i18n = require('../../../shared/i18n');
const { AuthError } = require('./provider');

const TOKEN = { min: 16, max: 4096, pattern: /^[\x21-\x7e]+$/ };
const REVALIDATE_MS = 10 * 60 * 1000;
const REVOKED = ['unauthorized', 'invalid_credentials', 'account_disabled', 'session_revoked'];

function parseUser(user) {
  v.object(user, 'user');
  return {
    id: v.string(String(user.id ?? ''), 'id', { min: 1, max: 128 }),
    name: v.text(user.name, 'nombre', { max: 80 }),
    email: rules.email(user.email),
    ...(user.status ? { status: v.oneOf(user.status, 'status', ['active', 'disabled']) } : {}),
    ...(Date.parse(user.createdAt) ? { createdAt: new Date(user.createdAt).toISOString() } : {}),
    ...(Date.parse(user.lastLoginAt) ? { lastLoginAt: new Date(user.lastLoginAt).toISOString() } : {}),
  };
}

function parseSession(data, previous = {}) {
  try {
    const token = v.string(data.token ?? previous.token, 'token', TOKEN);
    const expires = Date.parse(data.expiresAt ?? previous.expiresAt);
    if (!(expires > Date.now())) v.fail('expiresAt');
    const refresh = data.refreshToken ?? previous.refreshToken ?? null;
    return {
      token, expiresAt: new Date(expires).toISOString(),
      refreshToken: refresh ? v.string(refresh, 'refreshToken', TOKEN) : null,
      user: parseUser(data.user ?? previous.user),
    };
  } catch {
    throw new AuthError('invalid_response');
  }
}

class AuthService extends EventEmitter {
  constructor({ store, provider }) {
    super();
    this.store = store;
    this.provider = provider;
    this.session = null;
    this.persistent = false;
    this.notice = '';
    this.timer = null;
  }

  state() {
    return {
      authenticated: Boolean(this.session),
      user: this.session ? this.session.user : null,
      expiresAt: this.session ? this.session.expiresAt : null,
      persistent: Boolean(this.session && this.persistent),
      renewable: Boolean(this.session?.refreshToken),
      lastEmail: this.store.lastEmail,
      available: this.provider.configured,
      canRemember: this.store.canRemember,
      notice: this.notice,
    };
  }

  async restore() {
    if (!this.provider.configured) return;
    const saved = this.store.readSession();
    if (!saved?.token) return;
    try {
      let session;
      try {
        if (!(Date.parse(saved.expiresAt) > Date.now())) throw new AuthError('unauthorized');
        session = parseSession(await this.provider.session(saved.token), saved);
      } catch (err) {
        if (!(err.code === 'unauthorized' && saved.refreshToken)) throw err;
        session = parseSession(await this.provider.refresh(saved.refreshToken), { refreshToken: saved.refreshToken });
      }
      this.persistent = true;
      this.activate(session);
      await this.store.saveSession(session);
    } catch (err) {
      this.session = null;
      clearTimeout(this.timer);
      if (REVOKED.includes(err.code)) {
        await this.store.clearSession();
        this.notice = err.code === 'session_revoked' ? '@auth.notice.revoked' : '@auth.notice.expired';
      } else {
        this.notice = '@auth.notice.unverified';
      }
    }
  }

  activate(session) {
    this.session = session;
    this.notice = '';
    clearTimeout(this.timer);
    const remaining = Date.parse(session.expiresAt) - Date.now();
    const lead = session.refreshToken ? Math.min(60_000, remaining / 2) : 0;
    const delay = Math.max(1000, Math.min(REVALIDATE_MS, remaining - lead));
    this.timer = setTimeout(() => this.maintain(session), delay);
    this.timer.unref();
  }

  /** Refreshes tokens before expiry and detects sessions revoked elsewhere. */
  async maintain(session = this.session) {
    if (!session || this.session !== session) return;
    const remaining = Date.parse(session.expiresAt) - Date.now();
    try {
      let next;
      if (session.refreshToken && remaining <= 120_000) {
        next = await this.rotate(session);
      } else if (remaining > 0) {
        next = parseSession(await this.provider.session(session.token), session);
      } else {
        throw new AuthError('unauthorized');
      }
      if (this.session !== session) return;
      this.activate(next);
      if (this.persistent) await this.store.saveSession(next);
    } catch (err) {
      if (this.session !== session) return;
      if (REVOKED.includes(err.code) && err.code === 'unauthorized' && session.refreshToken && remaining > 120_000) {
        try {
          const next = await this.rotate(session);
          if (this.session !== session) return;
          this.activate(next);
          if (this.persistent) await this.store.saveSession(next);
          return;
        } catch { /* fall through to sign out */ }
      }
      if (REVOKED.includes(err.code) || Date.parse(session.expiresAt) <= Date.now()) {
        await this.drop(err.code === 'session_revoked' ? '@auth.notice.revoked' : '@auth.notice.expired');
      } else {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.maintain(session), Math.max(1000, Math.min(60_000, Date.parse(session.expiresAt) - Date.now())));
        this.timer.unref();
      }
    }
  }

  async drop(notice = '') {
    clearTimeout(this.timer);
    const had = Boolean(this.session);
    this.session = null;
    this.persistent = false;
    this.notice = notice;
    await this.store.clearSession();
    if (had) this.emit('change', this.state());
  }

  async remember(data, keep) {
    const session = parseSession(data);
    await this.store.clearSession();
    this.store.setLastEmail(keep ? session.user.email : '');
    this.persistent = keep ? await this.store.saveSession(session) : false;
    this.activate(session);
    this.emit('change', this.state());
    return { ...this.state(), remembered: this.persistent };
  }

  async login(input) {
    v.object(input, 'credenciales');
    const email = rules.email(input.email);
    const password = rules.password(input.password);
    const keep = input.remember !== false;
    return this.remember(await this.provider.login({ email, password }), keep);
  }

  async register(input) {
    v.object(input, 'registro');
    const account = {
      name: rules.fullName(input.name),
      email: rules.email(input.email),
      password: rules.newPassword(input.password),
      acceptTerms: v.boolean(input.acceptTerms, 'acceptTerms'),
      language: i18n.language,
    };
    if (!account.acceptTerms) v.error('auth.valid.terms');
    const data = await this.provider.register(account);
    if (!data.token) return { ...this.state(), pendingVerification: true };
    return this.remember(data, true);
  }

  async resetPassword(value) {
    await this.provider.resetPassword(rules.email(value));
    return true;
  }

  async logout() {
    const current = this.session;
    await this.drop();
    if (current) this.provider.logout(current.token).catch(() => {});
    return this.state();
  }

  /** Revokes every session of the account on the backend before signing out here. */
  async revokeAll() {
    const current = this.session;
    if (!current) v.error('errors.loginRequired');
    await this.provider.revokeAll(current.token);
    await this.drop('@auth.notice.allRevoked');
    return this.state();
  }

  /** Runs an authenticated call, refreshing an expired access token once. */
  async call(fn) {
    const current = this.session;
    if (!current) v.error('errors.loginRequired');
    try {
      return await fn(current.token);
    } catch (err) {
      if (err.code === 'unauthorized' && this.session) {
        if (this.session.token === current.token) await this.renew();
        if (this.session) {
          try { return await fn(this.session.token); } catch (again) {
            if (REVOKED.includes(again.code)) await this.drop(again.code === 'session_revoked' ? '@auth.notice.revoked' : '@auth.notice.expired');
            throw again;
          }
        }
      } else if (err.code === 'session_revoked' || err.code === 'account_disabled') {
        await this.drop(err.code === 'session_revoked' ? '@auth.notice.revoked' : '@auth.notice.expired');
      }
      throw err;
    }
  }

  /** Rotates tokens. A refresh token is presented once, however many callers ask for it. */
  rotate(session) {
    if (this.rotation?.token === session.refreshToken) return this.rotation.promise;
    const promise = Promise.resolve().then(async () => parseSession(await this.provider.refresh(session.refreshToken), session));
    this.rotation = { token: session.refreshToken, promise };
    promise.catch(() => { if (this.rotation?.promise === promise) this.rotation = null; });
    return promise;
  }

  async renew() {
    const session = this.session;
    if (!session) return;
    if (!session.refreshToken) return this.drop('@auth.notice.expired');
    try {
      const next = await this.rotate(session);
      if (this.session?.refreshToken !== session.refreshToken) return;
      this.activate(next);
      if (this.persistent) await this.store.saveSession(next);
    } catch (err) {
      if (this.session?.refreshToken === session.refreshToken && REVOKED.includes(err.code)) {
        await this.drop(err.code === 'session_revoked' ? '@auth.notice.revoked' : '@auth.notice.expired');
      }
      throw err;
    }
    return undefined;
  }

  async changePassword(input) {
    const { current, next } = v.object(input, 'password');
    rules.password(current);
    rules.newPassword(next);
    if (current === next) throw new AuthError('same_password');
    await this.call((token) => this.provider.changePassword(token, current, next));
    return true;
  }

  async devices() {
    const data = await this.call((token) => this.provider.devices(token));
    const date = (value) => (Date.parse(value) ? new Date(value).toISOString() : null);
    const list = (Array.isArray(data.devices) ? data.devices : []).slice(0, 100).flatMap((d) => {
      try {
        return [{
          id: v.deviceId(d.id),
          name: v.text(d.name, 'name'),
          platform: ['win32', 'darwin', 'linux'].includes(d.platform) ? d.platform : 'other',
          appVersion: typeof d.appVersion === 'string' ? d.appVersion.slice(0, 32) : null,
          linkedAt: date(d.linkedAt), lastUsedAt: date(d.lastUsedAt), lastSeenAt: date(d.lastSeenAt),
          online: d.online === true, signedIn: d.signedIn === true, revoked: d.revoked === true,
        }];
      } catch { return []; }
    });
    return list;
  }

  async history() {
    const data = await this.call((token) => this.provider.history(token));
    const outcomes = ['completed', 'rejected', 'cancelled', 'failed'];
    return (Array.isArray(data.entries) ? data.entries : []).slice(0, 200).flatMap((e) => {
      try {
        const started = Date.parse(e.startedAt);
        const ended = Date.parse(e.endedAt);
        if (!started || !ended) return [];
        return [{
          id: v.token(e.id),
          direction: v.oneOf(e.direction, 'direction', ['incoming', 'outgoing']),
          peerId: v.deviceId(e.peerId),
          peerName: e.peerName ? v.text(e.peerName, 'name') : '',
          platform: ['win32', 'darwin', 'linux', 'other'].includes(e.platform) ? e.platform : '',
          startedAt: new Date(started).toISOString(),
          endedAt: new Date(ended).toISOString(),
          duration: Math.max(0, Math.round(Number(e.duration) || 0)),
          outcome: outcomes.includes(e.outcome) ? e.outcome : 'failed',
          control: e.control === true,
          relayed: typeof e.relayed === 'boolean' ? e.relayed : null,
          unattended: e.unattended === true,
          reason: '',
          synced: true,
        }];
      } catch { return []; }
    });
  }

  async hideHistory(id) {
    if (id) v.token(id);
    await this.call((token) => this.provider.hideHistory(token, id));
    return true;
  }

  async revokeDevice(id) {
    v.deviceId(id);
    await this.call((token) => this.provider.revokeDevice(token, id));
    return true;
  }
}

module.exports = { AuthService };

'use strict';

const crypto = require('node:crypto');
const rules = require('../../src/shared/auth-rules');
const { LANGUAGES } = require('../../src/shared/i18n');
const { AccountError } = require('./errors');
const { MatuDBError } = require('./matudb');

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const iso = (ms = Date.now()) => new Date(ms).toISOString();
const publicUser = (account) => ({
  id: String(account.id), name: account.name, email: account.email, status: account.status,
  createdAt: account.created_at || null, lastLoginAt: account.last_login_at || null,
});
const KEY_PROBLEM = /api[\s_-]?key|apikey|project (not found|disabled)|proyecto/i;

function validate(fn, code) {
  try { return fn(); } catch { throw new AccountError(code); }
}

const isDisabled = (user) => user.is_active === false;
const DISABLED_MESSAGE = /inactive|disabled|not active|desactivad|deshabilitad|inactiv/i;

/** Translates failures of MatuDB Auth into account error codes. */
function authFailure(err, rejected) {
  if (!(err instanceof MatuDBError)) return err;
  if (err.status === 429) return new AccountError('rate_limited');
  if (KEY_PROBLEM.test(err.message) || err.status >= 500) return err;
  if ([400, 401, 403, 404, 422].includes(err.status)) {
    if (DISABLED_MESSAGE.test(err.message)) return new AccountError('account_disabled');
    if (rejected === 'register' && /password|contrase/i.test(err.message)) return new AccountError('weak_password');
    if (rejected === 'login') return new AccountError('invalid_credentials');
  }
  return err;
}

function fallbackName(user, email) {
  for (const candidate of [user.name, email.split('@')[0], email]) {
    const clean = String(candidate || '').trim().slice(0, 80).trim();
    if (clean.length >= 2) return clean;
  }
  return 'Usuario';
}

class AccountService {
  constructor({ db, tokenSecret, accessTtl, refreshTtl, termsVersion, log = () => {} }) {
    this.db = db;
    this.secret = tokenSecret;
    this.accessMs = accessTtl * 1000;
    this.refreshMs = refreshTtl * 1000;
    this.termsVersion = termsVersion;
    this.log = log;
    this.locks = new Map();
    this.listeners = [];
  }

  /** Notified with { accountId, sessionId?, deviceId?, all? } whenever access is withdrawn. */
  onRevoke(listener) {
    this.listeners.push(listener);
  }

  revoked(event) {
    for (const listener of this.listeners) listener(event);
  }

  /** Runs tasks for the same key one after another within this process. */
  serial(key, task) {
    const previous = this.locks.get(key) || Promise.resolve();
    const run = previous.catch(() => {}).then(task);
    this.locks.set(key, run);
    const done = () => { if (this.locks.get(key) === run) this.locks.delete(key); };
    run.then(done, done);
    return run;
  }

  audit(event, accountId, ctx, details = {}) {
    this.db.insert('audit_events', { account_id: accountId, event, ip_address: ctx.ip, details })
      .catch((err) => this.log('warn', `audit ${event} failed: ${err.message}`));
  }

  sign({ sid, aid, exp }) {
    const payload = Buffer.from(JSON.stringify({ sid, aid, exp })).toString('base64url');
    const mac = crypto.createHmac('sha256', this.secret).update(`mv1.${payload}`).digest('base64url');
    return `mv1.${payload}.${mac}`;
  }

  verify(token, { allowExpired = false } = {}) {
    const [version, payload, mac, extra] = String(token || '').split('.');
    if (version !== 'mv1' || !payload || !mac || extra !== undefined) throw new AccountError('unauthorized');
    const expected = crypto.createHmac('sha256', this.secret).update(`mv1.${payload}`).digest();
    const given = Buffer.from(mac, 'base64url');
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) throw new AccountError('unauthorized');
    let claims;
    try { claims = JSON.parse(Buffer.from(payload, 'base64url').toString()); } catch { throw new AccountError('unauthorized'); }
    if (!allowExpired && !(claims.exp > Date.now())) throw new AccountError('unauthorized');
    return claims;
  }

  /** Writes the accounts row for a MatuDB Auth user and confirms it was stored. */
  async ensureAccount(user, { email, name, language, termsVersion }) {
    const existing = await this.db.one('accounts', { id: user.id });
    if (existing) return existing;
    const now = iso();
    const row = {
      id: user.id,
      email,
      name,
      status: 'active',
      language,
      terms_version: termsVersion,
      terms_accepted_at: now,
      created_at: now,
      updated_at: now,
    };
    let failure;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await this.db.insert('accounts', row);
      } catch (err) {
        failure = err;
      }
      const saved = await this.db.one('accounts', { id: user.id }).catch((err) => { failure = err; return null; });
      if (saved) return saved;
      if (failure instanceof MatuDBError && failure.conflict) break;
    }
    this.log('error', `MatuDB Auth user ${user.id} could not be stored in accounts: ${failure?.message || 'row not found'}`);
    if (failure instanceof MatuDBError && failure.conflict) throw new AccountError('email_taken');
    throw new AccountError('server');
  }

  async register(input, ctx) {
    const name = validate(() => rules.fullName(input.name), 'invalid_request');
    const email = validate(() => rules.email(input.email), 'invalid_request');
    const password = validate(() => rules.newPassword(input.password), 'weak_password');
    if (input.acceptTerms !== true) throw new AccountError('invalid_request');
    const language = LANGUAGES.includes(input.language) ? input.language : 'es';

    return this.serial(`email:${email}`, async () => {
      // Checking the table first also proves it is reachable before creating the Auth user.
      if (await this.db.one('accounts', { email })) throw new AccountError('email_taken');

      let user;
      try {
        user = await this.db.register({ email, password, name });
      } catch (err) {
        if (!(err instanceof MatuDBError) || err.status >= 500 || KEY_PROBLEM.test(err.message)) throw err;
        if (!err.conflict && err.status !== 400) throw authFailure(err, 'register');
        // An Auth user without an accounts row is finished here, only for whoever knows its password.
        try {
          user = await this.db.login({ email, password });
        } catch {
          if (err.conflict) throw new AccountError('email_taken');
          throw authFailure(err, 'register');
        }
      }
      if (isDisabled(user)) throw new AccountError('account_disabled');

      const account = await this.ensureAccount(user, { email, name, language, termsVersion: this.termsVersion });
      this.audit('account.registered', account.id, ctx);
      return this.start(account, ctx);
    });
  }

  async login(input, ctx) {
    const email = validate(() => rules.email(input.email), 'invalid_credentials');
    const password = validate(() => rules.password(input.password), 'invalid_credentials');
    return this.serial(`email:${email}`, async () => {
      let user;
      try {
        user = await this.db.login({ email, password });
      } catch (err) {
        throw authFailure(err, 'login');
      }
      if (isDisabled(user)) throw new AccountError('account_disabled');

      const account = (await this.db.one('accounts', { id: user.id }))
        || await this.ensureAccount(user, {
          email, name: fallbackName(user, email), language: 'es', termsVersion: 'unrecorded',
        });
      const session = await this.start(account, ctx);
      this.audit('auth.login', account.id, ctx);
      return session;
    });
  }

  async start(account, ctx) {
    if (account.status !== 'active') throw new AccountError('account_disabled');
    const now = Date.now();
    const session = {
      id: crypto.randomUUID(),
      account_id: account.id,
      user_agent: ctx.userAgent || null,
      ip_address: ctx.ip,
      created_at: iso(now),
      last_seen_at: iso(now),
      expires_at: iso(now + this.refreshMs),
    };
    await this.db.insert('auth_sessions', session);
    try {
      const tokens = await this.issue(session, account);
      await this.db.update('accounts', { id: account.id }, { last_login_at: iso(now) })
        .catch((err) => this.log('warn', `last_login_at update failed: ${err.message}`));
      return tokens;
    } catch (err) {
      await this.revokeSession(session.id, 'logout').catch(() => {});
      throw err;
    }
  }

  async issue(session, account) {
    const now = Date.now();
    const sessionEnd = Date.parse(session.expires_at);
    const exp = Math.min(now + this.accessMs, sessionEnd);
    const refreshToken = crypto.randomBytes(32).toString('base64url');
    await this.db.insert('refresh_tokens', {
      id: crypto.randomUUID(),
      session_id: session.id,
      token_hash: sha256(refreshToken),
      created_at: iso(now),
      expires_at: iso(sessionEnd),
    });
    return {
      token: this.sign({ sid: session.id, aid: String(account.id), exp }),
      expiresAt: iso(exp),
      refreshToken,
      user: publicUser(account),
    };
  }

  /** Resolves an access token to its live account session. */
  async authenticate(token) {
    const claims = this.verify(token);
    return this.load(claims.sid, claims.aid);
  }

  async load(sessionId, accountId) {
    const session = await this.db.one('auth_sessions', { id: sessionId });
    if (!session || (accountId && String(session.account_id) !== accountId)) throw new AccountError('unauthorized');
    if (session.revoked_at) throw new AccountError('session_revoked');
    if (!(Date.parse(session.expires_at) > Date.now() + 1000)) throw new AccountError('unauthorized');
    const account = await this.db.one('accounts', { id: session.account_id });
    if (!account) throw new AccountError('unauthorized');
    if (account.status !== 'active') throw new AccountError('account_disabled');
    return { session, account };
  }

  async session(token) {
    const claims = this.verify(token);
    const { session, account } = await this.load(claims.sid, claims.aid);
    if (Date.now() - Date.parse(session.last_seen_at) > 60_000) {
      this.db.update('auth_sessions', { id: session.id }, { last_seen_at: iso() }).catch(() => {});
    }
    return { user: publicUser(account), expiresAt: iso(claims.exp) };
  }

  async refresh(input, ctx) {
    const token = input.refreshToken;
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{40,64}$/.test(token)) throw new AccountError('unauthorized');
    const hash = sha256(token);
    const found = await this.db.one('refresh_tokens', { token_hash: hash });
    if (!found) throw new AccountError('unauthorized');

    return this.serial(`session:${found.session_id}`, async () => {
      const current = await this.db.one('refresh_tokens', { id: found.id });
      if (!current) throw new AccountError('unauthorized');
      if (current.used_at) {
        const result = await this.db.one('auth_sessions', { id: current.session_id });
        if (result && !result.revoked_at) {
          await this.revokeSession(current.session_id, 'token_reuse');
          this.revoked({ accountId: String(result.account_id), sessionId: current.session_id });
          this.audit('auth.token_reuse', result.account_id, ctx);
        }
        throw new AccountError('session_revoked');
      }
      if (!(Date.parse(current.expires_at) > Date.now())) throw new AccountError('unauthorized');
      const { session, account } = await this.load(current.session_id);
      const now = iso();
      await this.db.update('refresh_tokens', { id: current.id }, { used_at: now });
      const tokens = await this.issue(session, account);
      this.db.update('auth_sessions', { id: session.id }, { last_seen_at: now }).catch(() => {});
      return tokens;
    });
  }

  revokeSession(id, reason) {
    return this.db.update('auth_sessions', { id }, { revoked_at: iso(), revoked_reason: reason });
  }

  async logout(token, ctx) {
    const claims = this.verify(token, { allowExpired: true });
    await this.serial(`session:${claims.sid}`, async () => {
      const session = await this.db.one('auth_sessions', { id: claims.sid });
      if (!session || session.revoked_at) return;
      await this.revokeSession(session.id, 'logout');
      this.revoked({ accountId: String(session.account_id), sessionId: session.id });
      this.audit('auth.logout', session.account_id, ctx);
    });
  }

  async revokeAll(token, ctx) {
    const { session, account } = await this.authenticate(token);
    const active = (await this.activeSessions(account.id)).filter((row) => row.id !== session.id);
    for (const id of [session.id, ...active.map((row) => row.id)]) {
      await this.serial(`session:${id}`, () => this.revokeSession(id, 'revoke_all'));
    }
    this.revoked({ accountId: String(account.id), all: true });
    this.audit('auth.revoke_all', account.id, ctx, { count: active.length + 1 });
  }

  async activeSessions(accountId) {
    const seen = new Set();
    const active = [];
    for (let offset = 0; ; offset += 100) {
      const page = await this.db.page('auth_sessions', { account_id: accountId }, offset, 100);
      const fresh = page.filter((row) => !seen.has(row.id));
      if (page.length && !fresh.length) throw new AccountError('server');
      for (const row of fresh) {
        seen.add(row.id);
        if (!row.revoked_at && Date.parse(row.expires_at) > Date.now()) active.push(row);
      }
      if (page.length < 100) break;
    }
    return active;
  }

  async changePassword(token, input, ctx) {
    const { session, account } = await this.authenticate(token);
    const current = validate(() => rules.password(input.current), 'wrong_password');
    const next = validate(() => rules.newPassword(input.next), 'weak_password');
    if (current === next) throw new AccountError('same_password');
    let change;
    try {
      change = await this.db.changePassword({ email: account.email, current, next });
    } catch (err) {
      const mapped = authFailure(err, 'login');
      if (mapped.code === 'invalid_credentials') throw new AccountError('wrong_password');
      throw mapped;
    }
    if (change.user.id !== String(account.id)) throw new AccountError('server');
    try {
      await change.apply();
    } catch (err) {
      throw authFailure(err, 'register');
    }
    await this.db.update('accounts', { id: account.id }, { updated_at: iso() }).catch(() => {});
    for (const row of await this.activeSessions(account.id)) {
      if (row.id === session.id) continue;
      await this.serial(`session:${row.id}`, () => this.revokeSession(row.id, 'password_change'));
      this.revoked({ accountId: String(account.id), sessionId: row.id });
    }
    this.audit('auth.password_changed', account.id, ctx);
  }

  async resetPassword(input) {
    const email = validate(() => rules.email(input.email), 'invalid_request');
    try {
      await this.db.recover(email);
    } catch (err) {
      if (err instanceof MatuDBError && err.status === 429) throw new AccountError('rate_limited');
      if (err instanceof MatuDBError && err.status === 404 && /user|email|usuario|correo/i.test(err.message) && !KEY_PROBLEM.test(err.message)) return;
      throw err;
    }
  }
}

module.exports = { AccountService };

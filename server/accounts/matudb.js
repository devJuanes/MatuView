'use strict';

const { QueryBuilder } = require('@devjuanes/matuclient');

const TIMEOUT_MS = 6000;

class MatuDBError extends Error {
  constructor(status, message, payload = null) {
    super(message || `MatuDB error ${status}`);
    this.name = 'MatuDBError';
    this.status = status;
    this.payload = payload;
  }

  get conflict() {
    return this.status === 409 || /23505|duplicate|unique constraint|already|ya (existe|est[aá]|se encuentra)|en uso|in use|taken/i.test(this.message);
  }
}

function withTimeout(promise) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new MatuDBError(504, 'MatuDB timeout')), TIMEOUT_MS);
  });
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer));
}

/** Server-side access to MatuDB Auth and tables. */
class MatuDB {
  constructor({ url, projectId, apiKey, schema = 'main' }, fetchImpl = fetch) {
    this.config = {
      url: url.replace(/\/+$/, ''),
      projectId: encodeURIComponent(projectId),
      apiKey,
      schema,
      useSupabase: false,
    };
    // Table queries only; the SDK's stateful auth manager is not suited to a shared server.
    this.client = { from: (table) => new QueryBuilder(table, this.config) };
    this.fetch = fetchImpl;
  }

  // Auth calls go straight to the endpoints used by @devjuanes/matuclient
  // so the HTTP status is preserved and no shared session is stored.
  async auth(endpoint, body, { method = 'POST', bearer } = {}) {
    let res;
    try {
      const headers = { 'content-type': 'application/json', apikey: this.config.apiKey };
      if (bearer) headers.authorization = `Bearer ${bearer}`;
      res = await this.fetch(`${this.config.url}/api/projects/${this.config.projectId}/auth/${endpoint}`, {
        method,
        headers,
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      throw new MatuDBError(503, `MatuDB unreachable (${err.name})`);
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json?.success === false) {
      const message = json?.message || json?.error?.message || (typeof json?.error === 'string' ? json.error : '');
      throw new MatuDBError(res.ok ? 400 : res.status, String(message || ''), json);
    }
    return json?.data ?? json;
  }

  static user(data) {
    const user = data?.user;
    if (!user || user.id === undefined || user.id === null || user.id === '') {
      throw new MatuDBError(502, 'MatuDB auth response without user');
    }
    return { ...user, id: String(user.id) };
  }

  async register({ email, password, name }) {
    return MatuDB.user(await this.auth('register', { email, password, name }));
  }

  async login({ email, password }) {
    return MatuDB.user(await this.auth('login', { email, password }));
  }

  /** Re-authenticates with the current password and replaces it. */
  async changePassword({ email, current, next }) {
    const data = await this.auth('login', { email, password: current });
    const user = MatuDB.user(data);
    const token = data.token;
    if (typeof token !== 'string' || !token) throw new MatuDBError(502, 'MatuDB auth response without token');
    return {
      user,
      apply: () => this.auth('user', { password: next }, { method: 'PATCH', bearer: token }),
    };
  }

  async recover(email) {
    // The response is intentionally discarded: it must never reach the desktop client.
    await this.auth('recover', { email });
  }

  async query(builder) {
    const result = await withTimeout(builder);
    if (result.error) {
      const status = Number(result.error.code || result.status) || 503;
      throw new MatuDBError(status, String(result.error.message || ''));
    }
    return result.data;
  }

  async find(table, filters, limit = 100) {
    let q = this.client.from(table).select('*');
    for (const [column, value] of Object.entries(filters)) q = q.eq(column, value);
    const rows = await this.query(q.limit(limit));
    if (!Array.isArray(rows)) throw new MatuDBError(502, 'Unexpected MatuDB rows');
    return rows;
  }

  async page(table, filters, offset, size) {
    let q = this.client.from(table).select('*');
    for (const [column, value] of Object.entries(filters)) q = q.eq(column, value);
    const rows = await this.query(q.order('created_at', { ascending: false }).range(offset, offset + size - 1));
    if (!Array.isArray(rows)) throw new MatuDBError(502, 'Unexpected MatuDB rows');
    return rows;
  }

  async recent(table, filters, column, limit = 100) {
    let q = this.client.from(table).select('*');
    for (const [key, value] of Object.entries(filters)) q = q.eq(key, value);
    const rows = await this.query(q.order(column, { ascending: false }).limit(limit));
    if (!Array.isArray(rows)) throw new MatuDBError(502, 'Unexpected MatuDB rows');
    return rows;
  }

  async whereIn(table, column, values) {
    if (!values.length) return [];
    if (!values.every((value) => /^[A-Za-z0-9_-]+$/.test(String(value)))) throw new Error('Invalid IN filter');
    const rows = await this.query(this.client.from(table).select('*').in(column, values).limit(values.length));
    if (!Array.isArray(rows)) throw new MatuDBError(502, 'Unexpected MatuDB rows');
    return rows;
  }

  async one(table, filters) {
    const [row] = await this.find(table, filters, 1);
    return row || null;
  }

  async insert(table, row) {
    const rows = await this.query(this.client.from(table).insert(row));
    const saved = Array.isArray(rows) ? rows[0] : rows;
    return saved && typeof saved === 'object' ? { ...row, ...saved } : row;
  }

  /** Equality filters only: the SDK silently drops any other operator on update. */
  async update(table, filters, changes) {
    const entries = Object.entries(filters);
    if (!entries.length || entries.some(([, value]) => value === undefined || value === null || value === '')) {
      throw new Error('Refusing unfiltered update');
    }
    let q = this.client.from(table);
    for (const [column, value] of entries) q = q.eq(column, value);
    return this.query(q.update(changes));
  }

  async remove(table, filters) {
    const entries = Object.entries(filters);
    if (!entries.length || entries.some(([, value]) => value === undefined || value === null || value === '')) {
      throw new Error('Refusing unfiltered delete');
    }
    let q = this.client.from(table);
    for (const [column, value] of entries) q = q.eq(column, value);
    return this.query(q.delete());
  }
}

module.exports = { MatuDB, MatuDBError };

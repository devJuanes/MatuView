'use strict';

const net = require('node:net');
const { AccountError } = require('./errors');
const { AccountService } = require('./service');
const { DeviceDirectory } = require('./devices');
const { ConnectionHistory } = require('./history');
const { MatuDB, MatuDBError } = require('./matudb');

const MAX_BODY = 8 * 1024;
const PREFIX = '/v1/auth/';

const ROUTES = {
  'login': { method: 'POST', body: true, limit: [10, 60_000], run: (s, r) => s.login(r.body, r.ctx) },
  'register': { method: 'POST', body: true, limit: [5, 60_000], status: 201, run: (s, r) => s.register(r.body, r.ctx) },
  'session': { method: 'GET', limit: [120, 60_000], run: (s, r) => s.session(r.token, r.ctx) },
  'refresh': { method: 'POST', body: true, limit: [30, 60_000], run: (s, r) => s.refresh(r.body, r.ctx) },
  'logout': { method: 'POST', limit: [30, 60_000], run: (s, r) => s.logout(r.token, r.ctx) },
  'sessions/revoke': { method: 'POST', limit: [10, 60_000], run: (s, r) => s.revokeAll(r.token, r.ctx) },
  'password': { method: 'POST', body: true, limit: [5, 5 * 60_000], run: (s, r) => s.changePassword(r.token, r.body, r.ctx) },
  'devices': {
    method: 'GET', limit: [60, 60_000],
    run: async (s, r) => {
      const { session, account } = await s.authenticate(r.token);
      const devices = await r.directory.list(account.id);
      return {
        current: session.device_id || null,
        devices: devices.map((d) => ({ ...d, online: r.isOnline(d.id, String(account.id)) })),
      };
    },
  },
  'devices/revoke': {
    method: 'POST', body: true, limit: [10, 60_000],
    run: async (s, r) => {
      const { session, account } = await s.authenticate(r.token);
      const id = r.body.id;
      if (typeof id !== 'string' || !/^[1-9]\d{8}$/.test(id) || id === session.device_id) throw new AccountError('invalid_request');
      await r.directory.revoke(account.id, id, r.ctx);
    },
  },
  'history': {
    method: 'GET', limit: [60, 60_000],
    run: async (s, r) => {
      const { session, account } = await s.authenticate(r.token);
      return { entries: await new ConnectionHistory(s.db).list(account.id, session.device_id) };
    },
  },
  'history/hide': {
    method: 'POST', body: true, limit: [60, 60_000],
    run: async (s, r) => {
      const { session, account } = await s.authenticate(r.token);
      if (r.body.all !== true && typeof r.body.id !== 'string') throw new AccountError('invalid_request');
      await new ConnectionHistory(s.db).hide(account.id, session.device_id, r.body.all === true ? undefined : r.body.id);
    },
  },
  'password-reset': { method: 'POST', body: true, limit: [3, 5 * 60_000], run: (s, r) => s.resetPassword(r.body, r.ctx) },
};

class RateLimiter {
  constructor() {
    this.buckets = new Map();
  }

  hit(key, max, windowMs) {
    const now = Date.now();
    if (this.buckets.size > 10_000) {
      for (const [k, b] of this.buckets) if (b.reset <= now) this.buckets.delete(k);
    }
    let bucket = this.buckets.get(key);
    if (!bucket || bucket.reset <= now) {
      bucket = { count: 0, reset: now + windowMs };
      this.buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > max) throw new AccountError('rate_limited');
  }
}

function clientIp(req, trustProxy) {
  let ip = req.socket.remoteAddress || '';
  const forwarded = req.headers['x-forwarded-for'];
  if (trustProxy && typeof forwarded === 'string') ip = forwarded.split(',').pop().trim();
  ip = ip.replace(/^::ffff:/i, '').split('%')[0];
  return net.isIP(ip) ? ip : null;
}

function readBody(req) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) {
    return Promise.reject(new AccountError('invalid_request'));
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new AccountError('invalid_request'));
        req.resume();
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('error', reject);
    req.on('end', () => {
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('body');
        resolve(body);
      } catch {
        reject(new AccountError('invalid_request'));
      }
    });
  });
}

function send(res, status, data) {
  if (res.headersSent) return;
  if (data === undefined) {
    res.writeHead(204, { 'cache-control': 'no-store' });
    return res.end();
  }
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}

/** Creates the HTTP handler for /v1/auth/*. `enabled` is false when MatuDB is not configured. */
function createAccountHandler(config, log = () => {}, hooks = {}) {
  const accounts = config.accounts;
  let service = null;
  let directory = null;
  if (accounts?.enabled) {
    service = new AccountService({ db: new MatuDB(accounts.matudb), ...accounts.session, log });
    directory = new DeviceDirectory(service, { legacy: hooks.legacy });
  }
  const limiter = new RateLimiter();

  async function handle(req, res) {
    try {
      const path = req.url.split('?')[0].slice(PREFIX.length);
      const route = Object.hasOwn(ROUTES, path) ? ROUTES[path] : null;
      if (!route) return send(res, 404, { error: { code: 'not_found' } });
      if (route.method !== req.method) return send(res, 405, { error: { code: 'method_not_allowed' } });
      if (req.headers.origin) return send(res, 403, { error: { code: 'forbidden' } });
      if (!service) throw new AccountError('unavailable');

      const ip = clientIp(req, accounts.trustProxy);
      limiter.hit(`${path}:${ip}`, ...route.limit);
      const ctx = { ip, userAgent: String(req.headers['user-agent'] || '').replace(/[^\x20-\x7e]/g, '').slice(0, 256) };
      const body = route.body ? await readBody(req) : {};
      if ((path === 'login' || path === 'password-reset') && typeof body.email === 'string') {
        limiter.hit(`${path}:email:${body.email.trim().toLowerCase().slice(0, 254)}`, route.limit[0], route.limit[1] * 2);
      }
      const token = /^Bearer (\S{1,4096})$/i.exec(req.headers.authorization || '')?.[1] || '';
      send(res, route.status || 200, await route.run(service, { body, token, ctx, directory, isOnline: hooks.isOnline || (() => false) }));
    } catch (err) {
      if (err instanceof AccountError && err.code !== 'server') return send(res, err.status, { error: { code: err.code } });
      const source = err instanceof MatuDBError ? `MatuDB ${err.status} ` : '';
      log('error', `accounts ${req.method} ${req.url}: ${source}${err.message}`);
      send(res, 502, { error: { code: 'server' } });
    }
  }

  return {
    enabled: Boolean(service),
    service,
    directory,
    matches: (url) => typeof url === 'string' && url.startsWith(PREFIX),
    handle,
  };
}

module.exports = { createAccountHandler, clientIp };

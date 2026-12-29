'use strict';

const http = require('node:http');
const crypto = require('node:crypto');

const KEY = 'service_test_key';
const UNIQUE = { devices: ['id', 'public_key'], remote_sessions: ['request_id'], accounts: ['id', 'email'], auth_sessions: ['id'], refresh_tokens: ['id', 'token_hash'] };

/** In-memory stand-in that speaks the HTTP protocol of @devjuanes/matuclient. */
function fakeMatuDB() {
  const users = new Map();
  const tables = { accounts: [], auth_sessions: [], refresh_tokens: [], audit_events: [], devices: [], account_devices: [], remote_sessions: [], app_releases: [] };
  const state = { failAccounts: 0, recovered: [] };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      const body = raw ? JSON.parse(raw) : {};
      const reply = (status, data) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data));
      if (req.headers.apikey !== KEY) return reply(401, { message: 'Invalid API key' });
      const [, , , project, kind, name] = url.pathname.split('/');
      if (project !== 'proj') return reply(404, { message: 'Project not found' });
      const authOk = (u) => reply(200, { data: { user: { id: u.id, email: u.email, name: u.name, role: 'user' }, token: `a.${Buffer.from(u.email).toString('base64')}.b` } });
      if (kind === 'auth') {
        if (name === 'register') {
          if (users.has(body.email)) return reply(409, { message: 'Email already registered' });
          const u = { id: crypto.randomUUID(), email: body.email, password: body.password, name: body.name };
          users.set(u.email, u);
          return authOk(u);
        }
        if (name === 'login') {
          const u = users.get(body.email);
          return u && u.password === body.password ? authOk(u) : reply(401, { message: 'Invalid credentials' });
        }
        if (name === 'user' && req.method === 'PATCH') {
          const token = String(req.headers.authorization || '').split('.')[1] || '';
          const u = users.get(Buffer.from(token, 'base64').toString());
          if (!u) return reply(401, { message: 'Unauthorized' });
          u.password = body.password;
          return reply(200, { data: { user: { id: u.id, email: u.email } } });
        }
        if (name === 'recover') {
          state.recovered.push(body.email);
          return reply(200, { data: { token: 'reset-secret' } });
        }
      }
      const rows = tables[name];
      if (kind !== 'data' || !rows) return reply(404, { message: 'relation does not exist' });
      if (req.headers['x-matudb-schema'] !== 'main') return reply(400, { message: 'schema' });
      if (req.method === 'GET') {
        let out = rows;
        for (const [col, val] of url.searchParams) {
          if (val.startsWith('eq.')) out = out.filter((r) => String(r[col]) === val.slice(3));
          if (val.startsWith('in.(')) {
            const set = val.slice(4, -1).split(',');
            out = out.filter((r) => set.includes(String(r[col])));
          }
        }
        const offset = Number(url.searchParams.get('offset') || 0);
        const limit = Number(url.searchParams.get('limit') || 100);
        return reply(200, { data: { rows: out.slice(offset, offset + limit) } });
      }
      if (req.method === 'POST') {
        if (name === 'accounts' && state.failAccounts > 0) {
          state.failAccounts -= 1;
          return reply(500, { message: 'boom' });
        }
        if ((UNIQUE[name] || []).some((c) => rows.some((r) => r[c] === body[c]))) return reply(400, { message: 'duplicate key value' });
        if (name === 'account_devices' && rows.some((r) => r.account_id === body.account_id && r.device_id === body.device_id)) return reply(400, { message: 'duplicate key value' });
        if (name === 'refresh_tokens' && rows.some((r) => r.session_id === body.session_id && !r.used_at)) return reply(400, { message: 'duplicate key value' });
        rows.push({ ...body });
        return reply(201, { data: { rows: [body] } });
      }
      if (req.method === 'PUT') {
        const hit = rows.filter((r) => Object.entries(body.filters).every(([c, v]) => r[c] === v));
        hit.forEach((r) => Object.assign(r, body.data));
        return reply(200, { data: { rows: hit } });
      }
      if (req.method === 'DELETE') {
        const match = (r) => Object.entries(body.filters).every(([c, v]) => r[c] === v);
        const hit = rows.filter(match);
        tables[name] = rows.filter((r) => !match(r));
        return reply(200, { data: { rows: hit } });
      }
      reply(405, { message: 'nope' });
    });
  });
  return { server, users, tables, state };
}

module.exports = { fakeMatuDB, KEY };

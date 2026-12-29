'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { AccountStore } = require('../src/main/core/account-store');
const { SecretStore } = require('../src/main/core/secret-store');
const { HttpAuthProvider, resolveBaseUrl } = require('../src/main/services/auth/provider');
const { AuthService } = require('../src/main/services/auth/auth-service');

const vault = { available: true, encrypt: async (s) => `enc:${Buffer.from(s).toString('hex')}`, decrypt: async (s) => Buffer.from(s.slice(4), 'hex').toString() };
const file = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'matuview-auth-')), 'account.json');
const secretsFile = (f) => path.join(path.dirname(f), 'secrets.json');
const open = async (f) => new AccountStore(f, await new SecretStore(secretsFile(f), vault).load());

test('without a backend no login can succeed', async () => {
  const f = file();
  const auth = new AuthService({ store: await open(f), provider: new HttpAuthProvider('') });
  await assert.rejects(auth.login({ email: 'a@b.co', password: 'secret123' }), { code: 'unavailable' });
  assert.strictEqual(auth.state().authenticated, false);
});

test('auth backend URL must use TLS outside localhost', () => {
  assert.strictEqual(resolveBaseUrl('http://auth.example.com'), null);
  assert.strictEqual(resolveBaseUrl('https://auth.example.com/'), 'https://auth.example.com');
});

test('sessions are restored, validated by the backend and cleared on logout', async (t) => {
  const token = 'tok_0123456789abcdef';
  const user = { id: 'u1', name: 'Ana Ruiz', email: 'ana@example.com' };
  const expiresAt = new Date(Date.now() + 3600_000).toISOString();
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {};
      const reply = (status, data) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data));
      if (req.url === '/v1/auth/login') return body.password === 'correcta1' ? reply(200, { token, expiresAt, user }) : reply(401, { error: { code: 'invalid_credentials' } });
      if (req.url === '/v1/auth/session') return req.headers.authorization === `Bearer ${token}` ? reply(200, { user, expiresAt }) : reply(401, {});
      reply(204, '');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const provider = new HttpAuthProvider(`http://127.0.0.1:${server.address().port}`);
  const f = file();
  const first = new AuthService({ store: await open(f), provider });
  await assert.rejects(first.login({ email: user.email, password: 'mala' }), { code: 'invalid_credentials' });
  const result = await first.login({ email: user.email, password: 'correcta1', remember: true });
  assert.ok(result.authenticated && result.remembered);
  const disk = fs.readFileSync(f, 'utf8') + fs.readFileSync(secretsFile(f), 'utf8');
  assert.ok(!disk.includes(token) && !disk.includes('correcta1'));

  const second = new AuthService({ store: await open(f), provider });
  await second.restore();
  assert.deepStrictEqual(second.state().user, user);
  await second.logout();
  assert.strictEqual((await open(f)).readSession(), null);
});

test('expired sessions are refreshed or dropped, and revocation signs out', async (t) => {
  const user = { id: 'u1', name: 'Ana Ruiz', email: 'ana@example.com' };
  const later = () => new Date(Date.now() + 3600_000).toISOString();
  let mode = 'ok';
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const reply = (status, data) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data));
      const session = { token: 'tok_fresh_0123456789', refreshToken: 'ref_fresh_0123456789', expiresAt: later(), user };
      if (req.url === '/v1/auth/login') return reply(200, session);
      if (mode === 'revoked') return reply(401, { error: { code: 'session_revoked' } });
      if (mode === 'expired') return reply(401, {});
      if (req.url === '/v1/auth/refresh') return reply(200, session);
      if (req.url === '/v1/auth/session') return reply(200, { user, expiresAt: later() });
      reply(204, '');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const provider = new HttpAuthProvider(`http://127.0.0.1:${server.address().port}`);
  const f = file();
  const past = new Date(Date.now() - 1000).toISOString();

  await (await open(f)).saveSession({ token: 'tok_stale_0123456789', refreshToken: 'ref_stale_0123456789', expiresAt: past });
  const renewed = new AuthService({ store: await open(f), provider });
  await renewed.restore();
  assert.strictEqual(renewed.state().authenticated, true);
  assert.strictEqual((await open(f)).readSession().token, 'tok_fresh_0123456789');

  mode = 'revoked';
  await renewed.maintain();
  assert.strictEqual(renewed.state().authenticated, false);
  assert.strictEqual(renewed.state().notice, '@auth.notice.revoked');
  assert.strictEqual((await open(f)).readSession(), null);

  mode = 'expired';
  await (await open(f)).saveSession({ token: 'tok_stale_0123456789', expiresAt: past });
  const expired = new AuthService({ store: await open(f), provider });
  await expired.restore();
  assert.strictEqual(expired.state().authenticated, false);
  assert.strictEqual(expired.state().notice, '@auth.notice.expired');

  mode = 'ok';
  await expired.login({ email: user.email, password: 'whatever1' });
  assert.strictEqual(expired.state().persistent, true);
  await expired.revokeAll();
  assert.strictEqual(expired.state().authenticated, false);
  assert.strictEqual(expired.state().notice, '@auth.notice.allRevoked');
});

test('sessions are not persisted without secure OS storage', async () => {
  const f = file();
  const store = new AccountStore(f, await new SecretStore(secretsFile(f), { available: false }).load());
  assert.strictEqual(await store.saveSession({ token: 'tok_0123456789abcdef', expiresAt: new Date().toISOString() }), false);
  assert.strictEqual(fs.existsSync(secretsFile(f)), false);
});

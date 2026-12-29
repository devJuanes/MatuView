'use strict';

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server/app');
const { loadConfig } = require('../server/config');
const { AccountStore } = require('../src/main/core/account-store');
const { SecretStore } = require('../src/main/core/secret-store');
const { HttpAuthProvider } = require('../src/main/services/auth/provider');
const { AuthService } = require('../src/main/services/auth/auth-service');

const { fakeMatuDB, KEY } = require('./helpers/fake-matudb');

async function setup(t, overrides = {}) {
  const db = fakeMatuDB();
  await new Promise((r) => db.server.listen(0, '127.0.0.1', r));
  const config = loadConfig({
    MATUVIEW_HOST: '127.0.0.1',
    MATUDB_URL: `http://127.0.0.1:${db.server.address().port}`,
    MATUDB_PROJECT_ID: 'proj',
    MATUDB_API_KEY: KEY,
    MATUVIEW_TOKEN_SECRET: 's'.repeat(40),
    ...overrides,
  });
  const app = createServer({ ...config, port: 0, dataDir: null });
  const { port } = await app.listen();
  t.after(async () => {
    await app.close();
    db.server.closeAllConnections();
    db.server.close();
  });
  const base = `http://127.0.0.1:${port}`;
  return { db, base, provider: new HttpAuthProvider(base) };
}

const ana = { name: 'Ana Ruiz', email: 'ana@example.com', password: 'correcta1', acceptTerms: true, language: 'pt' };

test('registration stores the user in MatuDB Auth and in accounts', async (t) => {
  const { db, provider } = await setup(t);
  const session = await provider.register(ana);
  const authUser = db.users.get(ana.email);
  assert.strictEqual(authUser.name, ana.name);
  assert.strictEqual(db.tables.accounts.length, 1);
  const row = db.tables.accounts[0];
  assert.strictEqual(row.id, authUser.id);
  assert.strictEqual(row.name, ana.name);
  assert.strictEqual(row.language, 'pt');
  assert.ok(row.terms_accepted_at && row.last_login_at);
  assert.ok(!JSON.stringify(row).includes(ana.password));
  assert.deepStrictEqual([session.user.id, session.user.name, session.user.email, session.user.status], [authUser.id, ana.name, ana.email, 'active']);
  assert.ok(session.user.createdAt);
  assert.notStrictEqual(db.tables.refresh_tokens[0].token_hash, session.refreshToken);

  await assert.rejects(provider.register(ana), { code: 'email_taken' });
  await assert.rejects(provider.register({ ...ana, email: 'b@example.com', password: 'short' }), { code: 'weak_password' });
  await assert.rejects(provider.login({ email: ana.email, password: 'incorrecta1' }), { code: 'invalid_credentials' });
  const again = await provider.login({ email: ana.email, password: ana.password });
  assert.strictEqual(again.user.id, authUser.id);
  assert.strictEqual(db.tables.accounts.length, 1);
});

test('an Auth user missing from accounts is completed on retry or login', async (t) => {
  const { db, provider } = await setup(t);
  db.state.failAccounts = 2;
  await assert.rejects(provider.register(ana), { code: 'server' });
  assert.ok(db.users.has(ana.email));
  assert.strictEqual(db.tables.accounts.length, 0);
  await assert.rejects(provider.register({ ...ana, password: 'otraclave1' }), { code: 'email_taken' });
  await provider.register(ana);
  assert.strictEqual(db.tables.accounts.length, 1);

  db.users.set('luis@example.com', { id: 'u-luis', email: 'luis@example.com', password: 'correcta1', name: null });
  const luis = await provider.login({ email: 'luis@example.com', password: 'correcta1' });
  assert.strictEqual(luis.user.name, 'luis');
  assert.ok(db.tables.accounts.some((r) => r.id === 'u-luis'));

  db.tables.accounts[0].status = 'disabled';
  await assert.rejects(provider.login({ email: ana.email, password: ana.password }), { code: 'account_disabled' });
});

test('sessions rotate, detect reuse and can be revoked', async (t) => {
  const { db, base, provider } = await setup(t);
  const first = await provider.register(ana);
  assert.strictEqual((await provider.session(first.token)).user.email, ana.email);
  await assert.rejects(provider.session(`${first.token}x`), { code: 'unauthorized' });

  const second = await provider.refresh(first.refreshToken);
  assert.notStrictEqual(second.refreshToken, first.refreshToken);
  await assert.rejects(provider.refresh(first.refreshToken), { code: 'session_revoked' });
  await assert.rejects(provider.session(second.token), { code: 'session_revoked' });
  assert.strictEqual(db.tables.auth_sessions[0].revoked_reason, 'token_reuse');

  const a = await provider.login(ana);
  await provider.logout(a.token);
  await assert.rejects(provider.refresh(a.refreshToken), { code: 'session_revoked' });

  const b = await provider.login(ana);
  const c = await provider.login(ana);
  await provider.revokeAll(b.token);
  await assert.rejects(provider.session(c.token), { code: 'session_revoked' });
  assert.ok(db.tables.auth_sessions.every((s) => s.revoked_at));

  const res = await fetch(`${base}/v1/auth/password-reset`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: ana.email }),
  });
  assert.strictEqual(res.status, 204);
  assert.strictEqual(await res.text(), '');
  assert.deepStrictEqual(db.state.recovered, [ana.email]);

  const browser = await fetch(`${base}/v1/auth/session`, { headers: { origin: 'https://evil.example' } });
  assert.strictEqual(browser.status, 403);
});

test('the desktop auth service works against the accounts API', async (t) => {
  const { provider } = await setup(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matuview-accounts-'));
  const vault = { available: true, encrypt: async (s) => s, decrypt: async (s) => s };
  const open = async () => new AuthService({
    store: new AccountStore(path.join(dir, 'account.json'), await new SecretStore(path.join(dir, 'secrets.json'), vault).load()),
    provider,
  });
  const app = await open();
  assert.ok((await app.register(ana)).authenticated);
  app.session = null;
  clearTimeout(app.timer);
  const reopened = await open();
  await reopened.restore();
  assert.strictEqual(reopened.state().user.email, ana.email);
  await reopened.revokeAll();
  assert.strictEqual(reopened.state().authenticated, false);
});

test('accounts stay disabled without MatuDB and partial config is rejected', async (t) => {
  assert.throws(() => loadConfig({ MATUDB_URL: 'https://db.example.com' }), /MATUDB_PROJECT_ID/);
  assert.throws(() => loadConfig({ MATUDB_URL: 'http://db.example.com', MATUDB_PROJECT_ID: 'p', MATUDB_API_KEY: 'k' }), /https/);
  assert.throws(() => loadConfig({ MATUDB_URL: 'https://db.example.com', MATUDB_PROJECT_ID: 'p', MATUDB_API_KEY: 'k' }), /TOKEN_SECRET/);
  const app = createServer({ ...loadConfig({}), host: '127.0.0.1', port: 0, dataDir: null });
  const { port } = await app.listen();
  t.after(() => app.close());
  const provider = new HttpAuthProvider(`http://127.0.0.1:${port}`);
  await assert.rejects(provider.login(ana), { code: 'unavailable' });
});

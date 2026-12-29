'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { loadConfig } = require('../server/config');
const { safeFileName } = require('../src/main/services/transfers');

const root = path.join(__dirname, '..');
const production = {
  MATUVIEW_ENV: 'production', MATUVIEW_TRUST_PROXY: 'true',
  MATUDB_URL: 'https://db.example.com', MATUDB_PROJECT_ID: 'p', MATUDB_API_KEY: 'k', MATUVIEW_TOKEN_SECRET: 'a'.repeat(40),
  MATUVIEW_STUN_URLS: 'stun:turn.example.com:3478', MATUVIEW_TURN_URLS: 'turn:turn.example.com:3478?transport=udp', MATUVIEW_TURN_SECRET: 'b'.repeat(40),
};

test('production listens privately on 43871', () => {
  const c = loadConfig(production);
  assert.deepStrictEqual([c.host, c.port], ['127.0.0.1', 43871]);
  assert.throws(() => loadConfig({ ...production, MATUVIEW_HOST: '0.0.0.0' }), /127\.0\.0\.1/);
  assert.throws(() => loadConfig({ ...production, MATUVIEW_PORT: '3478' }), /puerto de la API/);
});

test('every environment variable is documented', () => {
  const docs = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
  const files = ['server/config.js', 'server/index.js', 'src/main/core/config.js', 'src/main/core/windowing.js', 'scripts/server-setup.js', 'ecosystem.config.js'];
  for (const file of files) {
    for (const name of new Set(fs.readFileSync(path.join(root, file), 'utf8').match(/(MATUVIEW|MATUDB)_[A-Z_]+/g))) {
      assert.ok(docs.includes(`${name}=`), `${name} falta en .env.example`);
    }
  }
  assert.ok(fs.readFileSync(path.join(root, '.gitignore'), 'utf8').split('\n').includes('.env'));
});

test('coturn configuration is generated from the server environment', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matuview-deploy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = path.join(dir, 'e');
  const out = path.join(dir, 'turn');
  const vars = { ...production, MATUVIEW_TURN_EXTERNAL_IP: '203.0.113.10' };
  fs.writeFileSync(env, Object.entries(vars).map(([k, v]) => `${k}=${v}`).join('\n'));
  execFileSync(process.execPath, [path.join(root, 'scripts/server-setup.js'), 'coturn', out], { env: { ...process.env, MATUVIEW_ENV_FILE: env } });
  const body = fs.readFileSync(out, 'utf8');
  assert.match(body, /^realm=turn\.example\.com$/m);
  assert.match(body, /^no-tls$/m);
  assert.ok(body.includes(`static-auth-secret=${vars.MATUVIEW_TURN_SECRET}`));
});

test('received file names fit on Windows and Linux', () => {
  assert.ok(Buffer.byteLength(safeFileName(`${'文'.repeat(150)}.txt`)) <= 200);
  assert.strictEqual(safeFileName('CON .txt'), '_CON .txt');
});

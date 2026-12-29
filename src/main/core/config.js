'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');
const { validateServerUrl } = require('../../shared/protocol');
const official = require('./official.json');

// The only overrides a development build accepts. Server credentials in .env are never read here.
const DEV_KEYS = ['MATUVIEW_SERVER_URL', 'MATUVIEW_AUTH_URL', 'MATUVIEW_RELAY_ONLY', 'MATUVIEW_PORT'];
const LOCAL = { signaling: 'ws://127.0.0.1:4400', accounts: 'http://127.0.0.1:4400' };

function accountsFromSignaling(signaling) {
  if (!signaling) return '';
  const url = new URL(signaling);
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
  url.pathname = '/';
  url.search = '';
  return url.href.replace(/\/+$/, '');
}

/** Checks release endpoints and fills the account URL from the signaling URL when omitted. */
function releaseEndpoints(source) {
  const signaling = String(source?.signaling || '').trim();
  if (!/^wss:\/\//i.test(signaling)) throw new Error('The official signaling endpoint must use wss://.');
  const url = validateServerUrl(signaling);
  const accounts = String(source.accounts || '').trim() || accountsFromSignaling(url);
  let parsed;
  try { parsed = new URL(accounts); } catch { throw new Error('The official account endpoint is invalid.'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error('The official account endpoint must use https://.');
  return { signaling: url, accounts };
}

function devOverrides(env, envFile) {
  let file = {};
  try { file = parseEnv(fs.readFileSync(envFile, 'utf8')); } catch { /* optional */ }
  const pick = (key) => (env[key] || file[key] || '').trim();
  const out = Object.fromEntries(DEV_KEYS.map((key) => [key, pick(key)]));
  if (env.MATUVIEW_SERVER_URL && !env.MATUVIEW_AUTH_URL) out.MATUVIEW_AUTH_URL = '';
  return out;
}

function resolveConfig({ packaged, env = process.env, source = official, envFile = path.join(__dirname, '..', '..', '..', '.env') }) {
  const website = String(source.website || '');
  const updateKey = String(source.updateKey || '');
  if (packaged) {
    return { ...releaseEndpoints(source), website, updateKey, development: false, relayOnly: false };
  }
  const dev = devOverrides(env, envFile);
  const local = /^\d{2,5}$/.test(dev.MATUVIEW_PORT) ? `ws://127.0.0.1:${dev.MATUVIEW_PORT}` : LOCAL.signaling;
  const signaling = validateServerUrl(dev.MATUVIEW_SERVER_URL || source.signaling || local);
  const accounts = dev.MATUVIEW_AUTH_URL || (dev.MATUVIEW_SERVER_URL ? '' : source.accounts) || accountsFromSignaling(signaling);
  return { signaling, accounts, website, updateKey, development: true, relayOnly: dev.MATUVIEW_RELAY_ONLY === '1' };
}

module.exports = { resolveConfig, releaseEndpoints, accountsFromSignaling };

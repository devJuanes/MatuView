'use strict';

const path = require('node:path');
const { STUN_URL, TURN_URL } = require('../src/shared/protocol');

function list(value, fallback) {
  if (value === undefined) return fallback;
  return value.split(',').map((item) => item.trim()).filter(Boolean);
}

function loadAccounts(env) {
  const matudb = {
    url: (env.MATUDB_URL || '').trim(),
    projectId: (env.MATUDB_PROJECT_ID || '').trim(),
    apiKey: (env.MATUDB_API_KEY || '').trim(),
    schema: (env.MATUDB_SCHEMA || '').trim() || 'main',
  };
  if (!matudb.url && !matudb.projectId && !matudb.apiKey) return { enabled: false };
  const missing = [['MATUDB_URL', matudb.url], ['MATUDB_PROJECT_ID', matudb.projectId], ['MATUDB_API_KEY', matudb.apiKey]]
    .filter(([, value]) => !value).map(([name]) => name);
  if (missing.length) throw new Error(`Faltan variables de MatuDB: ${missing.join(', ')}`);
  if (env.MATUDB_USE_SUPABASE === 'true') throw new Error('MATUDB_USE_SUPABASE debe ser false: MatuView usa MatuDB.');
  let url;
  try { url = new URL(matudb.url); } catch { throw new Error('MATUDB_URL no es una URL válida.'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error('MATUDB_URL debe usar https:// (http:// solo en localhost).');
  }
  const tokenSecret = env.MATUVIEW_TOKEN_SECRET || '';
  if (tokenSecret.length < 32 || /generate-with|CHANGE_ME/.test(tokenSecret)) throw new Error('MATUVIEW_TOKEN_SECRET debe tener al menos 32 caracteres (openssl rand -hex 32).');
  const accessTtl = Number(env.MATUVIEW_ACCESS_TTL || 900);
  const refreshTtl = Number(env.MATUVIEW_REFRESH_TTL || 30 * 24 * 3600);
  if (!(accessTtl >= 60 && accessTtl <= 86400)) throw new Error('MATUVIEW_ACCESS_TTL debe estar entre 60 y 86400.');
  if (!(refreshTtl >= accessTtl && refreshTtl <= 365 * 86400)) throw new Error('MATUVIEW_REFRESH_TTL fuera de rango.');
  return {
    enabled: true,
    matudb,
    trustProxy: env.MATUVIEW_TRUST_PROXY === 'true',
    session: { tokenSecret, accessTtl, refreshTtl, termsVersion: env.MATUVIEW_TERMS_VERSION || '1.0' },
  };
}

const PRODUCTION_PORT = 43871;
const DEVELOPMENT_PORT = 4400;

function icePort(url) {
  const host = url.replace(/^[^:]+:/, '').split('?')[0];
  const m = /(?:^|[^:]):(\d+)$/.exec(host.replace(/^\[[^\]]*\]/, 'ip'));
  return m ? Number(m[1]) : /^(turns|stuns):/i.test(url) ? 5349 : 3478;
}

function loadConfig(env = process.env) {
  const environment = env.MATUVIEW_ENV || 'development';
  if (!['development', 'production'].includes(environment)) throw new Error('MATUVIEW_ENV debe ser development o production.');
  const production = environment === 'production';
  const config = {
    host: env.MATUVIEW_HOST || (production ? '127.0.0.1' : '0.0.0.0'),
    port: Number(env.MATUVIEW_PORT || (production ? PRODUCTION_PORT : DEVELOPMENT_PORT)),
    dataDir: env.MATUVIEW_DATA_DIR || path.join(__dirname, 'data'),
    tlsCert: env.MATUVIEW_TLS_CERT || '',
    tlsKey: env.MATUVIEW_TLS_KEY || '',
    // Public STUN is only a development fallback. Production must use MatuByte's own servers.
    stunUrls: list(env.MATUVIEW_STUN_URLS, production ? [] : ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478']),
    turnUrls: list(env.MATUVIEW_TURN_URLS, []),
    turnSecret: env.MATUVIEW_TURN_SECRET || '',
    turnTtl: Number(env.MATUVIEW_TURN_TTL || 3600),
    requestTimeoutMs: Number(env.MATUVIEW_REQUEST_TIMEOUT_MS || 45000),
    maxConnections: Number(env.MATUVIEW_MAX_CONNECTIONS || 1000),
    maxPerIp: Number(env.MATUVIEW_MAX_PER_IP || 40),
    sessionGraceMs: Number(env.MATUVIEW_SESSION_GRACE_MS ?? 20000),
    trustProxy: env.MATUVIEW_TRUST_PROXY === 'true',
    releasesDir: env.MATUVIEW_RELEASES_DIR || '',
    releasesMirror: env.MATUVIEW_RELEASES_MIRROR ?? (production ? 'https://github.com/devJuanes/MatuView/releases/download' : ''),
    relayCapacity: Number(env.MATUVIEW_RELAY_CAPACITY_MBPS || 200) * 1_000_000,
    production,
    accounts: loadAccounts(env),
  };
  if (!Number.isInteger(config.port) || config.port < 0 || config.port > 65535) throw new Error('MATUVIEW_PORT no es un puerto válido.');
  if (Boolean(config.tlsCert) !== Boolean(config.tlsKey)) throw new Error('MATUVIEW_TLS_CERT y MATUVIEW_TLS_KEY deben configurarse juntos.');
  for (const url of config.stunUrls) if (!STUN_URL.test(url)) throw new Error(`MATUVIEW_STUN_URLS inválida: ${url}`);
  for (const url of config.turnUrls) if (!TURN_URL.test(url)) throw new Error(`MATUVIEW_TURN_URLS inválida: ${url}`);
  if (config.stunUrls.length > 8 || config.turnUrls.length > 8) throw new Error('Se admiten como máximo 8 URL STUN y 8 URL TURN.');
  if (Boolean(config.turnUrls.length) !== Boolean(config.turnSecret)) throw new Error('MATUVIEW_TURN_URLS y MATUVIEW_TURN_SECRET deben configurarse juntos.');
  if (/CHANGE_ME/.test(config.turnSecret)) throw new Error('Reemplaza el valor de ejemplo de MATUVIEW_TURN_SECRET.');
  if (!(config.turnTtl >= 60 && config.turnTtl <= 86400)) throw new Error('MATUVIEW_TURN_TTL debe estar entre 60 y 86400.');
  if ([...config.stunUrls, ...config.turnUrls].some((url) => icePort(url) === config.port)) throw new Error('STUN/TURN no pueden usar el puerto de la API.');
  for (const [name, value] of [['MATUVIEW_REQUEST_TIMEOUT_MS', config.requestTimeoutMs], ['MATUVIEW_MAX_CONNECTIONS', config.maxConnections], ['MATUVIEW_MAX_PER_IP', config.maxPerIp]]) {
    if (!(value > 0)) throw new Error(`${name} no es válido.`);
  }
  if (config.releasesMirror && !/^https:\/\//.test(config.releasesMirror)) throw new Error('MATUVIEW_RELEASES_MIRROR debe usar https://.');
  if (!(config.relayCapacity >= 0)) throw new Error('MATUVIEW_RELAY_CAPACITY_MBPS no es válido.');
  if (!(config.sessionGraceMs >= 0 && config.sessionGraceMs <= 120000)) throw new Error('MATUVIEW_SESSION_GRACE_MS fuera de rango.');
  if (production) {
    const problems = [
      config.trustProxy && !config.tlsCert && !['127.0.0.1', '::1', 'localhost'].includes(config.host) && 'MATUVIEW_HOST=127.0.0.1 detrás de un proxy',
      config.turnSecret && config.turnSecret.length < 32 && 'MATUVIEW_TURN_SECRET de al menos 32 caracteres',
      !config.accounts.enabled && 'MatuDB',
      !(config.tlsCert && config.tlsKey) && !config.trustProxy && 'TLS (o MATUVIEW_TRUST_PROXY=true detrás de un proxy HTTPS)',
      !config.stunUrls.length && 'MATUVIEW_STUN_URLS',
      !config.turnUrls.length && 'MATUVIEW_TURN_URLS',
    ].filter(Boolean);
    if (problems.length) throw new Error(`Configuración de producción incompleta: ${problems.join(', ')}`);
  }
  return config;
}

module.exports = { loadConfig, PRODUCTION_PORT, DEVELOPMENT_PORT };

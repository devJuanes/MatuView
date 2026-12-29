'use strict';

// Prepares the cloud server from its environment file.
//   node scripts/server-setup.js check
//   node scripts/server-setup.js nginx SIGNALING_HOST out.conf
//   node scripts/server-setup.js coturn out.conf

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { parseEnv } = require('node:util');
const { loadConfig } = require('../server/config');

const root = path.join(__dirname, '..');
const SYSTEM_ENV = '/etc/matuview/server.env';
const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

function readEnv() {
  const file = process.env.MATUVIEW_ENV_FILE || (fs.existsSync(SYSTEM_ENV) ? SYSTEM_ENV : path.join(root, '.env'));
  if (!fs.existsSync(file)) throw new Error(`No existe ${file}`);
  return { file, env: parseEnv(fs.readFileSync(file, 'utf8')) };
}

function portFree(port, host) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', (err) => resolve(err.code || 'error'));
    server.listen(port, host, () => server.close(() => resolve(null)));
  });
}

function template(name) {
  return fs.readFileSync(path.join(root, 'infra', name), 'utf8');
}

function write(out, body) {
  if (!out) throw new Error('Indica el archivo de salida.');
  fs.writeFileSync(out, body, { mode: 0o600, flag: 'wx' });
  console.log(`Creado ${out}`);
}

function renderNginx(host, out) {
  if (!HOST.test(host || '')) throw new Error('Dominio inválido.');
  write(out, template('server/nginx.conf').replaceAll('SIGNALING_HOST', host));
}

function renderCoturn(env, out) {
  const config = loadConfig({ ...env, MATUVIEW_ENV: 'production', MATUVIEW_TRUST_PROXY: env.MATUVIEW_TLS_CERT ? 'false' : 'true' });
  const turns = config.turnUrls.map((url) => {
    const [scheme, rest] = url.split(/:(.+)/);
    const [address, query] = rest.split('?');
    const [, host, port] = /^([^:]+)(?::(\d+))?$/.exec(address) || [];
    return { tls: scheme === 'turns', host, port: Number(port || (scheme === 'turns' ? 5349 : 3478)), query };
  });
  const host = turns[0].host;
  if (!HOST.test(host || '') || turns.some((t) => t.host !== host)) throw new Error('MATUVIEW_TURN_URLS debe usar un único dominio de coturn.');
  const plain = turns.find((t) => !t.tls)?.port || 3478;
  const secure = turns.find((t) => t.tls)?.port;
  const ip = (env.MATUVIEW_TURN_EXTERNAL_IP || '').trim();
  if (!ip || !ip.split('/').every((part) => net.isIP(part))) throw new Error('Define MATUVIEW_TURN_EXTERNAL_IP con la IP pública del servidor TURN.');
  const min = Number(env.MATUVIEW_TURN_MIN_PORT || 49152);
  const max = Number(env.MATUVIEW_TURN_MAX_PORT || 65535);
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1024 || max > 65535 || min >= max) throw new Error('Rango de puertos TURN inválido.');
  if (config.port >= min && config.port <= max) throw new Error('El puerto de la API está dentro del rango de retransmisión TURN.');
  if (/[\r\n#]/.test(config.turnSecret)) throw new Error('MATUVIEW_TURN_SECRET contiene caracteres no admitidos.');

  let body = template('coturn/turnserver.conf')
    .replace(/^listening-port=.*$/m, `listening-port=${plain}`)
    .replace(/^tls-listening-port=.*$/m, secure ? `tls-listening-port=${secure}` : 'no-tls\nno-dtls')
    .replace(/^realm=.*$/m, `realm=${host}`)
    .replace(/^static-auth-secret=.*$/m, () => `static-auth-secret=${config.turnSecret}`)
    .replace(/^# external-ip=.*$/m, `external-ip=${ip}`)
    .replace(/^min-port=.*$/m, `min-port=${min}`)
    .replace(/^max-port=.*$/m, `max-port=${max}`);
  body = body.replaceAll('TURN_HOST', host);
  if (secure) body = body.replace(/^# (cert|pkey)=/gm, '$1=');
  write(out, body);
  console.log(`Cortafuegos: ${plain}/udp, ${plain}/tcp${secure ? `, ${secure}/tcp` : ''} y ${min}-${max}/udp.`);
}

async function check({ file, env }) {
  const config = loadConfig({ MATUVIEW_TRUST_PROXY: env.MATUVIEW_TLS_CERT ? 'false' : 'true', ...env, MATUVIEW_ENV: 'production' });
  console.log(`OK    Configuración de producción válida (${file})`);
  if (process.platform !== 'win32' && (fs.statSync(file).mode & 0o077)) console.log('WARN  Restringe el archivo de entorno con chmod 600');
  const busy = await portFree(config.port, config.host);
  if (busy && busy !== 'EADDRINUSE') throw new Error(`No se puede usar ${config.host}:${config.port} (${busy})`);
  if (busy) {
    let ours = false;
    try {
      const res = await fetch(`http://127.0.0.1:${config.port}/health`, { signal: AbortSignal.timeout(2000) });
      ours = (await res.json()).service === 'matuview-signaling';
    } catch { /* another service */ }
    if (!ours) throw new Error(`El puerto ${config.port} está ocupado por otro servicio.`);
    console.log(`OK    MatuView ya escucha en ${config.port}`);
  } else console.log(`OK    Puerto ${config.port} disponible en ${config.host}`);
}

async function main() {
  const [command, a, b] = process.argv.slice(2);
  if (command === 'nginx') return renderNginx(a, b);
  const source = readEnv();
  if (command === 'check') return check(source);
  if (command === 'coturn') return renderCoturn(source.env, a);
  throw new Error('Uso: server-setup.js check | nginx DOMINIO salida.conf | coturn salida.conf');
}

main().catch((err) => {
  console.error(`FAIL  ${err.message}`);
  process.exit(1);
});

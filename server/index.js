'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { loadConfig } = require('./config');

const log = (level, ...args) => console[level === 'error' ? 'error' : 'log'](`[${new Date().toISOString()}] ${level}`, ...args);
const envFile = process.env.MATUVIEW_ENV_FILE || path.join(__dirname, '..', '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
else if (process.env.MATUVIEW_ENV_FILE) {
  log('error', `No se encontró el archivo de entorno ${envFile}`);
  process.exit(1);
}
const { createServer } = require('./app');

let config;
try {
  config = loadConfig();
} catch (err) {
  log('error', err.message);
  process.exit(1);
}

const app = createServer(config, log);
app.listen().then(({ port }) => {
  log('info', `MatuView signaling listening on ${app.useTls ? 'wss' : 'ws'}://${config.host}:${port}`);
  if (config.accounts.enabled) log('info', `Accounts API enabled with MatuDB project ${config.accounts.matudb.projectId}`);
  else log('warn', 'MatuDB no configurado. El inicio de sesión y el registro están deshabilitados.');
  if (!app.useTls && !config.trustProxy) log('warn', 'TLS deshabilitado. Use wss:// (TLS directo o proxy inverso) en producción.');
  if (!config.turnUrls.length || !config.turnSecret) log('warn', 'TURN no configurado. Algunas redes restrictivas no podrán conectarse.');
  if (process.send) process.send('ready');
}).catch((err) => {
  log('error', err.code === 'EADDRINUSE' ? `El puerto ${config.port} ya está en uso en ${config.host}.` : err.message);
  process.exit(1);
});

let closing = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    if (closing) return;
    closing = true;
    log('info', `${signal}: cerrando el servidor`);
    app.close().then(() => process.exit(0));
  });
}
process.on('unhandledRejection', (err) => log('error', 'unhandledRejection', err?.message || err));

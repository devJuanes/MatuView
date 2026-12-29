'use strict';

// PM2 process definition for the MatuView cloud server.
// Secrets are read by the server itself from MATUVIEW_ENV_FILE, so they are not stored in PM2's process list.
const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');

const SYSTEM_ENV = '/etc/matuview/server.env';
const envFile = process.env.MATUVIEW_ENV_FILE || (fs.existsSync(SYSTEM_ENV) ? SYSTEM_ENV : path.join(__dirname, '.env'));
let file = {};
try { file = parseEnv(fs.readFileSync(envFile, 'utf8')); } catch { /* the server reports a missing file */ }

const directTls = Boolean(file.MATUVIEW_TLS_CERT);

module.exports = {
  apps: [
    {
      // API and WebSocket signaling share device presence in memory, so they run as one single process.
      name: 'matuview-server',
      cwd: __dirname,
      script: 'server/index.js',
      exec_mode: 'fork',
      instances: 1,
      autorestart: true,
      watch: false,
      wait_ready: true,
      listen_timeout: 10000,
      kill_timeout: 5000,
      min_uptime: '10s',
      max_restarts: 10,
      restart_delay: 2000,
      exp_backoff_restart_delay: 500,
      max_memory_restart: '512M',
      merge_logs: true,
      out_file: path.join(__dirname, 'logs', 'server.out.log'),
      error_file: path.join(__dirname, 'logs', 'server.err.log'),
      env: {
        NODE_ENV: 'production',
        MATUVIEW_ENV_FILE: envFile,
        MATUVIEW_ENV: 'production',
        MATUVIEW_HOST: file.MATUVIEW_HOST || '127.0.0.1',
        MATUVIEW_PORT: file.MATUVIEW_PORT || '43871',
        MATUVIEW_TRUST_PROXY: file.MATUVIEW_TRUST_PROXY || (directTls ? 'false' : 'true'),
      },
      env_development: {
        NODE_ENV: 'development',
        MATUVIEW_ENV: 'development',
        MATUVIEW_HOST: '127.0.0.1',
        MATUVIEW_PORT: file.MATUVIEW_PORT || '4400',
        MATUVIEW_TRUST_PROXY: 'false',
      },
    },
  ],
};

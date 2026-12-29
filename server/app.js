'use strict';

const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const { WebSocketServer } = require('ws');
const { MAX_SIGNAL_SIZE } = require('../src/shared/protocol');
const { DeviceRegistry } = require('./registry');
const { Signaling } = require('./signaling');
const { createAccountHandler, clientIp } = require('./accounts/handler');
const { ReleaseService } = require('./releases');
const { createWebHandler } = require('./web');
const official = require('../src/main/core/official.json');

function createServer(config, log = () => {}) {
  const registry = new DeviceRegistry(config.dataDir);
  const accounts = createAccountHandler(config, log, {
    legacy: (id) => registry.get(id),
    isOnline: (id, accountId) => registry.connection(id)?.account?.id === accountId,
  });
  const signaling = new Signaling({ registry, config, log, accounts: accounts.service, directory: accounts.directory });

  let realtime = null;
  if (accounts.service && config.production) {
    const { RealtimeManager } = require('@devjuanes/matuclient');
    realtime = new RealtimeManager({ ...accounts.service.db.config, projectId: config.accounts.matudb.projectId });
  }
  const releases = new ReleaseService({
    dir: config.releasesDir || (config.dataDir ? require('node:path').join(config.dataDir, 'releases') : ''),
    db: accounts.service?.db || null,
    realtime,
    publicKey: config.updateKey ?? official.updateKey ?? '',
    mirror: config.releasesMirror || '',
    log: (message) => log('info', message),
  });
  signaling.releases = releases;
  releases.on('change', (release) => signaling.broadcastRelease(release));
  const web = createWebHandler(releases);

  const httpHandler = (req, res) => {
    if (accounts.matches(req.url)) return accounts.handle(req, res);
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      const health = {
        service: 'matuview-signaling',
        status: 'ok',
        turn: Boolean(config.turnUrls.length && config.turnSecret),
        accounts: accounts.enabled,
      };
      if (!config.production) Object.assign(health, { online: registry.online.size, sessions: signaling.sessions.sessions.size });
      return res.end(JSON.stringify(health));
    }
    if (web(req, res)) return;
    res.writeHead(404);
    res.end();
  };

  const useTls = Boolean(config.tlsCert && config.tlsKey);
  const server = useTls
    ? https.createServer({ cert: fs.readFileSync(config.tlsCert), key: fs.readFileSync(config.tlsKey), minVersion: 'TLSv1.2' }, httpHandler)
    : http.createServer(httpHandler);

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_SIGNAL_SIZE, perMessageDeflate: false });

  const perIp = new Map();
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    const ip = clientIp(req, config.trustProxy) || 'unknown';
    // Browsers always send an Origin header; the desktop client does not.
    if (req.headers.origin || wss.clients.size >= config.maxConnections || (perIp.get(ip) || 0) >= config.maxPerIp) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      perIp.set(ip, (perIp.get(ip) || 0) + 1);
      ws.once('close', () => {
        const left = perIp.get(ip) - 1;
        if (left > 0) perIp.set(ip, left); else perIp.delete(ip);
      });
      signaling.handleConnection(ws);
    });
  });
  const revalidation = setInterval(() => signaling.revalidate(), 120000);
  revalidation.unref();

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.client.alive) {
        ws.terminate();
        continue;
      }
      ws.client.alive = false;
      ws.ping();
    }
  }, 20000);
  heartbeat.unref();

  return {
    server,
    registry,
    signaling,
    releases,
    useTls,
    listen: () => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(config.port, config.host, () => {
        releases.start().catch((err) => log('warn', err.message));
        resolve(server.address());
      });
    }),
    close: () => new Promise((resolve) => {
      clearInterval(heartbeat);
      clearInterval(revalidation);
      releases.stop();
      for (const req of [...signaling.sessions.requests.values()]) signaling.sessions.takeRequest(req.id);
      for (const session of [...signaling.sessions.sessions.values()]) signaling.endSession(session, 'offline');
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      server.close(() => {
        registry.flush();
        resolve();
      });
      server.closeAllConnections();
    }),
  };
}

module.exports = { createServer };

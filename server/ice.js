'use strict';

const crypto = require('node:crypto');

// Temporary TURN credentials in the coturn REST API format (use-auth-secret).
function turnCredentials(secret, deviceId, ttlSeconds, now = Date.now()) {
  const expiry = Math.floor(now / 1000) + ttlSeconds;
  const username = `${expiry}:${deviceId}`;
  const credential = crypto.createHmac('sha1', secret).update(username).digest('base64');
  return { username, credential };
}

const hasTurn = (config) => Boolean(config.turnUrls.length && config.turnSecret);

function buildIceServers(config, deviceId, ttl = config.turnTtl) {
  const servers = [];
  if (config.stunUrls.length) servers.push({ urls: config.stunUrls });
  if (hasTurn(config)) {
    servers.push({ urls: config.turnUrls, ...turnCredentials(config.turnSecret, deviceId, ttl) });
  }
  return servers;
}

module.exports = { turnCredentials, buildIceServers, hasTurn };

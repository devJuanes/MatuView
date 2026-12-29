'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { serveAsset } = require('./releases');

const SITE = path.join(__dirname, '..', 'web');
const ASSETS = path.join(__dirname, '..', 'src', 'renderer', 'assets');

const FILES = {
  '/': [path.join(SITE, 'index.html'), 'text/html; charset=utf-8'],
  '/index.html': [path.join(SITE, 'index.html'), 'text/html; charset=utf-8'],
  '/assets/site.css': [path.join(SITE, 'site.css'), 'text/css; charset=utf-8'],
  '/assets/site.js': [path.join(SITE, 'site.js'), 'text/javascript; charset=utf-8'],
  '/assets/logo.svg': [path.join(ASSETS, 'logo.svg'), 'image/svg+xml'],
  '/favicon.ico': [path.join(ASSETS, 'icon.png'), 'image/png'],
  '/assets/icon.png': [path.join(ASSETS, 'icon.png'), 'image/png'],
  '/assets/inter.woff2': [path.join(ASSETS, 'fonts', 'inter-latin-wght-normal.woff2'), 'font/woff2'],
};

const SECURITY = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

function json(req, res, data, cache = 'no-store') {
  const body = JSON.stringify(data);
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff', 'Content-Length': Buffer.byteLength(body) });
  res.end(req.method === 'HEAD' ? undefined : body);
}

/** Public landing page, update checks and installer downloads. */
function createWebHandler(releases) {
  const cache = new Map();
  return (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;
    const url = String(req.url || '').split('?')[0];

    if (url === '/v1/updates/latest') { json(req, res, { release: releases.payload() }); return true; }
    if (url === '/v1/releases/latest') { json(req, res, releases.publicInfo()); return true; }

    const latest = /^\/download\/([a-z0-9-]+)$/.exec(url);
    if (latest) {
      const found = releases.latestAsset(latest[1]);
      res.writeHead(302, { Location: found ? `/downloads/${releases.current.manifest.version}/${found.asset.file}` : '/#descargar', 'Cache-Control': 'no-store' });
      res.end();
      return true;
    }
    const download = /^\/downloads\/([0-9.]+)\/([^/]+)$/.exec(url);
    if (download) {
      const found = releases.findAsset(download[1], download[2]);
      if (!found) return false;
      serveAsset(req, res, found);
      return true;
    }

    if (!Object.hasOwn(FILES, url)) return false;
    const [file, type] = FILES[url];
    let body = cache.get(file);
    if (!body) {
      try { body = fs.readFileSync(file); } catch { return false; }
      cache.set(file, body);
    }
    res.writeHead(200, {
      ...SECURITY,
      'Content-Type': type,
      'Content-Length': body.length,
      'Cache-Control': type.startsWith('text/html') ? 'no-cache' : 'public, max-age=3600',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
    return true;
  };
}

module.exports = { createWebHandler };

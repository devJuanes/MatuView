'use strict';

// Bundles the Lucide icons used by the renderer into a local module.
const fs = require('node:fs');
const path = require('node:path');

const ICONS = [
  'house', 'monitor-play', 'laptop', 'history', 'folder-sync', 'settings', 'info', 'copy', 'check', 'x',
  'minus', 'square', 'copy-minus', 'arrow-right', 'arrow-up-right', 'arrow-down-left', 'monitor', 'plus',
  'trash-2', 'pencil', 'shield-check', 'shield', 'shield-alert', 'lock', 'key-round', 'search', 'refresh-cw',
  'upload', 'download', 'folder-open', 'file', 'message-square', 'send', 'mouse-pointer-2', 'pointer-off',
  'maximize-2', 'minimize-2', 'phone-off', 'wifi', 'wifi-off', 'server', 'triangle-alert', 'circle-check',
  'circle-x', 'eye', 'loader-circle', 'panel-left-close', 'panel-left-open', 'clock', 'scan', 'globe',
  'monitor-up', 'keyboard', 'eye-off', 'mail', 'user', 'log-out', 'moon', 'sun', 'arrow-left', 'circle-alert',
  'circle-user-round', 'file-text', 'palette', 'languages', 'lock-open', 'hand', 'ban', 'shield-off',
  'activity', 'external-link', 'circle-minus', 'network', 'monitor-smartphone', 'chevron-up', 'chevron-down',
  'image', 'file-spreadsheet', 'presentation', 'file-archive', 'file-video', 'file-audio', 'file-code', 'package',
  'bell', 'volume-2', 'zap', 'sparkles', 'circle-arrow-up',
];

const dir = path.join(path.dirname(require.resolve('lucide-static/package.json')), 'icons');
const out = {};
for (const name of ICONS) {
  const svg = fs.readFileSync(path.join(dir, `${name}.svg`), 'utf8');
  const inner = svg.slice(svg.indexOf('>', svg.indexOf('<svg')) + 1, svg.lastIndexOf('</svg>'));
  out[name] = [...inner.matchAll(/<(\w+)\s+([^>]*?)\/>/g)].map(([, tag, attrs]) => [
    tag, Object.fromEntries([...attrs.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, k, value]) => [k, value])),
  ]);
  if (!out[name].length) throw new Error(`No se pudo leer el icono ${name}`);
}
const target = path.join(__dirname, '..', 'src', 'renderer', 'assets', 'icons', 'lucide.js');
fs.writeFileSync(target, `// Generated from Lucide icons (ISC). See LICENSE-Lucide.txt.\nexport default ${JSON.stringify(out)};\n`);
console.log(`${ICONS.length} iconos escritos en ${path.relative(process.cwd(), target)}`);

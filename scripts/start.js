'use strict';

// Starts MatuView and explains the Linux sandbox requirement on Ubuntu-like systems.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const electron = require('electron');
const root = path.join(__dirname, '..');
const args = process.argv.slice(2);
const child = spawn(electron, [root, ...args], { stdio: 'inherit' });

child.on('exit', (code, signal) => {
  const failed = code !== 0 || signal;
  if (failed && process.platform === 'linux' && !args.includes('--no-sandbox')) {
    let restricted = false;
    try { restricted = fs.readFileSync('/proc/sys/kernel/apparmor_restrict_unprivileged_userns', 'utf8').trim() === '1'; } catch { /* not present */ }
    const helper = path.join(path.dirname(electron), 'chrome-sandbox');
    let ok = false;
    try { const st = fs.statSync(helper); ok = st.uid === 0 && (st.mode & 0o4000) !== 0; } catch { /* missing */ }
    if (restricted && !ok) {
      console.error('\nMatuView no pudo iniciar el sandbox de Chromium en este sistema.');
      console.error('Consulta la sección "Sandbox en Linux" de README.md.');
      console.error(`Para una prueba local temporal: npm start -- --no-sandbox\n`);
    }
  }
  process.exit(code ?? 1);
});

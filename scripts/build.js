'use strict';

// Builds the desktop installers with electron-builder.
//   npm run build:linux
//   npm run build:win
// Official endpoints come from src/main/core/official.json.
// --check builds with a throwaway endpoint, only to verify packaging.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const pkg = require('../package.json');
const lock = require('../package-lock.json');
const { releaseEndpoints } = require('../src/main/core/config');
const base = require('../electron-builder.config.js');

const ARTIFACTS = /\.(exe|AppImage|deb)$/;

function args() {
  const out = { platform: process.platform, arch: 'x64', check: false };
  for (const arg of process.argv.slice(2)) {
    if (arg === '--check') out.check = true;
    else if (arg.startsWith('--platform=')) out.platform = arg.slice(11);
    else if (arg.startsWith('--arch=')) out.arch = arg.slice(7);
    else throw new Error(`Opción desconocida: ${arg}`);
  }
  if (!['linux', 'win32'].includes(out.platform)) throw new Error(`Plataforma no admitida: ${out.platform}`);
  if (!['x64', 'arm64'].includes(out.arch)) throw new Error(`Arquitectura no admitida: ${out.arch}`);
  if (out.platform === 'win32' && out.arch !== 'x64') throw new Error('El instalador de Windows es solo para x64.');
  return out;
}

const copy = (from, to) => fs.cpSync(from, to, { recursive: true, dereference: true });

function workspace() {
  // Installers need a file system with Unix permissions and symlinks; some checkouts live on NTFS.
  const candidates = [process.env.MATUVIEW_BUILD_DIR, path.join(os.homedir(), '.cache', 'matuview-build'), os.tmpdir()].filter(Boolean);
  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      return fs.mkdtempSync(path.join(dir, 'build-'));
    } catch { /* try the next one */ }
  }
  throw new Error('No hay un directorio temporal para compilar.');
}

/** Fetches a platform-specific dependency and checks it against package-lock.json. */
async function fetchDependency(name, target, tmp) {
  const entry = lock.packages[`node_modules/${name}`];
  if (!entry?.resolved || !entry.integrity) throw new Error(`${name} no está fijado en package-lock.json.`);
  const res = await fetch(entry.resolved, { signal: AbortSignal.timeout(120000) });
  if (!res.ok) throw new Error(`No se pudo descargar ${name}: HTTP ${res.status}`);
  const data = Buffer.from(await res.arrayBuffer());
  const [algo, expected] = entry.integrity.split('-');
  if (crypto.createHash(algo).update(data).digest('base64') !== expected) throw new Error(`Integridad inválida de ${name}.`);
  const tgz = path.join(tmp, 'dep.tgz');
  fs.writeFileSync(tgz, data);
  fs.mkdirSync(target, { recursive: true });
  execFileSync('tar', ['-xzf', 'dep.tgz', '-C', path.relative(tmp, target), '--strip-components=1'], { cwd: tmp });
}

function npm(list, cwd) {
  const cli = process.env.npm_execpath;
  const opts = { cwd, stdio: 'ignore' };
  if (cli && /npm-cli\.js$/.test(cli)) execFileSync(process.execPath, [cli, ...list], opts);
  else execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', list, { ...opts, shell: process.platform === 'win32' });
}

function checkSecrets(app) {
  const secrets = [];
  try {
    const env = require('node:util').parseEnv(fs.readFileSync(path.join(root, '.env'), 'utf8'));
    for (const [key, value] of Object.entries(env)) if (/KEY|SECRET|TOKEN|PASSWORD/.test(key) && value.length >= 12) secrets.push(value);
  } catch { /* no local environment */ }
  const walk = (dir) => {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, item.name);
      if (item.isDirectory()) { walk(file); continue; }
      if (/^\.env|\.(pem|key|p12|pfx)$/.test(item.name)) throw new Error(`Archivo no permitido en el paquete: ${item.name}`);
      if (!secrets.length) continue;
      const body = fs.readFileSync(file);
      if (secrets.some((s) => body.includes(s))) throw new Error(`Se encontró una credencial en ${path.relative(app, file)}.`);
    }
  };
  walk(path.join(app, 'src'));
}

async function main() {
  const { platform, arch, check } = args();
  const official = require('../src/main/core/official.json');
  const endpoints = check ? { ...official, signaling: 'wss://localhost.invalid', accounts: 'https://localhost.invalid' } : official;
  let resolved;
  try {
    resolved = releaseEndpoints(endpoints);
  } catch (err) {
    throw new Error(`Configura los endpoints oficiales en src/main/core/official.json. ${err.message}`);
  }

  if (!check && !official.updateKey) throw new Error('Falta updateKey en src/main/core/official.json. Ejecuta npm run release -- keygen.');

  const tmp = workspace();
  const interrupt = () => {
    fs.rmSync(tmp, { recursive: true, force: true });
    process.exit(130);
  };
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    const app = path.join(tmp, 'app');
    const output = path.join(tmp, 'out');
    fs.mkdirSync(app);
    copy(path.join(root, 'src'), path.join(app, 'src'));
    fs.writeFileSync(path.join(app, 'src/main/core/official.json'), `${JSON.stringify({ ...resolved, website: official.website, updateKey: official.updateKey || '' }, null, 2)}\n`);
    checkSecrets(app);

    const version = (dep) => lock.packages[`node_modules/${dep}`].version;
    const dependencies = { koffi: version('koffi'), ws: version('ws') };
    const manifest = {
      name: pkg.name, productName: pkg.productName, version: pkg.version, description: pkg.description,
      homepage: official.website, main: pkg.main, author: { name: pkg.author }, license: pkg.license,
      type: 'commonjs', private: true, desktopName: 'matuview.desktop', dependencies,
    };
    // A per-platform lockfile makes electron-builder install exactly the native binary needed.
    const native = `@koromix/koffi-${platform}-${arch}`;
    const packages = { '': { name: pkg.name, version: pkg.version, dependencies } };
    for (const dep of [...Object.keys(dependencies), native]) {
      const key = `node_modules/${dep}`;
      const entry = { ...lock.packages[key] };
      if (dep === 'koffi') delete entry.optionalDependencies;
      if (dep === native) {
        if (!entry.version) throw new Error(`${native} no está fijado en package-lock.json.`);
        delete entry.optional; delete entry.os; delete entry.cpu;
        packages[''].dependencies = { ...packages[''].dependencies, [native]: entry.version };
      }
      packages[key] = entry;
    }
    manifest.dependencies = packages[''].dependencies;
    fs.writeFileSync(path.join(app, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    fs.writeFileSync(path.join(app, 'package-lock.json'), `${JSON.stringify({ name: pkg.name, version: pkg.version, lockfileVersion: 3, requires: true, packages }, null, 2)}\n`);
    npm(['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline'], app);
    if (!fs.existsSync(path.join(app, 'node_modules', native))) await fetchDependency(native, path.join(app, 'node_modules', native), tmp);

    if (platform === 'win32' && process.platform === 'linux') {
      // Reads the NSIS uninstaller out of the installer, as electron-builder already does on macOS, instead of running it in Wine.
      const { WineVmManager } = require('app-builder-lib/out/vm/WineVm');
      const { UninstallerReader } = require('app-builder-lib/out/targets/nsis/nsisUtil');
      const run = WineVmManager.prototype.exec;
      WineVmManager.prototype.exec = function (file, ...rest) {
        // The exact name is the one electron-builder's NSIS target computes.
        if (/MatuView-Setup-.*\.exe$/.test(file)) return UninstallerReader.exec(file, path.join(path.dirname(file), `${path.basename(file, 'exe')}__uninstaller.exe`));
        return run.call(this, file, ...rest);
      };
    }
    const { build, Platform, Arch } = require('electron-builder');
    const target = platform === 'win32' ? Platform.WINDOWS : Platform.LINUX;
    const kinds = platform === 'win32' ? ['nsis'] : ['AppImage', 'deb'];
    const config = { ...base, directories: { output, buildResources: path.join(root, 'build') } };
    if (platform === 'win32' && (process.env.WIN_CSC_LINK || process.env.CSC_LINK)) config.win = { ...base.win, signExecutable: true };
    await build({ projectDir: app, targets: target.createTarget(kinds, Arch[arch]), config, publish: 'never' });

    const dest = path.join(root, 'dist', check ? 'check' : '');
    fs.mkdirSync(dest, { recursive: true });
    for (const file of fs.readdirSync(output).filter((f) => ARTIFACTS.test(f))) {
      const to = path.join(dest, file);
      fs.copyFileSync(path.join(output, file), to);
      const sum = crypto.createHash('sha256').update(fs.readFileSync(to)).digest('hex');
      fs.writeFileSync(`${to}.sha256`, `${sum}  ${file}\n`);
      console.log(`Creado ${path.relative(root, to)}`);
    }
    if (process.env.MATUVIEW_KEEP_BUILD) console.log(`Compilación conservada en ${output}`);
  } finally {
    if (!process.env.MATUVIEW_KEEP_BUILD) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  }
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});

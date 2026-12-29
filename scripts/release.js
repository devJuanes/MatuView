'use strict';

// Publishes a desktop release that installed apps pick up automatically.
//   npm run release -- keygen
//   npm run release -- bump patch|minor|major|1.2.3
//   npm run release -- publish [--mandatory] [--notes="..."] [--local]
//   npm run release -- mandatory 1.2.3 [off]
//   npm run release -- withdraw 1.2.3

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { parseEnv } = require('node:util');
const { execFileSync } = require('node:child_process');
const { KINDS, isVersion, compareVersions, normalizeManifest, signManifest, verifyManifest, assetKind } = require('../src/shared/releases');

const root = path.join(__dirname, '..');
const officialFile = path.join(root, 'src/main/core/official.json');
const keyFile = process.env.MATUVIEW_RELEASE_KEY || path.join(os.homedir(), '.config', 'matuview-release', 'signing.pem');
const REPO = 'devJuanes/MatuView';

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeJson = (file, data) => fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
const publicOf = (key) => crypto.createPublicKey(key).export({ format: 'der', type: 'spki' }).toString('base64');

function keygen() {
  const official = readJson(officialFile);
  if (!fs.existsSync(keyFile)) {
    if (official.updateKey) throw new Error(`No se encontró ${keyFile}. Restaura esa clave: las apps instaladas solo aceptan versiones firmadas con ella.`);
    fs.mkdirSync(path.dirname(keyFile), { recursive: true, mode: 0o700 });
    const { privateKey } = crypto.generateKeyPairSync('ed25519');
    fs.writeFileSync(keyFile, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600, flag: 'wx' });
  }
  const pub = publicOf(fs.readFileSync(keyFile));
  if (official.updateKey && official.updateKey !== pub) throw new Error('La clave local no coincide con updateKey de official.json.');
  writeJson(officialFile, { ...official, updateKey: pub });
  console.log(`Clave de publicación lista en ${keyFile}. Guarda una copia de seguridad.`);
}

function bump(kind = 'patch') {
  const pkgFile = path.join(root, 'package.json');
  const pkg = readJson(pkgFile);
  const [major, minor, patch] = pkg.version.split('.').map(Number);
  const next = { major: `${major + 1}.0.0`, minor: `${major}.${minor + 1}.0`, patch: `${major}.${minor}.${patch + 1}` }[kind] || kind;
  if (!isVersion(next) || compareVersions(next, pkg.version) <= 0) throw new Error(`Versión inválida: ${next}`);
  pkg.version = next;
  writeJson(pkgFile, pkg);
  const lockFile = path.join(root, 'package-lock.json');
  const lock = readJson(lockFile);
  lock.version = next;
  if (lock.packages?.['']) lock.packages[''].version = next;
  writeJson(lockFile, lock);
  console.log(`Versión ${next}`);
}

function database() {
  const file = process.env.MATUVIEW_ENV_FILE || path.join(root, '.env');
  const env = { ...(fs.existsSync(file) ? parseEnv(fs.readFileSync(file, 'utf8')) : {}), ...process.env };
  if (!env.MATUDB_URL || !env.MATUDB_PROJECT_ID || !env.MATUDB_API_KEY) throw new Error('Faltan las variables de MatuDB.');
  const { MatuDB } = require('../server/accounts/matudb');
  return new MatuDB({ url: env.MATUDB_URL, projectId: env.MATUDB_PROJECT_ID, apiKey: env.MATUDB_API_KEY, schema: env.MATUDB_SCHEMA || 'main' });
}

function gh(args, stdio = 'inherit') {
  const local = path.join(os.homedir(), '.local', 'bin', 'gh');
  return execFileSync(fs.existsSync(local) ? local : 'gh', args, { stdio, encoding: 'utf8' });
}

function uploadedAssets(version) {
  try {
    const data = JSON.parse(gh(['release', 'view', `v${version}`, '--repo', REPO, '--json', 'assets'], ['ignore', 'pipe', 'ignore']));
    return new Map(data.assets.map((a) => [a.name, a]));
  } catch {
    return null;
  }
}

async function retry(fn) {
  for (let attempt = 1; ; attempt++) {
    try { return await fn(); } catch (err) {
      if (attempt >= 5) throw err;
      await new Promise((r) => setTimeout(r, attempt * 2000));
    }
  }
}

function hash(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (c) => h.update(c)).on('error', reject).on('end', () => resolve(h.digest('hex')));
  });
}

async function publish(flags) {
  const { version } = readJson(path.join(root, 'package.json'));
  const official = readJson(officialFile);
  if (!fs.existsSync(keyFile)) throw new Error(`No se encontró la clave de publicación ${keyFile}.`);
  const key = fs.readFileSync(keyFile);
  if (publicOf(key) !== official.updateKey) throw new Error('La clave de publicación no coincide con official.json.');

  const dist = path.join(root, 'dist');
  const assets = {};
  for (const file of fs.readdirSync(dist)) {
    const kind = assetKind(file);
    if (!kind || !file.includes(version)) continue;
    const full = path.join(dist, file);
    assets[kind] = { file, size: fs.statSync(full).size, sha256: await hash(full) };
  }
  const missing = Object.keys(KINDS).filter((k) => !assets[k]);
  if (missing.length) throw new Error(`Faltan instaladores de ${version}: ${missing.join(', ')}. Ejecuta npm run build:all.`);

  const notes = flags.notes || '';
  // Published releases keep the mandatory flag in the database so it can be changed later.
  const mandatory = Boolean(flags.mandatory);
  const manifest = normalizeManifest({ version, mandatory: flags.local ? mandatory : false, notes, publishedAt: Date.now(), assets });
  if (!manifest) throw new Error('Manifiesto inválido.');
  const signature = signManifest(manifest, key);
  if (!verifyManifest(manifest, signature, official.updateKey)) throw new Error('No se pudo verificar la firma.');

  const out = path.join(root, 'release', version);
  fs.mkdirSync(out, { recursive: true });
  const files = Object.values(assets).map(({ file }) => {
    const target = path.join(out, file);
    fs.rmSync(target, { force: true });
    try { fs.linkSync(path.join(dist, file), target); } catch { fs.copyFileSync(path.join(dist, file), target); }
    return target;
  });
  writeJson(path.join(out, 'release.json'), { manifest, signature });
  console.log(`Release preparada en ${path.relative(root, out)}`);
  if (flags.local) return;

  const db = database();
  const existing = await retry(() => db.recent('app_releases', { channel: 'stable' }, 'created_at', 50));
  const newer = existing.find((r) => isVersion(r.version) && compareVersions(r.version, version) >= 0);
  if (newer) throw new Error(`Ya existe la versión ${newer.version}. Sube la versión con npm run release -- bump patch.`);

  const uploaded = uploadedAssets(version);
  if (uploaded) {
    // Resume a publication whose installers were already uploaded.
    const same = Object.values(assets).every((a) => {
      const u = uploaded.get(a.file);
      return u && u.size === a.size && (!u.digest || u.digest === `sha256:${a.sha256}`);
    });
    if (!same) throw new Error(`v${version} ya existe en GitHub con otros instaladores.`);
    gh(['release', 'upload', `v${version}`, path.join(out, 'release.json'), '--clobber', '--repo', REPO]);
  } else {
    gh(['release', 'create', `v${version}`, ...files, path.join(out, 'release.json'), '--repo', REPO, '--title', `MatuView ${version}`, '--notes', notes || `MatuView ${version}`]);
  }
  await retry(async () => {
    const row = await db.one('app_releases', { version });
    if (row?.signature === signature) return;
    await db.insert('app_releases', { version, channel: 'stable', mandatory, published: true, notes, manifest, signature });
  });
  console.log(`MatuView ${version} publicada. El servidor descargará los instaladores y avisará a las aplicaciones.`);
}

async function update(version, changes) {
  if (!isVersion(version)) throw new Error('Indica una versión, por ejemplo 1.0.1.');
  const db = database();
  if (!(await db.one('app_releases', { version }))) throw new Error(`No existe la versión ${version}.`);
  await db.update('app_releases', { version }, { ...changes, updated_at: new Date().toISOString() });
  console.log(`Versión ${version} actualizada.`);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const flags = {};
  const args = [];
  for (const arg of rest) {
    const m = /^--([a-z]+)(?:=(.*))?$/s.exec(arg);
    if (m) flags[m[1]] = m[2] ?? true;
    else args.push(arg);
  }
  switch (command) {
    case 'keygen': return keygen();
    case 'bump': return bump(args[0]);
    case 'publish': return publish(flags);
    case 'mandatory': return update(args[0], { mandatory: args[1] !== 'off' });
    case 'withdraw': return update(args[0], { published: false });
    default: throw new Error('Uso: release keygen | bump patch | publish [--mandatory] [--notes="..."] [--local] | mandatory VERSION [off] | withdraw VERSION');
  }
}

main().catch((err) => { console.error(err.message); process.exit(1); });

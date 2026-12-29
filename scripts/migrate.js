'use strict';

// Applies the MatuDB schema and its migrations. Every statement is idempotent.
//   npm run db:migrate

const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');
const { RpcManager } = require('@devjuanes/matuclient');

const root = path.join(__dirname, '..');

function statements(sql) {
  return sql.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n')
    .split(/;\s*(?:\n|$)/).map((s) => s.trim()).filter(Boolean);
}

async function main() {
  const file = process.env.MATUVIEW_ENV_FILE || (fs.existsSync('/etc/matuview/server.env') ? '/etc/matuview/server.env' : path.join(root, '.env'));
  const env = { ...(fs.existsSync(file) ? parseEnv(fs.readFileSync(file, 'utf8')) : {}), ...process.env };
  if (!env.MATUDB_URL || !env.MATUDB_PROJECT_ID || !env.MATUDB_API_KEY) throw new Error('Faltan las variables de MatuDB.');
  const rpc = new RpcManager({
    url: env.MATUDB_URL.replace(/\/+$/, ''), projectId: encodeURIComponent(env.MATUDB_PROJECT_ID),
    apiKey: env.MATUDB_API_KEY, schema: env.MATUDB_SCHEMA || 'main', useSupabase: false,
  });
  const dir = path.join(root, 'infra', 'matudb');
  const files = [path.join(dir, 'schema.sql'), ...fs.readdirSync(path.join(dir, 'migrations')).filter((f) => f.endsWith('.sql')).sort().map((f) => path.join(dir, 'migrations', f))];
  for (const sqlFile of files) {
    for (const statement of statements(fs.readFileSync(sqlFile, 'utf8'))) {
      const { error } = await rpc.execute(statement);
      if (error) throw new Error(`${path.basename(sqlFile)}: ${error.message}\n${statement.slice(0, 160)}`);
    }
    console.log(`OK    ${path.relative(root, sqlFile)}`);
  }
}

main().catch((err) => { console.error(`FAIL  ${err.message}`); process.exit(1); });

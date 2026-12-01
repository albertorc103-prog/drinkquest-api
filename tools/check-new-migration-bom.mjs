/**
 * Valida ausencia de BOM UTF-8 en las 4 migraciones nuevas de release/web-integration.
 * Exit 1 si alguna tiene EF BB BF o U+FEFF inicial.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NEW_RELEASE_MIGRATIONS } from './db-url-identity.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let failed = false;

for (const name of NEW_RELEASE_MIGRATIONS) {
  const file = path.join(root, 'prisma', 'migrations', name, 'migration.sql');
  if (!fs.existsSync(file)) {
    console.error(`[bom-check] FALTA ${name}/migration.sql`);
    failed = true;
    continue;
  }
  const buf = fs.readFileSync(file);
  const hasBom =
    buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  const text = buf.toString('utf8');
  const hasFeff = text.charCodeAt(0) === 0xfeff;
  const head = [...buf.slice(0, 4)].map((b) => b.toString(16).padStart(2, '0')).join(' ');
  if (hasBom || hasFeff) {
    failed = true;
    console.error(
      `[bom-check] FAIL ${name} bom=${hasBom} feff=${hasFeff} head=${head}`,
    );
  } else {
    console.log(`[bom-check] OK ${name} head=${head}`);
  }
}

if (failed) {
  console.error('[bom-check] Corrige a UTF-8 sin BOM antes de migrate deploy.');
  process.exit(1);
}
console.log('[bom-check] OK las 4 migraciones nuevas sin BOM');
process.exit(0);

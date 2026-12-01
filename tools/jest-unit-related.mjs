/**
 * Ejecuta Jest unitario relacionado a eliminación/leads EXCLUYENDO *.integration.spec.ts.
 * Falla si --listTests aún incluye integración.
 * Usa el binario local de Jest (evita fallos de npx+spawn en Windows).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const jestBin = path.join(root, 'node_modules', 'jest', 'bin', 'jest.js');

if (!fs.existsSync(jestBin)) {
  console.error('[jest-unit-related] no se encontró node_modules/jest/bin/jest.js');
  process.exit(1);
}

// Patrón amplio + ignorePatterns (no depender solo de flags IT).
const pattern =
  'account-deletion|bar-account-deletion|commercial-lead|subscription-cancellation|subscription-provider|storage-deletion|cors\\.util|storage-key\\.util|access-revocation|jwt\\.strategy';
const ignore = '\\.integration\\.spec\\.ts$';

const isolatedEnv = {
  ...process.env,
  ACCOUNT_DELETION_IT: '0',
  COMMERCIAL_LEADS_IT: '0',
};

function runJest(args, { capture = false } = {}) {
  const r = spawnSync(process.execPath, [jestBin, ...args], {
    cwd: root,
    env: isolatedEnv,
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
  });
  return {
    status: r.status ?? 1,
    stdout: r.stdout || '',
    stderr: r.stderr || '',
    error: r.error,
  };
}

const listed = runJest(
  ['--listTests', `--testPathPattern=${pattern}`, `--testPathIgnorePatterns=${ignore}`],
  { capture: true },
);

if (listed.error) {
  console.error('[jest-unit-related] no se pudo lanzar Jest:', listed.error.message);
  process.exit(1);
}

const out = `${listed.stdout}\n${listed.stderr}`;
const lines = out
  .split(/\r?\n/)
  .map((l) => l.trim())
  .filter((l) => /\.(spec\.)?(t|j)sx?$/i.test(l) || /\\[^\\]+\.spec\.ts$/i.test(l));

const integrationHits = lines.filter((l) => /\.integration\.spec\./i.test(l));
if (integrationHits.length > 0) {
  console.error('[jest-unit-related] ERROR: selección incluye integración:');
  integrationHits.forEach((l) => console.error(`  - ${l}`));
  process.exit(1);
}

if (lines.length === 0) {
  console.error('[jest-unit-related] ERROR: 0 suites unitarias seleccionadas');
  console.error(out.slice(0, 2000));
  process.exit(1);
}

console.log(`[jest-unit-related] ${lines.length} suites unitarias (sin integration)`);
lines.forEach((l) => console.log(`  - ${l}`));

const run = runJest([
  `--testPathPattern=${pattern}`,
  `--testPathIgnorePatterns=${ignore}`,
  '--runInBand',
  '--no-coverage',
]);
process.exit(run.status);

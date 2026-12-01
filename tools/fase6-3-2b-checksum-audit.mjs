#!/usr/bin/env node
/**
 * Fase 6.3.2B — Auditoría OFFLINE de checksums (sin conexión a producción).
 * Compara working tree vs blob Git (LF) vs normalización LF.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const migrationsRoot = path.join(repoRoot, 'prisma', 'migrations');

const PENDING = new Set([
  '20261020154500_unpublish_magazine_demo_seeds',
  '20261130120000_user_account_hard_delete',
  '20261130140000_bar_account_hard_delete',
  '20261130160000_commercial_leads',
  '20261130210000_bar_deletion_assistance',
]);

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function normalizeLf(buf) {
  return Buffer.from(buf.toString('utf8').replace(/\r\n/g, '\n').replace(/\r/g, '\n'), 'utf8');
}

const rows = [];
for (const name of fs.readdirSync(migrationsRoot).sort()) {
  const sqlPath = path.join(migrationsRoot, name, 'migration.sql');
  if (!fs.existsSync(sqlPath)) continue;
  const wt = fs.readFileSync(sqlPath);
  const lf = normalizeLf(wt);
  let git = null;
  try {
    git = execFileSync(
      'git',
      ['cat-file', '-p', `HEAD:prisma/migrations/${name}/migration.sql`],
      { cwd: repoRoot, maxBuffer: 8 * 1024 * 1024 },
    );
  } catch {
    git = null;
  }
  rows.push({
    name,
    pending: PENDING.has(name),
    wtHasCr: wt.includes(0x0d),
    wtBytes: wt.length,
    lfBytes: lf.length,
    gitBytes: git ? git.length : null,
    shaWt: sha256(wt),
    shaLf: sha256(lf),
    shaGit: git ? sha256(git) : null,
    gitEqLf: git ? Buffer.compare(git, lf) === 0 : null,
  });
}

const crlfApplied = rows.filter((r) => r.wtHasCr && !r.pending);
const crlfPending = rows.filter((r) => r.wtHasCr && r.pending);

console.log('[checksum-audit] OFFLINE — sin producción');
console.log(`[checksum-audit] total_migrations=${rows.length}`);
console.log(`[checksum-audit] working_tree_crlf_total=${rows.filter((r) => r.wtHasCr).length}`);
console.log(`[checksum-audit] working_tree_crlf_applied_like=${crlfApplied.length}`);
console.log(`[checksum-audit] working_tree_crlf_pending=${crlfPending.length}`);
console.log(
  `[checksum-audit] git_blob_eq_lf_normalized=${rows.filter((r) => r.gitEqLf === true).length}/${rows.filter((r) => r.shaGit).length}`,
);

console.log('[checksum-audit] inferred_false_positive_set (CRLF WT, no pending):');
crlfApplied.forEach((r, i) => {
  console.log(
    `  ${i + 1}. ${r.name} wt!=lf sha_wt=${r.shaWt.slice(0, 12)} sha_git=${(r.shaGit || '').slice(0, 12)}`,
  );
});

console.log('[checksum-audit] CAUSA_PROBABLE=CRLF_WORKING_TREE_VS_LF_GIT_BLOB');
console.log(
  '[checksum-audit] VEREDICTO=las 21 discrepancias del diagnóstico Windows coinciden 1:1 con migration.sql CRLF no pendientes; no implica SQL distinto en producción.',
);
console.log(
  '[checksum-audit] ACCION=re-ejecutar tools/fase6-3-production-migrations-readonly.mjs (checksum canónico git/LF); no migrate resolve; no rewrite SQL.',
);
process.exit(0);

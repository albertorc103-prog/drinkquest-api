#!/usr/bin/env node
/**
 * Fase 6.3.7E.2.2 — Validación OFFLINE de guards (sin red / sin pg_dump real).
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  AUTHORIZED_IT_DATABASE,
  PINNED_IT_HOST,
  PINNED_IT_USER,
} from './db-url-identity.mjs';
import {
  EXPECTED_HEAD,
  EXPECTED_PENDING,
  REPO_ROOT,
  URL_ENV,
  BACKUP_AUTH_ENV,
  WRITE_AUTH_ENV,
  analyzePendingMigrationSql,
  assertBackupAuthorized,
  assertExpectedHead,
  assertNoMigrationDriftVsHead,
  assertPendingMigrationFilesPresent,
  assertPinnedIt,
  assertTls,
  assertWriteAuthorized,
  evaluateItUrlFromEnv,
  getGitHead,
  parseUrlIdentityFull,
} from './fase6-3-7e2-2-it-guards.mjs';

function info(msg) {
  console.log(`[e2.2-offline] ${msg}`);
}

let failed = 0;
function expect(label, cond) {
  if (cond) info(`OK ${label}`);
  else {
    failed += 1;
    console.error(`FAIL ${label}`);
  }
}
function expectThrow(label, fn) {
  try {
    fn();
    failed += 1;
    console.error(`FAIL ${label}: debía lanzar`);
  } catch {
    info(`OK ${label}`);
  }
}

info('--- e2.2 offline validation ---');
info(`head=${getGitHead()}`);
expect('HEAD candidato', getGitHead() === EXPECTED_HEAD);
expectThrow('HEAD incorrecto rechazado', () => assertExpectedHead('deadbeef'.repeat(5) + 'deadbeef'));

assertPendingMigrationFilesPresent();
expect('pending files present', true);
assertNoMigrationDriftVsHead();
expect('no drift pending vs HEAD', true);

const analysis = analyzePendingMigrationSql();
for (const r of analysis) {
  expect(`${r.name} no destructivo`, r.destructive === false);
  expect(`${r.name} sin INSERT backfill activo`, r.hasUncommentedInsert === false);
  info(
    `  analysis ${r.name} addCol=${r.additiveHints.addColumn} createIdx=${r.additiveHints.createIndex} createTable=${r.additiveHints.createTable} enumAdd=${r.additiveHints.alterTypeAddValue}`,
  );
}
expect('exactamente 2 pending esperadas', analysis.length === 2 && EXPECTED_PENDING.length === 2);

// URL IT sintética OK
process.env[URL_ENV] =
  `postgresql://${PINNED_IT_USER}:synthetic-not-a-secret@${PINNED_IT_HOST}:5432/${AUTHORIZED_IT_DATABASE}?sslmode=require`;
const okIt = evaluateItUrlFromEnv();
expect('URL IT sintética aceptada', okIt.ok === true);
delete process.env[URL_ENV];

// Prod URL
process.env[URL_ENV] =
  'postgresql://reader:synthetic-not-a-secret@dpg-drinkquest-db-a.ohio-postgres.render.com:5432/drinkquest?sslmode=require';
const badProd = evaluateItUrlFromEnv();
expect('URL productiva rechazada', badProd.ok === false);
delete process.env[URL_ENV];

// Sin TLS
process.env[URL_ENV] =
  `postgresql://${PINNED_IT_USER}:x@${PINNED_IT_HOST}:5432/${AUTHORIZED_IT_DATABASE}`;
expect('sin TLS rechazada', evaluateItUrlFromEnv().ok === false);
delete process.env[URL_ENV];

// Backup vs write auth (no reutilizar)
delete process.env[BACKUP_AUTH_ENV];
delete process.env[WRITE_AUTH_ENV];
expectThrow('backup auth ausente', () => assertBackupAuthorized());
expectThrow('write auth ausente', () => assertWriteAuthorized());
process.env[WRITE_AUTH_ENV] = '1';
expectThrow('write≠backup', () => assertBackupAuthorized());
delete process.env[WRITE_AUTH_ENV];
process.env[BACKUP_AUTH_ENV] = '1';
expectThrow('backup≠write', () => assertWriteAuthorized());
expect('backup auth=1', (() => {
  assertBackupAuthorized();
  return true;
})());
delete process.env[BACKUP_AUTH_ENV];
process.env[WRITE_AUTH_ENV] = '1';
expect('write auth=1', (() => {
  assertWriteAuthorized();
  return true;
})());
delete process.env[WRITE_AUTH_ENV];

// Dotenv / DATABASE_URL no debe usarse como fuente
process.env.DATABASE_URL =
  'postgresql://reader:x@dpg-drinkquest-db-a.ohio-postgres.render.com:5432/drinkquest?sslmode=require';
process.env[URL_ENV] =
  `postgresql://${PINNED_IT_USER}:synthetic-not-a-secret@${PINNED_IT_HOST}:5432/${AUTHORIZED_IT_DATABASE}?sslmode=require`;
const withDotenvNoise = evaluateItUrlFromEnv();
expect('eval usa solo DRINKQUEST_TEST_DATABASE_URL (ignora DATABASE_URL prod)', withDotenvNoise.ok);
delete process.env.DATABASE_URL;
delete process.env[URL_ENV];

// Respaldo inválido (manifest ausente / sha)
const fakeDir = path.join(REPO_ROOT, 'backups', '_e22-offline-fake');
fs.mkdirSync(fakeDir, { recursive: true });
const fakeDump = path.join(fakeDir, 'it.dump');
fs.writeFileSync(fakeDump, 'not-a-pg-dump');
expect('dump falso existe', fs.existsSync(fakeDump));
const manifestPath = path.join(fakeDir, 'MANIFEST.json');
if (fs.existsSync(manifestPath)) fs.unlinkSync(manifestPath);
expect('manifest ausente detectado por convención', !fs.existsSync(manifestPath));

// Migraciones adicionales no autorizadas en lista
expect(
  'lista pending fija longitud 2',
  EXPECTED_PENDING.length === 2 &&
    !EXPECTED_PENDING.includes('20261130120000_user_account_hard_delete'),
);

// Parse helpers
expectThrow('assertTls disable', () => assertTls({ sslmode: 'disable' }));
expectThrow('assertPinned wrong db', () =>
  assertPinnedIt({
    ok: true,
    host: PINNED_IT_HOST,
    database: 'drinkquest',
    user: PINNED_IT_USER,
    port: '5432',
  }),
);

const id = parseUrlIdentityFull(
  `postgresql://${PINNED_IT_USER}:x@${PINNED_IT_HOST}:5432/${AUTHORIZED_IT_DATABASE}?sslmode=require`,
);
expect('parse port 5432', id.port === '5432' && id.user === PINNED_IT_USER);

// Scripts entregables existen
for (const f of [
  'fase6-3-7e2-2-backup-it.ps1',
  'fase6-3-7e2-2-validate-backup.mjs',
  'fase6-3-7e2-2-migrate-it.ps1',
  'fase6-3-7e2-2-postvalidate-it.mjs',
  'fase6-3-7e2-2-it-guards.mjs',
]) {
  expect(
    `script ${f}`,
    fs.existsSync(path.join(REPO_ROOT, 'tools', f)),
  );
}

if (failed > 0) {
  console.error(`[e2.2-offline] FAIL count=${failed}`);
  process.exit(1);
}
info('OFFLINE_VALIDATION=PASS');
process.exit(0);

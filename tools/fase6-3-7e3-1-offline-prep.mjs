#!/usr/bin/env node
/**
 * Fase 6.3.7E.3.1 — preparación offline account-deletion IT (sin PostgreSQL).
 *
 *   node tools/fase6-3-7e3-1-offline-prep.mjs
 *
 * Valida: HEAD, MANIFEST respaldo, existencia de 11 tests, cleanup acotado,
 * mocks de workers apagados, constantes post-60, aislamiento documentado.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CLOSED_BACKUP,
  EXPECTED_APPLIED_AFTER,
  EXPECTED_HEAD,
  assertBackupManifestValid,
  assertExpectedHead,
} from './fase6-3-7e2-2-it-guards.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const SPEC = path.join(
  REPO_ROOT,
  'src/modules/users/account-deletion.integration.spec.ts',
);
const FIXTURES = path.join(REPO_ROOT, 'src/modules/users/fase6-2-it-fixtures.ts');

const EXPECTED_ITS = [
  'identidad pinneada',
  'fixtures de terceros presentes',
  'ADMIN no puede hard-delete',
  'USER hard-delete: tercero/chat/coleccion/report/QR; re-registro nuevo id; storage outbox',
  'BAR sin Stripe: cierra local, QR ACTIVE→EXPIRED, reserva tercero',
  'BAR con Stripe: 409 + assistance idempotente (doble request)',
  'CommercialLead: persistencia, honeypot, idempotencia, dedupe, mail fail, sin BAR',
  'permiso admin commercial leads: USER/BAR rechazados, ADMIN OK',
  'concurrencia: dos deletes USER concurrentes',
  'concurrencia + dedupe CommercialLead',
  'rollback: clearRevoked si falla tras markRevoked (USER)',
];

function log(msg) {
  console.log(`[e3.1-offline-prep] ${msg}`);
}

function die(msg) {
  console.error(`[e3.1-offline-prep] FAIL: ${msg}`);
  process.exit(1);
}

function main() {
  log(`expected_head=${EXPECTED_HEAD}`);
  log(`expected_applied_after=${EXPECTED_APPLIED_AFTER}`);
  assertExpectedHead();

  const man = assertBackupManifestValid(path.join(CLOSED_BACKUP.dir, 'MANIFEST.json'), {
    expectedSha256: CLOSED_BACKUP.sha256,
    expectedBytes: CLOSED_BACKUP.bytes,
  });
  log(`MANIFEST_OK sha=${man.liveSha.slice(0, 12)} bytes=${man.liveBytes}`);

  if (!fs.existsSync(SPEC)) die('spec ausente');
  if (!fs.existsSync(FIXTURES)) die('fixtures ausente');
  const spec = fs.readFileSync(SPEC, 'utf8');
  const fixtures = fs.readFileSync(FIXTURES, 'utf8');

  const itMatches = [...spec.matchAll(/\bit\(\s*'([^']+)'/g)].map((m) => m[1]);
  log(`it_count=${itMatches.length}`);
  if (itMatches.length !== 11) die(`esperado 11 it(); got ${itMatches.length}`);
  for (const name of EXPECTED_ITS) {
    if (!itMatches.includes(name)) die(`falta it: ${name}`);
  }
  log('IT_INVENTORY=PASS (11)');

  if (!/ACCOUNT_DELETION_IT\s*===\s*'1'/.test(spec)) {
    die('gate ACCOUNT_DELETION_IT ausente');
  }
  if (!/assertPinnedItUrl/.test(spec)) die('assertPinnedItUrl ausente');
  if (!/drinkquest_integration_test/.test(spec)) die('DB pin ausente en spec');
  if (!/onModuleDestroy\(\)/.test(spec)) die('workers onModuleDestroy ausente');
  if (!/markPendingDelete:\s*async\s*\(\)\s*=>\s*undefined/.test(spec)) {
    die('lifecycle mock ausente — riesgo de side-effects R2 reales');
  }
  log('SPEC_GATES=PASS');

  if (!/cleanupItFixtureSet/.test(fixtures)) die('cleanupItFixtureSet ausente');
  if (!/@it\.fixture\.test/.test(fixtures)) die('emails fixture dominio ausente');
  if (/storageDeletionJob\.deleteMany|storage_deletion_jobs/.test(fixtures)) {
    die('cleanup no debe borrar storage_deletion_jobs globalmente');
  }
  if (/storageObjectLifecycle\.deleteMany|storage_object_lifecycles/.test(fixtures)) {
    die('cleanup no debe borrar storage_object_lifecycles globalmente');
  }
  log('CLEANUP_SCOPED=PASS (solo emails/runId fixture; no jobs globales)');

  // Hipótesis PENDING=4 (offline): 2 hard-delete USER × 2 corridas fase6-2-final-validation
  log('PENDING_JOBS_HYPOTHESIS=2_USER_hard_deletes_per_suite × 2_jest_runs_fase6-2-final → 4');
  log('PENDING_JOBS_POLICY=preservar; no procesar; no limpieza global');

  if (EXPECTED_APPLIED_AFTER !== 60) die('EXPECTED_APPLIED_AFTER≠60');
  log('POST60_CONSTANT=PASS');

  // Cobertura / deuda (no reduce assertions)
  log('GAP: no assert FCM family_id purge / lifecycle rows / DEFERRED / account_deletion_audits');
  log('GAP: doc vs suite — senderId null y NotFound en 2º concurrent delete no assertados');
  log('COMPAT: schema post-60 OK si migrate aplicado; lifecycle mockeado → IT ≠ proveedor R2 real');
  log('DISTINCTION: PG real + Redis/R2/FCM/Stripe/Brevo/sockets SIMULADOS');

  log('OFFLINE_PREP=PASS');
  process.exit(0);
}

main();

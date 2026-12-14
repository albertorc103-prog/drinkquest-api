#!/usr/bin/env node
/**
 * Arranque Cloud IT (E.4.7 / E.4.12) — independiente de scripts/render-bootstrap.mjs / render:start.
 *
 * - Guards IT (PG + Redis private + anti-prod).
 * - Sin seed / catalog / migrate automático.
 * - Harness R1–R8 solo con autorización explícita + RUN_ID completo (hash SHA-256).
 * - Marcador anti-reinicio: Redis SET NX (en harness) + marcador local secundario.
 * - Fallo de pruebas del harness NO impide arranque API (sí se registra FAIL).
 *
 * No imprime secretos.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertCloudItEnvironment, isHarnessRunAuthorized } from './fase6-3-7e4-7-it-env-guard.mjs';
import { hashHarnessRunId } from './fase6-3-7e4-7-harness-run-marker.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const HARNESS = path.join(__dirname, 'fase6-3-7e4-3-redis-it-harness.mjs');

function info(msg) { console.log(`[e4.7-it-start] ${msg}`); }
function fail(msg, code = 1) { console.error(`[e4.7-it-start] FAIL: ${msg}`); process.exit(code); }

function truthy(v) {
  return ['1', 'true', 'yes', 'on'].includes(String(v || '').toLowerCase());
}

/** Marcador local secundario — usa hash completo (no prefijo 8). /tmp efímero en Free. */
function markerPath(runHash) {
  const safe = String(runHash).replace(/[^a-f0-9]/gi, '').toLowerCase();
  if (safe.length !== 64) throw new Error('marker_run_hash_invalid');
  return path.join('/tmp', `dq-it-redis-harness-done-${safe}`);
}

function writeLocalMarker(runHash, status) {
  try {
    const marker = markerPath(runHash);
    fs.writeFileSync(
      marker,
      `status=${status}\nat=${new Date().toISOString()}\nrun_hash=${runHash}\n`,
      'utf8',
    );
    info(`harness_local_marker_written status=${status} hash_fp=${runHash.slice(0, 12)}`);
  } catch (e) {
    info(`harness_marker_write_warn=${e instanceof Error ? e.message : 'unknown'}`);
  }
}

/**
 * Ejecuta harness una vez. No aborta el proceso por FAIL de pruebas (exit 2).
 * Exit harness: 0=PASS/SKIP, 2=tests FAIL tras claim, 1=infra pre-claim.
 */
function runHarnessOnce() {
  const runToken = String(process.env.DRINKQUEST_IT_REDIS_HARNESS_RUN_ID || '').trim();
  if (!runToken) {
    fail('harness_authorized_but_missing_DRINKQUEST_IT_REDIS_HARNESS_RUN_ID');
  }
  const runHash = hashHarnessRunId(runToken);
  const marker = markerPath(runHash);
  if (fs.existsSync(marker)) {
    info(`harness_skip already_completed hash_fp=${runHash.slice(0, 12)}`);
    return { skipped: true, runHash };
  }

  const host = String(process.env.DRINKQUEST_IT_REDIS_HOST_PIN || '').trim().toLowerCase();
  const serviceId = String(process.env.DRINKQUEST_IT_REDIS_SERVICE_ID || host).trim();
  if (!host || !serviceId) fail('redis_pins_required_for_harness');

  if (!process.env.DRINKQUEST_REDIS_IT_URL && process.env.REDIS_URL) {
    process.env.DRINKQUEST_REDIS_IT_URL = process.env.REDIS_URL;
  }

  info(`harness_begin hash_fp=${runHash.slice(0, 12)} instance=${process.env.DRINKQUEST_IT_INSTANCE_ID}`);
  const args = [
    HARNESS,
    '--live',
    '--redis-mode', 'private',
    '--expected-host', host,
    '--expected-service-id', serviceId,
    // E.4.12: RUN_ID completo (no slice 0..8)
    '--run-id', runToken,
    '--timeout-ms', String(process.env.DRINKQUEST_IT_REDIS_HARNESS_TIMEOUT_MS || '120000'),
  ];
  const result = spawnSync(process.execPath, args, {
    cwd: ROOT,
    env: process.env,
    stdio: 'inherit',
  });
  const status = result.status ?? 1;

  if (status === 0) {
    writeLocalMarker(runHash, 'pass_or_skip');
    info('harness_R1_R8=PASS_OR_SKIP');
    return { ok: true, status, runHash };
  }

  if (status === 2) {
    // Pruebas FAIL tras claim Redis — no reintentar; API debe arrancar.
    writeLocalMarker(runHash, 'tests_fail');
    info('harness_tests_failed');
    info('harness_R1_R8=FAIL');
    return { ok: false, status, runHash, testsFailed: true };
  }

  // Infra / pre-claim: no marcador local permanente (permite reintento si Redis claim no ocurrió).
  info(`harness_infra_or_preclaim_fail exit=${status}`);
  info('harness_R1_R8=FAIL');
  return { ok: false, status, runHash, testsFailed: false };
}

function maybeRunResidualAudit() {
  const authorized = String(process.env.DRINKQUEST_IT_RESIDUAL_AUDIT_AUTHORIZED || '') === '1';
  if (!authorized) {
    info('residual_audit_not_authorized_skip');
    return;
  }
  if (String(process.env.DRINKQUEST_IT_INSTANCE_ID || '') !== 'it-01') {
    info('residual_audit_skip instance_not_it-01');
    return;
  }
  if (String(process.env.DRINKQUEST_IT_RUN_REDIS_HARNESS || '') === '1') {
    info('residual_audit_skip harness_must_stay_off');
    return;
  }
  info('residual_audit_startup_begin');
  const audit = path.join(__dirname, 'fase6-3-7e4-residual-readonly-audit.mjs');
  const result = spawnSync(process.execPath, [audit, '--live'], {
    cwd: ROOT,
    env: process.env,
    stdio: 'inherit',
  });
  info(`residual_audit_startup_exit=${result.status ?? 1}`);
}

function startApi() {
  const mainJs = path.join(ROOT, 'dist', 'main.js');
  if (!fs.existsSync(mainJs)) {
    fail('dist_main_missing_run_build_first');
  }
  info(`api_start instance=${process.env.DRINKQUEST_IT_INSTANCE_ID}`);
  if (truthy(process.env.DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER)) {
    info('storage_deletion_worker_disabled=1');
  }
  if (truthy(process.env.DRINKQUEST_IT_DISABLE_SUBSCRIPTION_CANCELLATION_WORKER)) {
    info('subscription_cancellation_worker_disabled=1');
  }
  const child = spawn(process.execPath, [mainJs], {
    cwd: ROOT,
    env: process.env,
    stdio: 'inherit',
  });
  const shutdown = (sig) => {
    info(`signal=${sig}`);
    try { child.kill(sig); } catch { /* ignore */ }
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  child.on('exit', (code, signal) => {
    info(`api_exit code=${code} signal=${signal || 'none'}`);
    process.exit(code ?? 1);
  });
}

(async () => {
  try {
    info('cloud_it_start');
    const report = assertCloudItEnvironment(process.env);
    for (const c of report.checks) info(`guard_ok ${c}`);
    if (report.secondaryRisks?.length) {
      for (const p of report.secondaryRisks) info(`SECONDARY_RISK ${p}`);
    }

    const is01 = String(process.env.DRINKQUEST_IT_INSTANCE_ID) === 'it-01';
    if (isHarnessRunAuthorized(process.env)) {
      if (!is01) {
        info('harness_skip instance_not_it-01');
      } else {
        runHarnessOnce();
        // Siempre continuar a API tras intento de harness (PASS/SKIP/FAIL).
        info('harness_phase_done_starting_api');
      }
    } else {
      info('harness_not_authorized_skip');
    }

    maybeRunResidualAudit();
    startApi();
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
})();

#!/usr/bin/env node
/**
 * Arranque Cloud IT (E.4.7) — independiente de scripts/render-bootstrap.mjs / render:start.
 *
 * - Guards IT (PG + Redis private + anti-prod).
 * - Sin seed / catalog / migrate automático.
 * - Harness R1–R8 solo con autorización explícita + run-id único (no en cada reinicio).
 * - Luego arranca API (dist/main.js).
 *
 * No imprime secretos.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertCloudItEnvironment, isHarnessRunAuthorized } from './fase6-3-7e4-7-it-env-guard.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const HARNESS = path.join(__dirname, 'fase6-3-7e4-3-redis-it-harness.mjs');

function info(msg) { console.log(`[e4.7-it-start] ${msg}`); }
function fail(msg, code = 1) { console.error(`[e4.7-it-start] FAIL: ${msg}`); process.exit(code); }

function truthy(v) {
  return ['1', 'true', 'yes', 'on'].includes(String(v || '').toLowerCase());
}

function markerPath(runToken) {
  const safe = String(runToken).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || 'invalid';
  return path.join('/tmp', `dq-it-redis-harness-done-${safe}`);
}

function runHarnessOnce() {
  const runToken = String(process.env.DRINKQUEST_IT_REDIS_HARNESS_RUN_ID || '').trim();
  if (!runToken) {
    fail('harness_authorized_but_missing_DRINKQUEST_IT_REDIS_HARNESS_RUN_ID');
  }
  const marker = markerPath(runToken);
  if (fs.existsSync(marker)) {
    info(`harness_skip already_completed run_id_token_fp=${runToken.slice(0, 8)}`);
    return;
  }

  const host = String(process.env.DRINKQUEST_IT_REDIS_HOST_PIN || '').trim().toLowerCase();
  const serviceId = String(process.env.DRINKQUEST_IT_REDIS_SERVICE_ID || host).trim();
  if (!host || !serviceId) fail('redis_pins_required_for_harness');

  // Preferir URL dedicada IT; fallback REDIS_URL ya guardado
  if (!process.env.DRINKQUEST_REDIS_IT_URL && process.env.REDIS_URL) {
    process.env.DRINKQUEST_REDIS_IT_URL = process.env.REDIS_URL;
  }

  info(`harness_begin token_fp=${runToken.slice(0, 8)} instance=${process.env.DRINKQUEST_IT_INSTANCE_ID}`);
  const args = [
    HARNESS,
    '--live',
    '--redis-mode', 'private',
    '--expected-host', host,
    '--expected-service-id', serviceId,
    '--run-id', runToken.slice(0, 8),
    '--timeout-ms', String(process.env.DRINKQUEST_IT_REDIS_HARNESS_TIMEOUT_MS || '120000'),
  ];
  const result = spawnSync(process.execPath, args, {
    cwd: ROOT,
    env: process.env,
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    fail(`harness_exit_${result.status ?? 'null'}`, result.status || 1);
  }
  try {
    fs.writeFileSync(marker, `ok ${new Date().toISOString()}\n`, 'utf8');
  } catch (e) {
    info(`harness_marker_write_warn=${e instanceof Error ? e.message : 'unknown'}`);
  }
  info('harness_R1_R8=PASS');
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

    // Solo instancia it-01 ejecuta harness; it-02 nunca
    const is01 = String(process.env.DRINKQUEST_IT_INSTANCE_ID) === 'it-01';
    if (isHarnessRunAuthorized(process.env)) {
      if (!is01) {
        info('harness_skip instance_not_it-01');
      } else {
        runHarnessOnce();
      }
    } else {
      info('harness_not_authorized_skip');
    }

    startApi();
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
})();

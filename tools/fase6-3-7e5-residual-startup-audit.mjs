#!/usr/bin/env node
/**
 * Auditoría residual E.4 adaptada a arranque controlado.
 * Render Free no dispone de Shell. Este mecanismo corre dentro del proceso IT-01,
 * antes de escuchar HTTP, y solo escribe conteos en logs privados.
 *
 * No crea endpoint público.
 * No se despliega en esta fase.
 * Default: no ejecutar.
 * No repite R1–R8. No borra claims. No imprime secretos.
 */
import { pathToFileURL } from 'node:url';
import {
  assertReadonlyCommand,
  classifyKey,
  isResidualAuditAuthorized,
  residualScanPatterns,
} from './fase6-3-7e4-residual-readonly-audit.mjs';

function info(msg) { console.log(`[e5-residual-boot] ${msg}`); }
function fail(msg) { console.error(`[e5-residual-boot] FAIL: ${msg}`); process.exit(1); }

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);

export function shouldRunResidualOnStartup(env = process.env) {
  if (!isResidualAuditAuthorized(env)) return { run: false, reason: 'auth_off' };
  if (String(env.DRINKQUEST_IT_ENV || '') !== '1') return { run: false, reason: 'not_cloud_it' };
  if (String(env.DRINKQUEST_IT_INSTANCE_ID || '') !== 'it-01') return { run: false, reason: 'instance_not_it-01' };
  if (String(env.DRINKQUEST_IT_RUN_REDIS_HARNESS || '') === '1') return { run: false, reason: 'harness_must_stay_off' };
  if (!env.REDIS_URL && !env.DRINKQUEST_REDIS_IT_URL) return { run: false, reason: 'redis_url_absent' };
  return { run: true, reason: 'authorized_private_startup' };
}

export function buildControlledStartupPlan() {
  return {
    where: 'proceso de arranque IT-01, antes de listen HTTP',
    shellRequired: false,
    publicEndpoint: false,
    deployNow: false,
    auth: 'DRINKQUEST_IT_RESIDUAL_AUDIT_AUTHORIZED=1 solo en una ventana futura autorizada',
    reads: ['SCAN', 'EXISTS', 'TTL', 'TYPE'],
    preserve: ['dq:e4it:harness:claimed:*'],
    forbidden: ['DEL', 'UNLINK', 'FLUSHDB', 'FLUSHALL', 'SET', 'KEYS'],
    namespaces: residualScanPatterns(),
    output: 'conteos y clases en logs privados; nunca valores ni URLs',
    doNotRepeat: 'R1–R8',
    afterAudit: 'continuar arranque API; no dejar el resultado en una ruta pública',
    startCommandUnchangedUntilDeploy: 'node tools/fase6-3-7e4-7-it-render-start.mjs',
  };
}

export function assertNoPublicSurface(plan = buildControlledStartupPlan()) {
  if (plan.publicEndpoint) throw new Error('public_endpoint_forbidden');
  if (plan.shellRequired) throw new Error('shell_not_available_on_free');
  if (plan.deployNow) throw new Error('deploy_forbidden_in_prep');
  const blob = JSON.stringify(plan);
  if (/\/api\/v1\/.*residual|diagnostics\/ip|x-forwarded-for/i.test(blob)) {
    throw new Error('public_diagnostic_surface');
  }
  return true;
}

async function runOffline() {
  info('mode=offline');
  const idle = shouldRunResidualOnStartup({});
  if (idle.run) throw new Error('default_must_not_run');
  info('default_off=PASS');

  const noAuth = shouldRunResidualOnStartup({
    DRINKQUEST_IT_ENV: '1',
    DRINKQUEST_IT_INSTANCE_ID: 'it-01',
    REDIS_URL: 'redis://example.invalid',
  });
  if (noAuth.run) throw new Error('auth_required');
  info('auth_gate=PASS');

  const other = shouldRunResidualOnStartup({
    DRINKQUEST_IT_RESIDUAL_AUDIT_AUTHORIZED: '1',
    DRINKQUEST_IT_ENV: '1',
    DRINKQUEST_IT_INSTANCE_ID: 'it-02',
    REDIS_URL: 'redis://example.invalid',
  });
  if (other.run || other.reason !== 'instance_not_it-01') throw new Error('it02_must_skip');
  info('it01_only=PASS');

  const harness = shouldRunResidualOnStartup({
    DRINKQUEST_IT_RESIDUAL_AUDIT_AUTHORIZED: '1',
    DRINKQUEST_IT_ENV: '1',
    DRINKQUEST_IT_INSTANCE_ID: 'it-01',
    DRINKQUEST_IT_RUN_REDIS_HARNESS: '1',
    REDIS_URL: 'redis://example.invalid',
  });
  if (harness.run) throw new Error('harness_must_block_residual');
  info('harness_stays_off=PASS');

  const ready = shouldRunResidualOnStartup({
    DRINKQUEST_IT_RESIDUAL_AUDIT_AUTHORIZED: '1',
    DRINKQUEST_IT_ENV: '1',
    DRINKQUEST_IT_INSTANCE_ID: 'it-01',
    DRINKQUEST_IT_RUN_REDIS_HARNESS: '0',
    REDIS_URL: 'redis://example.invalid',
  });
  if (!ready.run) throw new Error('authorized_startup_should_arm');
  info('authorized_startup_arm=PASS');

  const plan = buildControlledStartupPlan();
  assertNoPublicSurface(plan);
  if (plan.namespaces.some((p) => p === '*' || p === 'dq:*')) throw new Error('scan_too_broad');
  info(`scan_patterns=${plan.namespaces.length}`);

  assertReadonlyCommand('SCAN');
  let rejected = false;
  try { assertReadonlyCommand('DEL'); } catch { rejected = true; }
  if (!rejected) throw new Error('del_rejected');
  info('readonly_gate=PASS');

  const claim = classifyKey('dq:e4it:harness:claimed:abc');
  if (claim.action !== 'PRESERVE') throw new Error('claim_preserve');
  info('claim_preserve=PASS');

  const { readFileSync } = await import('node:fs');
  const startSrc = readFileSync(new URL('./fase6-3-7e4-7-it-render-start.mjs', import.meta.url), 'utf8');
  if (!startSrc.includes('residual_audit_not_authorized_skip')) throw new Error('startup_gate_missing');
  if (!startSrc.includes('maybeRunResidualAudit')) throw new Error('startup_hook_missing');
  if (startSrc.includes('harness_R1_R8=PASS_OR_SKIP') && !startSrc.includes('harness_not_authorized_skip')) {
    throw new Error('harness_gate_missing');
  }
  info('next_it_deploy_hook_prepared=PASS');

  info('deploy_not_performed=PASS');
  info('live_residual_not_executed=PASS');
  info('OFFLINE_RESIDUAL_STARTUP=PASS');
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  try {
    if (has('--offline')) {
      await runOffline();
      process.exit(0);
    }
    if (has('--prepare')) {
      console.log(JSON.stringify(buildControlledStartupPlan(), null, 2));
      process.exit(0);
    }
    fail('Use --offline | --prepare. La ejecución live queda para un arranque controlado posterior, sin deploy en esta fase.');
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
}

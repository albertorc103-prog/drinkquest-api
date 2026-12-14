#!/usr/bin/env node
/**
 * Auditoría residual Redis IT — solo lectura / plan (E.4 cierre).
 *
 * Modo --offline: valida namespaces, exclusiones de claim y semántica
 *   "cleanup reportado ≠ ausencia residual comprobada". Sin red.
 * Modo --live: reservado (requiere DRINKQUEST_IT_RESIDUAL_AUDIT_AUTHORIZED=1
 *   + URL IT). NO se ejecuta en E.4 cierre sin autorización explícita.
 *
 * Preserva claims. No DEL. No FLUSH. No imprime secretos.
 */
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { hashHarnessRunId, HARNESS_CLAIM_KEY_PREFIX, isHarnessClaimKey } from './fase6-3-7e4-7-harness-run-marker.mjs';

function info(msg) { console.log(`[e4-residual] ${msg}`); }
function fail(msg) { console.error(`[e4-residual] FAIL: ${msg}`); process.exit(1); }

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);

/** Runs conocidos (truncado histórico + corridas actuales). */
export const KNOWN_RUN_IDS = Object.freeze([
  'e44-clou', // truncado pre-E.4.12 (legacy)
  'e44-cloud-20261209-01',
  'e44-cloud-20261209-02',
]);

export const PREFIXES = Object.freeze({
  harness: 'dq:e4it:',
  throttle: 'dq:thrtl:v1:',
  wsrl: 'dq:wsrl:v1:',
  claim: HARNESS_CLAIM_KEY_PREFIX,
  online: 'online:',
  onlineSock: 'online_sock:',
  deny: 'auth:revoked_sid:',
});

export function patternsForRun(runId) {
  const id = String(runId);
  return {
    runId: id,
    harnessKeys: `${PREFIXES.harness}${id}:*`,
    denyKey: `${PREFIXES.deny}${id}`,
    onlineUser: `${PREFIXES.online}u:${id}`,
    onlineSock: `${PREFIXES.onlineSock}u:${id}:*`,
    claimKey: `${PREFIXES.claim}${hashHarnessRunId(id.length >= 8 ? id : `pad-${id}`)}`,
    note:
      'Throttle/WS digests son SHA-256 truncados; no se listan por KEYS * — solo SCAN con MATCH de prefijo IT + filtro por run en valor/tracker offline.',
  };
}

export function classifyKey(key) {
  const k = String(key);
  if (isHarnessClaimKey(k)) return { class: 'claim', action: 'PRESERVE' };
  if (k.startsWith(PREFIXES.harness)) return { class: 'harness_fixture', action: 'REPORT_ONLY' };
  if (k.startsWith(PREFIXES.throttle)) return { class: 'throttle', action: 'REPORT_ONLY' };
  if (k.startsWith(PREFIXES.wsrl)) return { class: 'ws_rate', action: 'REPORT_ONLY' };
  if (k.startsWith(PREFIXES.online) || k.startsWith(PREFIXES.onlineSock)) {
    return { class: 'presence', action: 'REPORT_ONLY' };
  }
  if (k.startsWith(PREFIXES.deny)) return { class: 'denylist', action: 'REPORT_ONLY' };
  return { class: 'foreign_or_unknown', action: 'DO_NOT_TOUCH' };
}

/**
 * Distingue cleanup del harness (DEL de claves trackeadas en corrida)
 * de una auditoría residual completa.
 */
export function interpretCleanupVsResidual(opts) {
  const deleted = Number(opts.cleanupKeysDeleted ?? 0);
  const claimPreserved = opts.claimPreserved === true;
  const residualProvenAbsent = opts.residualScanComplete === true && opts.residualCount === 0;
  return {
    cleanupReported: deleted > 0,
    cleanupKeysDeleted: deleted,
    claimPreserved,
    residualAbsenceProven: residualProvenAbsent,
    statement: residualProvenAbsent
      ? 'residual_absence_proven_by_readonly_scan'
      : 'cleanup_reported_does_not_prove_zero_residuals',
  };
}

export function buildReadonlyScanPlan(runIds = KNOWN_RUN_IDS) {
  const plans = runIds.map(patternsForRun);
  return {
    mode: 'readonly',
    method: 'SCAN MATCH (no KEYS *)',
    preserve: [`${PREFIXES.claim}*`],
    forbidden: ['FLUSHDB', 'FLUSHALL', 'DEL *', 'UNLINK foreign'],
    runs: plans,
    network: 'Render private (Shell IT-01) when authorized — not Windows allowlist',
  };
}

/** Patrones SCAN acotados a namespaces propios de prueba. */
export function residualScanPatterns(runIds = KNOWN_RUN_IDS) {
  const patterns = [];
  for (const runId of runIds) {
    const p = patternsForRun(runId);
    patterns.push(p.harnessKeys);
    patterns.push(`${PREFIXES.deny}${runId}*`);
    patterns.push(`${PREFIXES.online}u:${runId}*`);
    patterns.push(`${PREFIXES.onlineSock}u:${runId}*`);
  }
  patterns.push(`${PREFIXES.claim}*`);
  patterns.push(`${PREFIXES.throttle}*`);
  patterns.push(`${PREFIXES.wsrl}*`);
  return patterns;
}

export function assertReadonlyCommand(command) {
  const cmd = String(command || '').trim().toUpperCase();
  const allowed = new Set(['SCAN', 'EXISTS', 'TTL', 'TYPE', 'SCARD', 'GET']);
  if (!allowed.has(cmd)) {
    throw new Error(`readonly_command_rejected:${cmd}`);
  }
  return true;
}

export function isResidualAuditAuthorized(env = process.env) {
  return String(env.DRINKQUEST_IT_RESIDUAL_AUDIT_AUTHORIZED || '') === '1';
}

export function buildPrivateExecutionProcedure() {
  return {
    where: 'Render Shell privado de IT-01 (srv-dccos7brjlhs739od40g)',
    auth: 'DRINKQUEST_IT_RESIDUAL_AUDIT_AUTHORIZED=1',
    command: 'node tools/fase6-3-7e4-residual-readonly-audit.mjs --live',
    network: 'REDIS_URL interno ya presente en el proceso IT; no usar allowlist pública',
    reads: ['SCAN', 'EXISTS', 'TTL', 'TYPE'],
    preserve: ['dq:e4it:harness:claimed:*'],
    forbidden: ['DEL', 'UNLINK', 'FLUSHDB', 'FLUSHALL', 'SET', 'KEYS'],
    namespaces: residualScanPatterns(),
    doNotRepeat: 'R1–R8',
    print: 'conteos y clases; nunca valores ni URLs',
  };
}

async function scanMatch(redis, pattern) {
  assertReadonlyCommand('SCAN');
  let cursor = '0';
  const keys = [];
  do {
    const reply = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
    cursor = String(reply[0]);
    for (const key of reply[1] || []) keys.push(String(key));
  } while (cursor !== '0');
  return keys;
}

async function runLive(env = process.env) {
  if (!isResidualAuditAuthorized(env)) {
    fail('DRINKQUEST_IT_RESIDUAL_AUDIT_AUTHORIZED=1 requerido');
  }
  const instance = String(env.DRINKQUEST_IT_INSTANCE_ID || '');
  if (instance && instance !== 'it-01') {
    fail('residual_audit_solo_it-01');
  }
  const url = env.REDIS_URL || env.DRINKQUEST_REDIS_IT_URL;
  if (!url) fail('REDIS_URL_ausente_en_shell_privado');

  const { default: Redis } = await import('ioredis');
  const redis = new Redis(url, {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: 10000,
  });
  try {
    await redis.connect();
    const summary = [];
    for (const pattern of residualScanPatterns()) {
      const keys = await scanMatch(redis, pattern);
      const classes = {};
      let preserved = 0;
      let foreign = 0;
      for (const key of keys) {
        const c = classifyKey(key);
        classes[c.class] = (classes[c.class] || 0) + 1;
        if (c.action === 'PRESERVE') {
          preserved += 1;
          assertReadonlyCommand('EXISTS');
          await redis.exists(key);
        }
        if (c.action === 'DO_NOT_TOUCH') foreign += 1;
      }
      summary.push({
        pattern,
        count: keys.length,
        classes,
        preserved,
        foreignUntouched: foreign,
      });
    }
    info(`live_patterns=${summary.length}`);
    for (const row of summary) {
      info(`scan pattern=${row.pattern} count=${row.count} preserved=${row.preserved} foreign=${row.foreignUntouched} classes=${JSON.stringify(row.classes)}`);
    }
    info('LIVE_RESIDUAL_AUDIT=DONE readonly=1 claims_preserved=1');
  } finally {
    try { redis.disconnect(); } catch { /* ignore */ }
  }
}

async function runOffline() {
  info('mode=offline');
  const plan = buildReadonlyScanPlan();
  if (plan.runs.length < 3) throw new Error('known_runs_incomplete');
  info(`plan_runs=${plan.runs.length} method=${plan.method}`);

  // Claims nunca se clasifican para borrado
  const claimKey = `${PREFIXES.claim}${hashHarnessRunId('e44-cloud-20261209-02')}`;
  const c = classifyKey(claimKey);
  if (c.action !== 'PRESERVE') throw new Error('claim_must_preserve');
  info('claim_preserve=PASS');

  const foreign = classifyKey('prod:something:else');
  if (foreign.action !== 'DO_NOT_TOUCH') throw new Error('foreign_must_not_touch');
  info('foreign_do_not_touch=PASS');

  const fixture = classifyKey('dq:e4it:e44-cloud-20261209-02:auth:force_disconnect');
  if (fixture.action !== 'REPORT_ONLY') throw new Error('fixture_report_only');

  // cleanup 12 ≠ zero residual proven
  const interp = interpretCleanupVsResidual({
    cleanupKeysDeleted: 12,
    claimPreserved: true,
    residualScanComplete: false,
  });
  if (interp.residualAbsenceProven) throw new Error('must_not_claim_absence_without_scan');
  if (interp.statement !== 'cleanup_reported_does_not_prove_zero_residuals') {
    throw new Error('cleanup_vs_residual_semantics');
  }
  info('cleanup_vs_residual_semantics=PASS');

  const proven = interpretCleanupVsResidual({
    cleanupKeysDeleted: 12,
    claimPreserved: true,
    residualScanComplete: true,
    residualCount: 0,
  });
  if (!proven.residualAbsenceProven) throw new Error('scan_zero_should_prove');
  info('residual_absence_requires_scan=PASS');

  // Truncated vs full hash distinct
  const hFull = hashHarnessRunId('e44-cloud-20261209-02');
  const hTrunc = hashHarnessRunId('e44-clou');
  if (hFull === hTrunc) throw new Error('truncated_full_hash_collision');
  info(`hash_fp_current=${hFull.slice(0, 12)} truncated_legacy_fp=${hTrunc.slice(0, 12)}`);

  // Redis Free persistence limitation documented in plan output
  info('redis_free_persistence_limitation=DOCUMENTED');

  const patterns = residualScanPatterns();
  if (!patterns.every((p) => p.includes('*') || p.startsWith('dq:') || p.startsWith('auth:') || p.startsWith('online'))) {
    throw new Error('scan_pattern_unscoped');
  }
  if (patterns.some((p) => p === '*' || p === 'dq:*')) throw new Error('scan_too_broad');
  info(`scan_patterns=${patterns.length}`);

  assertReadonlyCommand('SCAN');
  let rejected = false;
  try { assertReadonlyCommand('DEL'); } catch { rejected = true; }
  if (!rejected) throw new Error('del_must_be_rejected');
  rejected = false;
  try { assertReadonlyCommand('FLUSHDB'); } catch { rejected = true; }
  if (!rejected) throw new Error('flush_must_be_rejected');
  info('readonly_command_gate=PASS');

  if (isResidualAuditAuthorized({})) throw new Error('auth_default_must_be_off');
  if (!isResidualAuditAuthorized({ DRINKQUEST_IT_RESIDUAL_AUDIT_AUTHORIZED: '1' })) {
    throw new Error('auth_explicit_must_pass');
  }
  info('residual_auth_gate=PASS');

  const proc = buildPrivateExecutionProcedure();
  if (proc.where.indexOf('IT-01') < 0) throw new Error('procedure_target');
  info('private_execution_prepared=PASS');

  info('OFFLINE_RESIDUAL_AUDIT=PASS');
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) (async () => {
  try {
    if (has('--offline')) {
      await runOffline();
      process.exit(0);
    }
    if (has('--prepare')) {
      console.log(JSON.stringify(buildPrivateExecutionProcedure(), null, 2));
      process.exit(0);
    }
    if (has('--live')) {
      await runLive(process.env);
      process.exit(0);
    }
    if (has('--print-plan')) {
      console.log(JSON.stringify(buildReadonlyScanPlan(), null, 2));
      process.exit(0);
    }
    fail('Use --offline | --print-plan | --prepare ( --live solo con autorización en Shell IT-01 )');
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
})();

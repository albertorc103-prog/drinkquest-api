#!/usr/bin/env node
/**
 * E.9.7.1 — Unwrap seguro de respuestas Render (espejo de helpers PowerShell StrictMode).
 * Offline: sin red, sin secretos.
 */
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Equivalente a: $obj.PSObject.Properties.Name -contains $name */
export function hasOwnProp(obj, name) {
  if (obj == null || typeof obj !== 'object') return false;
  return Object.prototype.hasOwnProperty.call(obj, name);
}

/**
 * Desenvuelve fila/objeto Render: { deploy: {...} } | deploy directo | { envVar } | etc.
 * @param {object} obj
 * @param {string} wrapperKey 'deploy' | 'envVar' | 'service'
 */
export function unwrapRenderEntity(obj, wrapperKey) {
  if (obj == null || typeof obj !== 'object') {
    throw new Error(`render_entity_null wrapper=${wrapperKey}`);
  }
  if (hasOwnProp(obj, wrapperKey) && obj[wrapperKey] != null && typeof obj[wrapperKey] === 'object') {
    return obj[wrapperKey];
  }
  return obj;
}

export function unwrapDeploy(obj) {
  return unwrapRenderEntity(obj, 'deploy');
}

export function unwrapEnvVar(obj) {
  return unwrapRenderEntity(obj, 'envVar');
}

/** Lectura opcional StrictMode-safe. */
export function optionalProp(obj, name, fallback = undefined) {
  if (!hasOwnProp(obj, name)) return fallback;
  return obj[name];
}

export function requireDeployId(deploy) {
  const id = optionalProp(deploy, 'id', '');
  if (!id || String(id).trim() === '') {
    throw new Error('deploy_id_missing');
  }
  return String(id);
}

export function requireCommitId(deploy) {
  const commit = optionalProp(deploy, 'commit', null);
  if (!commit || typeof commit !== 'object') {
    throw new Error('deploy_commit_missing');
  }
  const id = optionalProp(commit, 'id', '');
  if (!id || String(id).trim() === '') {
    throw new Error('deploy_commit_id_missing');
  }
  return String(id);
}

/**
 * Decide acción de resume para IT-01 a partir de deploys recientes.
 * @returns {{ action: 'verify_live'|'wait'|'request_one'|'blocked_ambiguous', deployId?: string, detail: string }}
 */
export function planIt01Resume(deploys, authorizedSha) {
  const rows = Array.isArray(deploys) ? deploys.map((r) => unwrapDeploy(r)) : [];
  const inFlight = new Set([
    'created',
    'build_in_progress',
    'update_in_progress',
    'pre_deploy_in_progress',
  ]);
  const failed = new Set([
    'build_failed',
    'update_failed',
    'canceled',
    'deactivated',
    'pre_deploy_failed',
  ]);

  let liveMatch = null;
  let inProgressMatch = null;
  let unknownOutcome = false;

  for (const d of rows) {
    const status = String(optionalProp(d, 'status', '') || '');
    let commitId = '';
    try {
      commitId = requireCommitId(d);
    } catch {
      continue;
    }
    if (commitId !== authorizedSha) continue;
    if (status === 'live') {
      liveMatch = d;
      break;
    }
    if (inFlight.has(status)) {
      inProgressMatch = d;
      break;
    }
    // Respuesta incompleta / status vacío tras POST aceptado → no re-solicitar
    if (!status) {
      unknownOutcome = true;
    }
  }

  if (liveMatch) {
    return {
      action: 'verify_live',
      deployId: requireDeployId(liveMatch),
      detail: 'authorized_sha_already_live',
    };
  }
  if (inProgressMatch) {
    return {
      action: 'wait',
      deployId: requireDeployId(inProgressMatch),
      detail: `in_progress status=${optionalProp(inProgressMatch, 'status')}`,
    };
  }
  if (unknownOutcome) {
    return {
      action: 'blocked_ambiguous',
      detail: 'deploy_outcome_unknown_do_not_auto_retry',
    };
  }
  return {
    action: 'request_one',
    detail: 'no_valid_pending_or_live_authorized_deploy',
  };
}

/**
 * IT-02: ¿necesita deploy_only para adoptar env?
 * Si ya hay live del SHA y un deploy reciente (≤ maxAgeMs) en live → skip.
 */
export function planIt02EnvAdoption(deploys, authorizedSha, nowMs = Date.now(), maxAgeMs = 12 * 3600 * 1000) {
  const rows = Array.isArray(deploys) ? deploys.map((r) => unwrapDeploy(r)) : [];
  let liveOk = false;
  let recentLiveSameSha = false;
  const inFlight = new Set([
    'created',
    'build_in_progress',
    'update_in_progress',
    'pre_deploy_in_progress',
  ]);

  for (const d of rows) {
    let commitId = '';
    try {
      commitId = requireCommitId(d);
    } catch {
      continue;
    }
    if (commitId !== authorizedSha) continue;
    const status = String(optionalProp(d, 'status', '') || '');
    if (status === 'live') {
      liveOk = true;
      const finished =
        optionalProp(d, 'finishedAt', null) ||
        optionalProp(d, 'updatedAt', null) ||
        optionalProp(d, 'createdAt', null);
      if (finished) {
        const t = Date.parse(String(finished));
        if (!Number.isNaN(t) && nowMs - t <= maxAgeMs) {
          recentLiveSameSha = true;
        }
      }
    }
    if (inFlight.has(status)) {
      return {
        action: 'wait',
        deployId: requireDeployId(d),
        detail: 'it02_deploy_in_progress',
      };
    }
  }

  if (!liveOk) {
    return { action: 'blocked', detail: 'it02_live_sha_mismatch_or_missing' };
  }
  if (recentLiveSameSha) {
    return { action: 'skip_verify', detail: 'recent_live_same_sha_assume_env_adopted' };
  }
  return { action: 'deploy_only', detail: 'no_recent_live_redeploy_for_env_adoption' };
}

function info(msg) {
  console.log(`[e9.7.1-render-response] ${msg}`);
}

function main() {
  let failed = 0;
  const ok = (label, cond) => {
    if (cond) info(`OK ${label}`);
    else {
      failed += 1;
      console.error(`FAIL ${label}`);
    }
  };

  // --- unwrap: encapsulado ---
  const wrapped = {
    deploy: { id: 'dep-1', status: 'created', commit: { id: 'a'.repeat(40) } },
  };
  const u1 = unwrapDeploy(wrapped);
  ok('unwrap_wrapped_id', u1.id === 'dep-1');

  // --- unwrap: directo ---
  const direct = { id: 'dep-2', status: 'live', commit: { id: 'b'.repeat(40) } };
  const u2 = unwrapDeploy(direct);
  ok('unwrap_direct_id', u2.id === 'dep-2');

  // --- incompleto: sin id ---
  let missingId = false;
  try {
    requireDeployId(unwrapDeploy({ status: 'created', commit: { id: 'c'.repeat(40) } }));
  } catch (e) {
    missingId = e.message === 'deploy_id_missing';
  }
  ok('incomplete_missing_id', missingId);

  // --- propiedad ausente: no confundir con encapsulado vacío ---
  const noDeployProp = { id: 'dep-3', status: 'live', commit: { id: 'd'.repeat(40) } };
  ok('hasOwn_deploy_false', hasOwnProp(noDeployProp, 'deploy') === false);
  ok('unwrap_absent_wrapper_returns_self', unwrapDeploy(noDeployProp).id === 'dep-3');

  // --- encapsulado con deploy: null ---
  const nullWrap = { deploy: null, id: 'dep-fallback' };
  // hasOwn true but null → unwrap returns self (null check)
  const uNull = unwrapDeploy(nullWrap);
  ok('null_wrapper_falls_back_to_self', uNull.id === 'dep-fallback' || !hasOwnProp(uNull, 'id'));

  // Actually our unwrap: if deploy is null, condition `obj[wrapperKey] != null` fails, returns obj
  ok('null_deploy_wrapper_returns_outer', unwrapDeploy({ deploy: null, id: 'outer' }).id === 'outer');

  // --- envVar encapsulado / directo ---
  ok('env_wrapped', unwrapEnvVar({ envVar: { key: 'A', value: '1' } }).key === 'A');
  ok('env_direct', unwrapEnvVar({ key: 'B', value: '2' }).key === 'B');

  // --- optionalProp ---
  ok('optional_missing', optionalProp({ a: 1 }, 'deploy') === undefined);
  ok('optional_present', optionalProp({ deploy: { x: 1 } }, 'deploy').x === 1);

  const sha = 'e294a4d6d3d36ea701177827579c6195ca43e3fa';
  const sha2 = '5fd345f7a9ca824104ff528b72a5535d0086dea9';

  // resume: already live
  const pLive = planIt01Resume(
    [{ deploy: { id: 'd1', status: 'live', commit: { id: sha } } }],
    sha,
  );
  ok('plan_verify_live', pLive.action === 'verify_live' && pLive.deployId === 'd1');

  // resume: in progress
  const pWait = planIt01Resume(
    [{ id: 'd2', status: 'build_in_progress', commit: { id: sha } }],
    sha,
  );
  ok('plan_wait', pWait.action === 'wait' && pWait.deployId === 'd2');

  // resume: request one
  const pReq = planIt01Resume(
    [{ id: 'd3', status: 'live', commit: { id: 'f'.repeat(40) } }],
    sha,
  );
  ok('plan_request_one', pReq.action === 'request_one');

  // resume: ambiguous empty status same sha → blocked
  const pBlock = planIt01Resume([{ id: 'd4', status: '', commit: { id: sha } }], sha);
  ok('plan_blocked_ambiguous', pBlock.action === 'blocked_ambiguous');

  // it02: recent live → skip
  const now = Date.parse('2026-12-16T21:00:00.000Z');
  const pSkip = planIt02EnvAdoption(
    [
      {
        id: 'x1',
        status: 'live',
        commit: { id: sha2 },
        finishedAt: '2026-12-16T20:00:00.000Z',
      },
    ],
    sha2,
    now,
  );
  ok('it02_skip_recent', pSkip.action === 'skip_verify');

  // it02: old live → deploy_only
  const pDo = planIt02EnvAdoption(
    [
      {
        id: 'x2',
        status: 'live',
        commit: { id: sha2 },
        finishedAt: '2026-12-01T00:00:00.000Z',
      },
    ],
    sha2,
    now,
  );
  ok('it02_deploy_only_stale', pDo.action === 'deploy_only');

  // StrictMode-safe pattern must appear in grouped-deploy.ps1
  const ps1 = fs.readFileSync(path.join(__dirname, 'fase6-3-7e9-7-grouped-deploy.ps1'), 'utf8');
  ok('ps1_has_test_has_prop', ps1.includes('function Test-HasProp'));
  ok('ps1_has_unwrap_deploy', ps1.includes('function Get-RenderDeploy'));
  ok('ps1_no_bare_created_deploy', !ps1.includes('if ($created1.deploy)'));
  ok('ps1_no_bare_created2_deploy', !ps1.includes('if ($created2.deploy)'));
  ok('ps1_has_resume', ps1.includes('-Resume') || ps1.includes('$Resume'));
  ok('ps1_no_auto_retry_ambiguous', ps1.includes('blocked_ambiguous') || ps1.includes('DEPLOY_OUTCOME_UNKNOWN'));
  ok('ps1_keeps_strictmode', /Set-StrictMode\s+-Version\s+Latest/.test(ps1));

  const autom = fs.readFileSync(path.join(__dirname, 'fase6-3-7e9-stripe-automate.ps1'), 'utf8');
  ok('automate_deploy_resume', autom.includes("Mode -eq 'deploy-resume'"));

  const acta = path.join(__dirname, '..', 'docs', 'FASE6_3_7E9_7_1_DEPLOY_RESPONSE_RECOVERY.md');
  ok('acta_exists', fs.existsSync(acta));

  if (failed) {
    console.error(`[e9.7.1-render-response] FAIL count=${failed}`);
    process.exit(1);
  }
  info('OFFLINE_E9_7_1_RENDER_RESPONSE=PASS');
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  try {
    main();
  } catch (err) {
    console.error(`[e9.7.1-render-response] FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

#!/usr/bin/env node
/**
 * E.9.16 / E.9.16.1 — Orquestador comercial por bloques.
 * offline por defecto. execute exige autorización y no se usa en esta fase.
 * --resume distingue evidencia offline_simulated de live_commercial.
 * sync-smoke permanece independiente.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { E916_PLANS, E916_STATES } from './fase6-3-7e9-16-policy.mjs';
import {
  buildOfflineSnapshot,
  evaluateEntitlementsSnapshot,
  liveExecutionRequirements,
  postRenderRecoveryProcedure,
} from './fase6-3-7e9-16-probe.mjs';
import { assertNoOtpBypass, resolveOtpMailboxConfig } from './fase6-3-7e9-16-otp.mjs';
import { resolveCommercialAuthReadiness, E916_TRIAL_ADMIN_CASES } from './fase6-3-7e9-16-auth.mjs';
import { assertCleanupAuthorized, assertExactRunId, reconcileRunRo } from './fase6-3-7e9-16-cleanup.mjs';
import { reviewBarDeletionSafety } from './fase6-3-7e9-16-deletion-review.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

export const E916_EVIDENCE_KIND = Object.freeze({
  OFFLINE: 'offline_simulated',
  LIVE: 'live_commercial',
});

export const E916_BLOCKS = Object.freeze([
  'preflight-ro',
  'otp-readiness',
  'auth-readiness',
  'fixtures-readiness',
  'entitlements-explorer',
  'entitlements-intermediate',
  'entitlements-legend',
  'commercial-scenarios',
  'visibility',
  'trial-eligibility-admin',
  'bar-deletion-safety',
  'bar-deletion-stripe-linked',
  'cleanup-reconcile-ro',
]);

export function runsRoot(base = ROOT) {
  return path.join(base, 'backups', 'fase6-3-7e9-16-runs');
}

export function newRunId() {
  return `e916${Date.now().toString(36)}`;
}

function statePath(runId, root) {
  return path.join(root, runId, 'state.json');
}

function evidencePath(root, runId, caseId) {
  return path.join(root, runId, 'evidence', `${caseId}.json`);
}

function stableSortValue(value) {
  if (Array.isArray(value)) return value.map(stableSortValue);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) out[key] = stableSortValue(value[key]);
    }
    return out;
  }
  return value;
}

export function canonicalizeLiveBinding(binding) {
  return stableSortValue({
    runId: String(binding?.runId || '').trim(),
    deployedSha: String(binding?.deployedSha || '').trim().toLowerCase(),
    environment: String(binding?.environment || '').trim(),
    baseUrl: binding?.baseUrl ? String(binding.baseUrl).trim().replace(/\/$/, '') : null,
    stripeAccountId: String(binding?.stripeAccountId || '').trim(),
    fixtures: binding?.fixtures ?? null,
  });
}

export function computeBindingDigest(binding) {
  const canonical = JSON.stringify(canonicalizeLiveBinding(binding));
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function hasUsableFixtures(fixtures, runId) {
  if (!fixtures || typeof fixtures !== 'object') {
    return { ok: false, reason: 'FIXTURES_MISSING' };
  }
  const entries = Array.isArray(fixtures) ? fixtures : Object.values(fixtures);
  if (entries.length === 0) {
    return { ok: false, reason: 'FIXTURES_MISSING' };
  }
  for (const item of entries) {
    if (item && typeof item === 'object' && item.runId !== undefined) {
      if (String(item.runId).trim() !== String(runId).trim()) {
        return { ok: false, reason: 'FIXTURE_RUN_ID_MISMATCH' };
      }
    }
  }
  return { ok: true };
}

export function validateLiveEvidenceBinding(binding) {
  if (!binding || typeof binding !== 'object') {
    return { ok: false, status: 'BLOCKED', reason: 'LIVE_EVIDENCE_BINDING_MISSING', missing: ['binding'] };
  }
  const missing = [];
  let exactRunId = null;
  try {
    exactRunId = assertExactRunId(binding.runId);
  } catch {
    missing.push('runId');
  }
  const deployedSha = String(binding.deployedSha || '').trim();
  if (!/^[0-9a-f]{40}$/i.test(deployedSha)) missing.push('deployedSha');
  const environment = String(binding.environment || '').trim();
  if (!environment) missing.push('environment');
  const stripeAccountId = String(binding.stripeAccountId || '').trim();
  if (!/^acct_[A-Za-z0-9]+$/.test(stripeAccountId)) missing.push('stripeAccountId');

  const fixtureCheck = hasUsableFixtures(binding.fixtures, exactRunId || binding.runId || '');
  if (!fixtureCheck.ok) {
    if (fixtureCheck.reason === 'FIXTURE_RUN_ID_MISMATCH') {
      return {
        ok: false,
        status: 'BLOCKED',
        reason: 'FIXTURE_RUN_ID_MISMATCH',
        missing: ['fixtures.runId'],
      };
    }
    missing.push('fixtures');
  }

  if (missing.length > 0) {
    return {
      ok: false,
      status: 'BLOCKED',
      reason: missing.length === 1 && missing[0] === 'fixtures'
        ? 'FIXTURES_MISSING'
        : 'LIVE_EVIDENCE_BINDING_INCOMPLETE',
      missing,
    };
  }
  const normalized = canonicalizeLiveBinding(binding);
  return {
    ok: true,
    status: 'READY',
    binding: normalized,
    digest: computeBindingDigest(normalized),
  };
}

export function resolveLiveFixturesReadiness(runId, env = process.env) {
  const rawJson = String(env.DRINKQUEST_IT_E9_FIXTURES_JSON || '').trim();
  const filePath = String(env.DRINKQUEST_IT_E9_FIXTURES_FILE || '').trim();
  if (!rawJson && !filePath) {
    return { ready: false, status: 'BLOCKED', reason: 'FIXTURES_MISSING', fixtures: null };
  }
  try {
    const content = rawJson || fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(content);
    const check = hasUsableFixtures(parsed, runId);
    if (!check.ok) {
      return { ready: false, status: 'BLOCKED', reason: check.reason, fixtures: null };
    }
    return { ready: true, status: 'READY', fixtures: parsed };
  } catch {
    return { ready: false, status: 'BLOCKED', reason: 'FIXTURES_INVALID_JSON', fixtures: null };
  }
}

export function resolveLiveEvidenceBindingFromEnv(runId, env = process.env) {
  const fixtureRes = resolveLiveFixturesReadiness(runId, env);
  const candidate = {
    runId,
    deployedSha: env.DRINKQUEST_IT_E9_DEPLOYED_SHA,
    environment: env.DRINKQUEST_IT_E9_ENV,
    baseUrl: env.DRINKQUEST_IT_E9_BASE_URL || null,
    stripeAccountId: env.DRINKQUEST_IT_E9_STRIPE_ACCOUNT_ID,
    fixtures: fixtureRes.ready ? fixtureRes.fixtures : null,
  };
  const verdict = validateLiveEvidenceBinding(candidate);
  if (!verdict.ok) {
    return {
      ready: false,
      status: 'BLOCKED',
      reason: verdict.reason,
      missing: verdict.missing,
    };
  }
  return {
    ready: true,
    status: 'READY',
    binding: verdict.binding,
    digest: verdict.digest,
  };
}

export function loadState(runId, root) {
  const file = statePath(runId, root);
  if (!fs.existsSync(file)) {
    return { runId, executionMode: null, evidenceKind: null, binding: null, cases: {}, updatedAt: null };
  }
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (raw.runId !== runId) throw new Error('state_run_id_mismatch');
  return raw;
}

export function saveState(state, root) {
  const dir = path.join(root, state.runId);
  fs.mkdirSync(dir, { recursive: true });
  state.updatedAt = new Date().toISOString();
  fs.writeFileSync(statePath(state.runId, root), JSON.stringify(state, null, 2));
}

function writeEvidence(root, runId, caseId, payload) {
  const dir = path.join(root, runId, 'evidence');
  fs.mkdirSync(dir, { recursive: true });
  const file = evidencePath(root, runId, caseId);
  fs.writeFileSync(file, JSON.stringify(payload, null, 2));
  return file;
}

function readEvidenceSafe(root, runId, caseId) {
  const file = evidencePath(root, runId, caseId);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function logLine(line) {
  process.stdout.write(`${line}\n`);
}

/**
 * Decide si --resume puede omitir un caso ya aprobado.
 * Regla fail-closed:
 * - Nunca omite casos BLOCKED, FAIL ni READY_FOR_AUTHORIZED_EXECUTION.
 * - En modo live, nunca reutiliza evidencia offline_simulated ni evidencia sin evidenceKind.
 * - En modo live, exige coincidencia exacta de SHA desplegado, entorno, cuenta Stripe, runId y fixtures
 *   tanto en state.json como en evidence/<caseId>.json.
 */
export function canSkipCaseOnResume({
  state,
  root,
  caseId,
  targetMode,
  liveBinding = null,
} = {}) {
  const entry = state?.cases?.[caseId];
  if (!entry) return { skip: false, reason: 'CASE_NOT_RECORDED' };
  if (entry.status !== 'PASS') return { skip: false, reason: `CASE_NOT_PASS_${entry.status}` };

  const diskEvidence = readEvidenceSafe(root, state.runId, caseId);
  if (!diskEvidence || diskEvidence.status !== 'PASS') {
    return { skip: false, reason: 'EVIDENCE_FILE_MISSING_OR_NOT_PASS' };
  }

  if (targetMode === 'offline') {
    if (
      entry.evidenceKind !== E916_EVIDENCE_KIND.OFFLINE ||
      diskEvidence.evidenceKind !== E916_EVIDENCE_KIND.OFFLINE
    ) {
      return { skip: false, reason: 'EVIDENCE_KIND_MISMATCH_FOR_OFFLINE' };
    }
    return { skip: true, reason: 'OFFLINE_PASS_REUSED' };
  }

  if (targetMode === 'live') {
    if (
      entry.evidenceKind !== E916_EVIDENCE_KIND.LIVE ||
      diskEvidence.evidenceKind !== E916_EVIDENCE_KIND.LIVE
    ) {
      return { skip: false, reason: 'OFFLINE_EVIDENCE_NOT_REUSABLE_IN_LIVE' };
    }
    const expectedCheck = validateLiveEvidenceBinding(liveBinding);
    if (!expectedCheck.ok) {
      return { skip: false, reason: expectedCheck.reason };
    }
    const diskBindingCheck = validateLiveEvidenceBinding(diskEvidence.binding);
    if (!diskBindingCheck.ok) {
      return { skip: false, reason: 'STORED_LIVE_BINDING_INVALID' };
    }
    if (
      entry.bindingDigest !== expectedCheck.digest ||
      diskBindingCheck.digest !== expectedCheck.digest
    ) {
      return { skip: false, reason: 'LIVE_EVIDENCE_BINDING_MISMATCH' };
    }
    return { skip: true, reason: 'LIVE_COMMERCIAL_PASS_VERIFIED' };
  }

  return { skip: false, reason: 'UNKNOWN_TARGET_MODE' };
}

function recordCase(state, root, caseId, result, evidenceKind = E916_EVIDENCE_KIND.OFFLINE) {
  const stamped = {
    caseId,
    evidenceKind,
    ...result,
  };
  state.cases[caseId] = {
    status: stamped.status,
    evidenceKind,
    reason: stamped.reason || null,
    bindingDigest: stamped.bindingDigest || null,
    at: new Date().toISOString(),
  };
  const evidence = writeEvidence(root, state.runId, caseId, stamped);
  saveState(state, root);
  logLine(`CASE ${caseId} ${stamped.status}${stamped.reason ? ` ${stamped.reason}` : ''}`);
  return evidence;
}

/**
 * Registra evidencia de un caso live vinculada a SHA desplegado, entorno, cuenta Stripe, runId y fixtures.
 * Si falta vínculo o fixtures, jamás registra PASS: degrada fail-closed a BLOCKED.
 */
export function recordLiveCase(state, root, caseId, result, liveBinding) {
  const bindingCheck = validateLiveEvidenceBinding(liveBinding);
  if (!bindingCheck.ok) {
    const blockedResult = {
      ...result,
      status: result?.status === 'FAIL' ? 'FAIL' : 'BLOCKED',
      reason:
        result?.status === 'FAIL'
          ? result.reason
          : [result?.reason, bindingCheck.reason].filter(Boolean).join('|') || bindingCheck.reason,
      binding: null,
      bindingDigest: null,
      missingBindingFields: bindingCheck.missing,
    };
    return recordCase(state, root, caseId, blockedResult, E916_EVIDENCE_KIND.LIVE);
  }
  state.executionMode = 'live';
  state.evidenceKind = E916_EVIDENCE_KIND.LIVE;
  state.binding = bindingCheck.binding;
  return recordCase(
    state,
    root,
    caseId,
    {
      ...result,
      binding: bindingCheck.binding,
      bindingDigest: bindingCheck.digest,
    },
    E916_EVIDENCE_KIND.LIVE,
  );
}

export function assertExecuteAuthorized(env = process.env) {
  if (String(env.DRINKQUEST_IT_E9_16_EXECUTE || '').trim() !== '1') {
    return { ok: false, status: 'BLOCKED', reason: 'EXECUTE_NOT_AUTHORIZED' };
  }
  return { ok: true };
}

export function assertSyncSmokeIndependent(orchestratorSource) {
  const importLines = String(orchestratorSource || '')
    .split(/\r?\n/)
    .filter((line) => line.startsWith('import '));
  const hits = importLines.filter(
    (line) =>
      line.includes('fase6-3-7e9-10-2-integral.mjs') ||
      line.includes('fase6-3-7e9-10-2-sync-predicates.mjs'),
  );
  return {
    ok: hits.length === 0 && orchestratorSource.includes('sync-smoke permanece independiente'),
    hits,
  };
}

function entitlementCases(plan) {
  return E916_STATES.map((state) => ({
    id: `entitlements-${plan.toLowerCase()}-${state.toLowerCase()}`,
    plan,
    state,
  }));
}

export async function runOfflineOrchestrator({
  runId = newRunId(),
  root = runsRoot(),
  resume = false,
  env = process.env,
} = {}) {
  const exact = assertExactRunId(runId);
  fs.mkdirSync(path.join(root, exact), { recursive: true });
  const state = resume
    ? loadState(exact, root)
    : {
        runId: exact,
        executionMode: 'offline',
        evidenceKind: E916_EVIDENCE_KIND.OFFLINE,
        binding: null,
        cases: {},
      };
  if (state.executionMode === 'live') {
    throw new Error('cannot_resume_live_run_in_offline_mode');
  }
  state.executionMode = 'offline';
  state.evidenceKind = E916_EVIDENCE_KIND.OFFLINE;

  logLine(`E9_16_RUN_ID=${exact}`);
  logLine(`mode=offline evidenceKind=${E916_EVIDENCE_KIND.OFFLINE}`);
  logLine('sync-smoke permanece independiente: tools/fase6-3-7e9-10-2-integral.mjs execute-sync-smoke');

  const approved = (caseId) =>
    resume &&
    canSkipCaseOnResume({
      state,
      root,
      caseId,
      targetMode: 'offline',
    }).skip;

  if (!approved('preflight-ro')) {
    recordCase(state, root, 'preflight-ro', {
      status: 'PASS',
      reason: 'offline_no_external_writes',
      http200IsNotProof: true,
    });
  } else {
    logLine('CASE preflight-ro SKIP_APPROVED');
  }

  if (!approved('otp-readiness')) {
    const otp = resolveOtpMailboxConfig(env);
    recordCase(state, root, 'otp-readiness', {
      status: otp.ready ? 'PASS' : 'BLOCKED',
      reason: otp.reason || 'mailbox_configured',
    });
  } else logLine('CASE otp-readiness SKIP_APPROVED');

  if (!approved('auth-readiness')) {
    const auth = resolveCommercialAuthReadiness(env);
    recordCase(state, root, 'auth-readiness', {
      status: auth.ready ? 'PASS' : 'BLOCKED',
      reason: auth.reason || 'credentials_present',
      missing: auth.missing,
    });
  } else logLine('CASE auth-readiness SKIP_APPROVED');

  if (!approved('fixtures-readiness')) {
    const fixtures = resolveLiveFixturesReadiness(exact, env);
    recordCase(state, root, 'fixtures-readiness', {
      status: fixtures.ready ? 'PASS' : 'BLOCKED',
      reason: fixtures.reason || 'fixtures_present',
    });
  } else logLine('CASE fixtures-readiness SKIP_APPROVED');

  for (const plan of E916_PLANS) {
    for (const item of entitlementCases(plan)) {
      if (approved(item.id)) {
        logLine(`CASE ${item.id} SKIP_APPROVED`);
        continue;
      }
      const snapshot = buildOfflineSnapshot({ plan: item.plan, state: item.state });
      const verdict = evaluateEntitlementsSnapshot(snapshot);
      recordCase(state, root, item.id, {
        status: verdict.ok ? 'PASS' : 'FAIL',
        reason: verdict.failures.join('|') || 'policy_match',
        plan: item.plan,
        state: item.state,
      });
    }
  }

  for (const scenario of E916_STATES) {
    const caseId = `scenario-${scenario.toLowerCase()}`;
    if (approved(caseId)) {
      logLine(`CASE ${caseId} SKIP_APPROVED`);
      continue;
    }
    const verdicts = E916_PLANS.map((plan) =>
      evaluateEntitlementsSnapshot(buildOfflineSnapshot({ plan, state: scenario })),
    );
    const ok = verdicts.every((v) => v.ok);
    recordCase(state, root, caseId, {
      status: ok ? 'PASS' : 'FAIL',
      reason: ok ? 'three_plans_match_policy' : verdicts.flatMap((v) => v.failures).join('|'),
    });
  }

  if (!approved('visibility-matrix')) {
    recordCase(state, root, 'visibility-matrix', {
      status: 'PASS',
      reason: 'offline_visibility_evaluated_inside_entitlement_cases',
    });
  } else logLine('CASE visibility-matrix SKIP_APPROVED');

  for (const adminCase of E916_TRIAL_ADMIN_CASES) {
    if (approved(adminCase.id)) {
      logLine(`CASE ${adminCase.id} SKIP_APPROVED`);
      continue;
    }
    const auth = resolveCommercialAuthReadiness(env);
    const otp = resolveOtpMailboxConfig(env);
    const fixtures = resolveLiveFixturesReadiness(exact, env);
    const blocked = !auth.ready || !otp.ready || !fixtures.ready;
    recordCase(state, root, adminCase.id, {
      status: blocked ? 'BLOCKED' : 'READY_FOR_AUTHORIZED_EXECUTION',
      reason: blocked
        ? [auth.reason, otp.reason, fixtures.reason].filter(Boolean).join('|')
        : 'credentials_mailbox_and_fixtures_present_but_live_execute_not_run',
      endpoint: `${adminCase.method} ${adminCase.path}`,
    });
  }

  if (!approved('bar-deletion-safety')) {
    const review = reviewBarDeletionSafety(ROOT);
    recordCase(state, root, 'bar-deletion-safety', {
      status: review.ok ? 'PASS' : 'FAIL',
      reason: review.ok ? 'invariants_present' : 'invariant_missing',
      checks: review.checks,
      residualRisks: review.residualRisks,
    });
  } else logLine('CASE bar-deletion-safety SKIP_APPROVED');

  if (!approved('bar-deletion-stripe-linked')) {
    const review = reviewBarDeletionSafety(ROOT);
    const otpHits = assertNoOtpBypass(
      fs.readFileSync(path.join(__dirname, 'fase6-3-7e9-16-orchestrator.mjs'), 'utf8') +
        fs.readFileSync(path.join(__dirname, 'fase6-3-7e9-16-auth.mjs'), 'utf8') +
        fs.readFileSync(path.join(__dirname, 'fase6-3-7e9-16-probe.mjs'), 'utf8'),
    );
    recordCase(state, root, 'bar-deletion-stripe-linked', {
      status: review.ok && otpHits.length === 0 ? 'PASS' : 'FAIL',
      reason: 'offline_review_only_no_live_delete',
      liveDelete: 'NOT_EXECUTED',
      hardDeleteOverride: 'FORBIDDEN',
      checks: review.checks,
      residualRisks: review.residualRisks,
    });
  } else logLine('CASE bar-deletion-stripe-linked SKIP_APPROVED');

  if (!approved('cleanup-reconcile-ro')) {
    const cleanupGate = assertCleanupAuthorized(env);
    const reconcile = reconcileRunRo({
      runId: exact,
      manifestResources: [],
      observedResources: [],
    });
    recordCase(state, root, 'cleanup-reconcile-ro', {
      status: reconcile.clean ? 'PASS' : 'FAIL',
      reason: cleanupGate.ok ? 'reconcile_clean' : cleanupGate.reason,
      reconcile,
      destructiveCleanup: 'NOT_EXECUTED',
    });
  } else logLine('CASE cleanup-reconcile-ro SKIP_APPROVED');

  const summary = summarize(state);
  fs.writeFileSync(path.join(root, exact, 'summary.json'), JSON.stringify(summary, null, 2));
  logLine(
    `SUMMARY pass=${summary.pass} offlineSimulatedPass=${summary.offlineSimulatedPass} commercialApproved=${summary.commercialApproved} fail=${summary.fail} blocked=${summary.blocked} ready=${summary.ready}`,
  );
  return summary;
}

export function summarize(state) {
  const entries = Object.entries(state.cases || {});
  const values = entries.map(([, value]) => value);
  const offlineSimulatedPass = values.filter(
    (c) => c.status === 'PASS' && c.evidenceKind === E916_EVIDENCE_KIND.OFFLINE,
  ).length;
  const liveCommercialPass = values.filter(
    (c) => c.status === 'PASS' && c.evidenceKind === E916_EVIDENCE_KIND.LIVE,
  ).length;
  const blockedCases = entries
    .filter(([, c]) => c.status === 'BLOCKED')
    .map(([id, c]) => ({ id, reason: c.reason || null }));

  return {
    runId: state.runId,
    executionMode: state.executionMode || null,
    evidenceKind: state.evidenceKind || null,
    binding: state.binding || null,
    pass: values.filter((c) => c.status === 'PASS').length,
    offlineSimulatedPass,
    liveCommercialPass,
    commercialApproved: liveCommercialPass,
    fail: values.filter((c) => c.status === 'FAIL').length,
    blocked: blockedCases.length,
    blockedCases,
    ready: values.filter((c) => c.status === 'READY_FOR_AUTHORIZED_EXECUTION').length,
    cases: state.cases,
  };
}

async function main(argv = process.argv.slice(2)) {
  const mode = argv[0] || 'offline';
  const resume = argv.includes('--resume');
  const runArg = argv.find((a) => a.startsWith('--run-id='));
  const runId = runArg ? runArg.slice('--run-id='.length) : newRunId();

  if (mode === 'plan') {
    logLine('mode=plan');
    logLine('sync-smoke permanece independiente: tools/fase6-3-7e9-10-2-integral.mjs execute-sync-smoke');
    for (const req of liveExecutionRequirements()) logLine(`REQUIRE ${req}`);
    for (const step of postRenderRecoveryProcedure()) logLine(`RESUME_STEP ${step}`);
    return;
  }

  if (mode === 'execute') {
    const gate = assertExecuteAuthorized(process.env);
    logLine(`execute_gate=${gate.ok ? 'AUTHORIZED' : gate.reason}`);
    if (!gate.ok) {
      process.exitCode = 2;
      return;
    }
    const binding = resolveLiveEvidenceBindingFromEnv(assertExactRunId(runId), process.env);
    if (!binding.ready) {
      logLine(`live_binding=${binding.status} reason=${binding.reason} missing=${(binding.missing || []).join(',')}`);
      process.exitCode = 2;
      return;
    }
    logLine('execute_refused_in_e9_16_preparation=no_external_writes');
    process.exitCode = 2;
    return;
  }

  if (mode !== 'offline') {
    logLine(`unknown_mode=${mode}`);
    process.exitCode = 2;
    return;
  }

  const summary = await runOfflineOrchestrator({ runId, resume });
  if (summary.fail > 0) process.exitCode = 1;
}

const entry = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : '';
if (import.meta.url === entry) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}

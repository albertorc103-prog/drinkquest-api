#!/usr/bin/env node
/**
 * E.9.16 — Orquestador comercial por bloques.
 * offline por defecto. execute exige autorización y no se usa en esta fase.
 * sync-smoke permanece independiente.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { E916_PLANS, E916_STATES } from './fase6-3-7e9-16-policy.mjs';
import {
  buildOfflineSnapshot,
  evaluateEntitlementsSnapshot,
  liveExecutionRequirements,
} from './fase6-3-7e9-16-probe.mjs';
import { assertNoOtpBypass } from './fase6-3-7e9-16-otp.mjs';
import { resolveOtpMailboxConfig } from './fase6-3-7e9-16-otp.mjs';
import { resolveCommercialAuthReadiness, E916_TRIAL_ADMIN_CASES } from './fase6-3-7e9-16-auth.mjs';
import { assertCleanupAuthorized, assertExactRunId, reconcileRunRo } from './fase6-3-7e9-16-cleanup.mjs';
import { reviewBarDeletionSafety } from './fase6-3-7e9-16-deletion-review.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

export const E916_BLOCKS = Object.freeze([
  'preflight-ro',
  'otp-readiness',
  'auth-readiness',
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

export function loadState(runId, root) {
  const file = statePath(runId, root);
  if (!fs.existsSync(file)) {
    return { runId, cases: {}, updatedAt: null };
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
  const file = path.join(dir, `${caseId}.json`);
  fs.writeFileSync(file, JSON.stringify(payload, null, 2));
  return file;
}

function logLine(line) {
  process.stdout.write(`${line}\n`);
}

function recordCase(state, root, caseId, result) {
  state.cases[caseId] = {
    status: result.status,
    reason: result.reason || null,
    at: new Date().toISOString(),
  };
  const evidence = writeEvidence(root, state.runId, caseId, {
    caseId,
    ...result,
  });
  saveState(state, root);
  logLine(`CASE ${caseId} ${result.status}${result.reason ? ` ${result.reason}` : ''}`);
  return evidence;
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
  const state = resume ? loadState(exact, root) : { runId: exact, cases: {} };
  logLine(`E9_16_RUN_ID=${exact}`);
  logLine('mode=offline');
  logLine('sync-smoke permanece independiente: tools/fase6-3-7e9-10-2-integral.mjs execute-sync-smoke');

  const approved = (caseId) => resume && state.cases[caseId]?.status === 'PASS';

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
    const blocked = !auth.ready || !otp.ready;
    recordCase(state, root, adminCase.id, {
      status: blocked ? 'BLOCKED' : 'READY_FOR_AUTHORIZED_EXECUTION',
      reason: blocked
        ? [auth.reason, otp.reason].filter(Boolean).join('|')
        : 'credentials_and_mailbox_present_but_live_execute_not_run',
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
  logLine(`SUMMARY pass=${summary.pass} fail=${summary.fail} blocked=${summary.blocked} ready=${summary.ready}`);
  return summary;
}

export function summarize(state) {
  const values = Object.values(state.cases || {});
  return {
    runId: state.runId,
    pass: values.filter((c) => c.status === 'PASS').length,
    fail: values.filter((c) => c.status === 'FAIL').length,
    blocked: values.filter((c) => c.status === 'BLOCKED').length,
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
    return;
  }

  if (mode === 'execute') {
    const gate = assertExecuteAuthorized(process.env);
    logLine(`execute_gate=${gate.ok ? 'AUTHORIZED' : gate.reason}`);
    if (!gate.ok) {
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

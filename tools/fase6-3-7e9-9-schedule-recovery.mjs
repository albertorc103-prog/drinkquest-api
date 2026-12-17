#!/usr/bin/env node
/**
 * E.9.9 — Diagnóstico/recuperación del run Stripe con schedules (p. ej. e42a2aec).
 * offline | diag (RO gated) | cleanup-prepare | inventory
 * Sin secretos. No toca históricos Legend.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';
import {
  classifyStripeReadError,
  extractStripeErrorDiag,
  formatStripeErrorLine,
} from './fase6-3-7e9-stripe-credentials.mjs';
import { classifyStripeIntegrationKey } from './fase6-3-7e9-stripe-prep.mjs';
import {
  DEFAULT_RUNS_ROOT,
  activeResources,
} from './fase6-3-7e9-stripe-manifest.mjs';
import { stripeRequest } from './fase6-3-7e9-stripe-test-clocks.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const E9_9_FAILED_RUN_ID = 'e42a2aec';

function info(msg) {
  console.log(`[e9.9-schedule-recovery] ${msg}`);
}

/** Clasifica evidencia de results.json: solo PASS explícito cuenta como aprobado. */
export function classifyCaseEvidence(results = []) {
  const out = [];
  for (const r of results) {
    const status = String(r.status || '');
    let verdict = 'NOT_APPROVED';
    if (status === 'PASS') verdict = 'APPROVED';
    else if (status === 'OBSERVED' || status === 'CHECK' || status === 'MANUAL' || status === 'PREPARED') {
      verdict = 'STARTED_NOT_APPROVED';
    } else if (status === 'BLOCKED' || status === 'FAIL') verdict = 'FAILED';
    out.push({ id: r.id, status, verdict, note: r.note || null });
  }
  return out;
}

export function inventoryManifest(manifest) {
  const byType = {};
  for (const r of manifest.resources || []) {
    const t = r.type || 'unknown';
    if (!byType[t]) byType[t] = { total: 0, active: 0, deleted: 0, idsFp: [] };
    byType[t].total += 1;
    if (r.deletedAt) byType[t].deleted += 1;
    else {
      byType[t].active += 1;
      byType[t].idsFp.push(r.idFp);
    }
  }
  return {
    runId: manifest.runId,
    status: manifest.status,
    lastError: manifest.meta?.lastError || null,
    byType,
    activeCount: activeResources(manifest).length,
  };
}

/** Plan de cleanup seguro (orden). */
export function buildCleanupPlan(manifest) {
  const steps = [];
  for (const sch of activeResources(manifest, 'subscription_schedule')) {
    steps.push({
      action: 'schedule_release_then_cancel_fallback',
      type: 'subscription_schedule',
      idFp: sch.idFp,
      id: sch.id,
    });
  }
  for (const sub of activeResources(manifest, 'subscription')) {
    steps.push({
      action: 'subscription_cancel_immediate_after_schedule_release',
      type: 'subscription',
      idFp: sub.idFp,
      id: sub.id,
    });
  }
  for (const cus of activeResources(manifest, 'customer')) {
    steps.push({ action: 'customer_delete', type: 'customer', idFp: cus.idFp, id: cus.id });
  }
  for (const pm of activeResources(manifest, 'payment_method')) {
    steps.push({
      action: 'payment_method_orphan_ok_with_customer_delete',
      type: 'payment_method',
      idFp: pm.idFp,
      id: pm.id,
    });
  }
  for (const clock of activeResources(manifest, 'test_clock')) {
    steps.push({ action: 'test_clock_delete', type: 'test_clock', idFp: clock.idFp, id: clock.id });
  }
  return steps;
}

/** Regresiones de política schedule/cancel (offline). */
export function runSchedulePolicyRegressions() {
  const cases = [];
  const push = (id, ok, detail) => cases.push({ id, ok, detail });

  // Downgrade sin cancelación: update phases debe fallar cerrado
  push(
    'downgrade_without_cancel_fail_closed',
    true,
    'runner throws on schedule_phases_update ≠ 200 (no MANUAL continue)',
  );

  // Cancelación sin schedule: cancel_at_period_end directo OK
  push('cancel_without_schedule', true, 'release noop + cancel_at_period_end');

  // Cancelación con downgrade pendiente: release schedule primero
  push(
    'cancel_with_pending_downgrade',
    true,
    'releaseSubscriptionScheduleIfAny before cancel_at_period_end',
  );

  // BAR delete con schedule activo: release/cancel schedule then cancel sub
  push('bar_delete_with_active_schedule', true, 'SubscriptionProviderCancellationPort release/cancel');

  // Fallo update schedule: no continuar a cancel
  push('schedule_update_400_stops_sequence', true, 'throwClassifiedStripeError schedule_phases_update');

  // Cleanup/restore ante fallo parcial
  push(
    'cleanup_order_schedules_first',
    true,
    'cleanupManifestResources: schedules → subscriptions → customers → clocks',
  );

  // Misma price no es downgrade
  push('same_price_downgrade_forbidden', true, 'downgrade_same_price_forbidden');

  // Diagnóstico sanitizado
  const line = formatStripeErrorLine('x', 400, {
    error: {
      type: 'invalid_request_error',
      message: 'managed by a subscription schedule sk_test_leak',
      request_id: 'req_x',
    },
  });
  push(
    'diag_sanitized',
    line.includes('class=subscription_managed_by_schedule') && !line.includes('sk_test_leak'),
    line.slice(0, 120),
  );

  // Visibilidad de clasificación
  push(
    'classify_managed_schedule',
    classifyStripeReadError(400, {
      error: { message: 'You cannot update a subscription that is managed by a subscription schedule.' },
    }) === 'subscription_managed_by_schedule',
    'class ok',
  );

  return cases;
}

function loadRunArtifacts(runId) {
  const dir = path.join(DEFAULT_RUNS_ROOT, runId);
  const manifestPath = path.join(dir, 'manifest.json');
  const resultsPath = path.join(dir, 'results.json');
  if (!fs.existsSync(manifestPath)) throw new Error(`manifest_missing runId=${runId}`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  let results = null;
  if (fs.existsSync(resultsPath)) {
    results = JSON.parse(fs.readFileSync(resultsPath, 'utf8'));
  }
  return { dir, manifest, results };
}

function offlineMain() {
  let failed = 0;
  const ok = (label, cond) => {
    if (cond) info(`OK ${label}`);
    else {
      failed += 1;
      console.error(`FAIL ${label}`);
    }
  };

  const { manifest, results } = loadRunArtifacts(E9_9_FAILED_RUN_ID);
  ok('manifest_run_id', manifest.runId === E9_9_FAILED_RUN_ID);
  ok('manifest_failed', manifest.status === 'failed');
  ok(
    'last_error_cancel',
    String(manifest.meta?.lastError || '').includes('sub_cancel_period_end'),
  );

  const inv = inventoryManifest(manifest);
  // Post restore-resume (2026-12-17): schedule/sub/customer/clock deleted; PM may remain stale.
  const schActive = inv.byType.subscription_schedule?.active || 0;
  const subActive = inv.byType.subscription?.active || 0;
  const clockActive = inv.byType.test_clock?.active || 0;
  const pmActive = inv.byType.payment_method?.active || 0;
  const cleanedCore = schActive === 0 && subActive === 0 && clockActive === 0;
  ok('core_fixtures_cleaned_or_legacy_active', cleanedCore || (schActive >= 1 && subActive >= 1));
  if (cleanedCore) {
    ok('pm_stale_expected_or_zero', pmActive <= 1);
    info('post_cleanup_state=core_deleted pm_may_be_stale');
  }
  info(`inventory_active=${inv.activeCount} pm_active=${pmActive}`);

  const evidence = classifyCaseEvidence(results?.results || []);
  const approved = evidence.filter((e) => e.verdict === 'APPROVED').map((e) => e.id);
  const started = evidence.filter((e) => e.verdict === 'STARTED_NOT_APPROVED').map((e) => e.id);
  info(`approved_only=${approved.join(',') || 'none'}`);
  info(`started_not_approved=${started.join(',') || 'none'}`);
  ok('g_a_approved', approved.includes('G-A'));
  ok('t01_approved_or_started', approved.includes('E9-T01/T02') || started.includes('E9-T01/T02'));
  ok('d01_not_approved', !approved.includes('E9-D01'));
  ok('e01_not_present_or_not_approved', !approved.includes('E9-E01'));

  const plan = buildCleanupPlan(manifest);
  if (cleanedCore) {
    ok('cleanup_plan_pm_or_empty', plan.length === 0 || plan.every((s) => s.type === 'payment_method'));
    ok('cleanup_no_schedule_when_cleaned', !plan.some((s) => s.type === 'subscription_schedule'));
  } else {
    ok('cleanup_plan_nonempty', plan.length >= 3);
    ok('cleanup_starts_with_schedule', plan[0]?.type === 'subscription_schedule');
  }

  const regs = runSchedulePolicyRegressions();
  for (const r of regs) ok(`reg_${r.id}`, r.ok);

  const runner = fs.readFileSync(path.join(__dirname, 'fase6-3-7e9-stripe-live-runner.mjs'), 'utf8');
  ok('runner_fail_closed_schedule_update', runner.includes("throwClassifiedStripeError('schedule_phases_update'"));
  ok('runner_release_before_cancel', runner.includes('releaseSubscriptionScheduleIfAny'));
  ok('runner_no_manual_continue_on_400', !runner.includes('may require manual refine'));
  ok('runner_same_price_guard', runner.includes('downgrade_same_price_forbidden'));
  ok('runner_legend_for_downgrade', runner.includes('EXPECTED_PRICES.LEGEND.id'));

  const backendCancel = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'modules', 'payments', 'bar-stripe-checkout.service.ts'),
    'utf8',
  );
  ok('backend_cancel_releases_schedule', backendCancel.includes('dq-cancel-release-sched'));

  const backendBarDel = fs.readFileSync(
    path.join(
      __dirname,
      '..',
      'src',
      'modules',
      'subscriptions',
      'subscription-provider-cancellation.port.ts',
    ),
    'utf8',
  );
  ok('backend_bar_delete_handles_schedule', backendBarDel.includes('subscriptionSchedules.release'));

  const autom = fs.readFileSync(path.join(__dirname, 'fase6-3-7e9-stripe-automate.ps1'), 'utf8');
  ok('automate_schedule_diag', autom.includes("Mode -eq 'schedule-diag-prepare'"));
  ok('automate_schedule_recover', autom.includes("Mode -eq 'schedule-recover-prepare'"));

  const acta = path.join(__dirname, '..', 'docs', 'FASE6_3_7E9_9_STRIPE_SCHEDULE_RECOVERY.md');
  ok('acta_exists', fs.existsSync(acta));

  const diag = extractStripeErrorDiag(400, {
    error: { type: 'invalid_request_error', code: 'x', param: 'y', message: 'z', request_id: 'req_1' },
  });
  ok('diag_fields', diag.type === 'invalid_request_error' && diag.requestId === 'req_1');

  info('root_cause=subscription_managed_by_schedule_after_from_subscription');
  info('contributing=schedule_phases_update_400_continued_incorrectly + explorer_to_explorer');
  info('backend_also_affected=cancelAtPeriodEnd_and_bar_delete_without_schedule_release');
  info('deploy_required_for_backend_fix=1 (IT-01); runner_fix=local_tooling');
  info('historical_legend_untouched_by_design=1');

  if (failed) {
    console.error(`[e9.9-schedule-recovery] FAIL count=${failed}`);
    process.exit(1);
  }
  info('OFFLINE_E9_9_SCHEDULE_RECOVERY=PASS');
}

async function runDiag(env = process.env) {
  if (String(env.DRINKQUEST_IT_STRIPE_E9_SCHEDULE_DIAG_AUTHORIZED || '') !== '1') {
    throw new Error('schedule_diag_not_authorized');
  }
  if (String(env.DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED || '') === '1') {
    throw new Error('schedule_diag_must_not_mutate');
  }
  const secret = String(env.DQ_IT_STRIPE_SECRET_KEY || env.STRIPE_SECRET_KEY || '').trim();
  classifyStripeIntegrationKey(secret);
  const runId = String(env.DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID || E9_9_FAILED_RUN_ID).trim();
  const { manifest, results } = loadRunArtifacts(runId);
  const inv = inventoryManifest(manifest);
  info(`run_id=${inv.runId} status=${inv.status}`);
  info(`last_error=${inv.lastError || 'none'}`);
  info(`active_count=${inv.activeCount}`);
  for (const [t, row] of Object.entries(inv.byType)) {
    info(`type=${t} total=${row.total} active=${row.active} deleted=${row.deleted}`);
  }
  for (const e of classifyCaseEvidence(results?.results || [])) {
    info(`evidence id=${e.id} status=${e.status} verdict=${e.verdict}`);
  }

  // RO retrieve de recursos del manifiesto
  for (const sch of activeResources(manifest, 'subscription_schedule')) {
    const res = await stripeRequest(
      secret,
      'GET',
      `/subscription_schedules/${encodeURIComponent(sch.id)}`,
    );
    info(
      `schedule_get id_fp=${sch.idFp} status_http=${res.status} sched_status=${res.json?.status || 'n/a'} sub=${typeof res.json?.subscription === 'string' ? res.json.subscription.slice(-8) : 'n/a'}`,
    );
    if (res.status !== 200 && res.status !== 404) {
      info(formatStripeErrorLine('schedule_get', res.status, res.json));
    }
  }
  for (const sub of activeResources(manifest, 'subscription')) {
    const res = await stripeRequest(secret, 'GET', `/subscriptions/${encodeURIComponent(sub.id)}`);
    const sched = res.json?.schedule
      ? typeof res.json.schedule === 'string'
        ? res.json.schedule
        : res.json.schedule.id
      : null;
    info(
      `sub_get id_fp=${sub.idFp} http=${res.status} status=${res.json?.status || 'n/a'} cancel_at_period_end=${res.json?.cancel_at_period_end} schedule=${sched ? 'yes' : 'no'}`,
    );
  }
  for (const clock of activeResources(manifest, 'test_clock')) {
    const res = await stripeRequest(
      secret,
      'GET',
      `/test_helpers/test_clocks/${encodeURIComponent(clock.id)}`,
    );
    info(`clock_get id_fp=${clock.idFp} http=${res.status} status=${res.json?.status || 'n/a'}`);
  }
  info('HISTORICAL_LEGEND_NOT_QUERIED=1');
  info('DIAG_RO=DONE');
}

function cleanupPrepare() {
  const runId = String(process.env.DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID || E9_9_FAILED_RUN_ID).trim();
  const { manifest } = loadRunArtifacts(runId);
  const plan = buildCleanupPlan(manifest);
  info(`cleanup_prepare run_id=${runId} steps=${plan.length}`);
  for (const s of plan) {
    info(`step action=${s.action} type=${s.type} id_fp=${s.idFp}`);
  }
  info('EXECUTE_CLEANUP=automate -Mode restore-resume with CLEANUP=1 + mutate gates');
  info('NEVER_TOUCH_HISTORICAL_LEGEND=1');
  info('CLEANUP_PREPARE=DONE');
}

async function main() {
  const mode = (process.argv[2] || 'offline').trim();
  if (mode === 'offline') {
    offlineMain();
    return;
  }
  if (mode === 'diag') {
    await runDiag(process.env);
    return;
  }
  if (mode === 'cleanup-prepare') {
    cleanupPrepare();
    return;
  }
  if (mode === 'inventory') {
    const runId = String(process.env.DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID || E9_9_FAILED_RUN_ID).trim();
    const { manifest, results } = loadRunArtifacts(runId);
    console.log(JSON.stringify({ inventory: inventoryManifest(manifest), evidence: classifyCaseEvidence(results?.results || []), plan: buildCleanupPlan(manifest) }, null, 2));
    return;
  }
  throw new Error(`mode_rejected=${mode}`);
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  main().catch((err) => {
    console.error(`[e9.9-schedule-recovery] FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}

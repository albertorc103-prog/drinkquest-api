#!/usr/bin/env node
/**
 * E.9.9.1 — Residuo PaymentMethod e42a2aec + preflight publicación.
 * offline | pm-diag (RO) | pm-detach-prepare (offline) | pm-detach (mutate gated)
 * | manifest-reconcile-pm (requires verified evidence) | restore-verify-prepare | commit-list
 *
 * Evidencia real 2026-12-17:
 *   pm_http=200, livemode=0, customer=present_fp=6pQ4HAi8, type=card, card_present=1
 *   classification=ATTACHED_TO_CUSTOMER_NEEDS_DETACH_AUTH
 * La hipótesis RESIDUAL_NON_OPERATIVE_MANIFEST_STALE NO queda certificada.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';
import { classifyStripeIntegrationKey } from './fase6-3-7e9-stripe-prep.mjs';
import {
  DEFAULT_RUNS_ROOT,
  activeResources,
  fingerprintId,
  markDeleted,
  saveManifest,
} from './fase6-3-7e9-stripe-manifest.mjs';
import { stripeRequest } from './fase6-3-7e9-stripe-test-clocks.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const E9_91_RUN_ID = 'e42a2aec';
export const E9_91_PM_ID = 'pm_1UnQ343bZf7cqrTsoP8TldTW';
export const E9_91_PM_FP = 'f4b73ca30a4f';
/** Fixture customer exacto del manifiesto e42a2aec (slot clockok). */
export const E9_91_CUSTOMER_ID = 'cus_Vp4BgK6pQ4HAi8';
export const E9_91_CUSTOMER_FP = '0dad9363298c';
export const E9_91_CUSTOMER_TAIL = '6pQ4HAi8';
export const E9_91_CUSTOMER_EMAIL = 'e9.e42a2aec.clockok@it.drinkquest.invalid';

/** Permisos mínimos Stripe Restricted Key. */
export const E9_91_PM_DETACH_MIN_PERMISSION = 'PaymentMethods:Write';
export const E9_91_PM_DETACH_READ_PERMISSIONS = [
  'PaymentMethods:Read',
  'Customers:Read',
  'Subscriptions:Read',
];

function info(msg) {
  console.log(`[e9.9.1-residual] ${msg}`);
}

function idTail(id, n = 8) {
  const s = String(id || '');
  return s.length <= n ? s : s.slice(-n);
}

function loadManifestRaw(runId) {
  const p = path.join(DEFAULT_RUNS_ROOT, runId, 'manifest.json');
  if (!fs.existsSync(p)) throw new Error(`manifest_missing ${runId}`);
  return { path: p, manifest: JSON.parse(fs.readFileSync(p, 'utf8')) };
}

export function resolveDetachEvidencePath(runId = E9_91_RUN_ID, runsRoot = DEFAULT_RUNS_ROOT) {
  return path.join(runsRoot, runId, 'pm-detach-evidence.json');
}

function writeSanitizedEvidence(runId, payload, runsRoot = DEFAULT_RUNS_ROOT) {
  const p = resolveDetachEvidencePath(runId, runsRoot);
  const safe = {
    version: 1,
    runId: String(runId),
    pmIdFp: E9_91_PM_FP,
    customerIdFp: E9_91_CUSTOMER_FP,
    verified: Boolean(payload.verified),
    postCustomerNull: Boolean(payload.postCustomerNull),
    livemode: Boolean(payload.livemode),
    disposition: String(payload.disposition || 'unknown'),
    httpStatus: typeof payload.httpStatus === 'number' ? payload.httpStatus : null,
    customerDeleted: payload.customerDeleted === null ? null : Boolean(payload.customerDeleted),
    errorClass: payload.errorClass ? String(payload.errorClass) : null,
    stripeErrorType: payload.stripeErrorType ? String(payload.stripeErrorType) : null,
    stripeErrorCode: payload.stripeErrorCode ? String(payload.stripeErrorCode) : null,
    recordedAt: new Date().toISOString(),
  };
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, `${JSON.stringify(safe, null, 2)}\n`, 'utf8');
  return p;
}

export function validateDetachEvidenceObject(ev, runId = E9_91_RUN_ID) {
  if (!ev || typeof ev !== 'object') return { ok: false, code: 'evidence_missing' };
  if (ev.runId !== runId) return { ok: false, code: 'evidence_run_mismatch' };
  if (ev.pmIdFp !== E9_91_PM_FP) return { ok: false, code: 'evidence_pm_fp_mismatch' };
  if (ev.livemode === true) return { ok: false, code: 'evidence_livemode_blocked' };
  if (ev.verified !== true) return { ok: false, code: 'evidence_not_verified' };
  if (ev.postCustomerNull !== true) return { ok: false, code: 'evidence_customer_not_null' };
  if (!['detached', 'already_detached', 'absent'].includes(ev.disposition)) {
    return { ok: false, code: 'evidence_disposition_invalid' };
  }
  return { ok: true, code: 'evidence_valid', disposition: ev.disposition };
}

function fixtureCustomerFromManifest(manifest, pmId = E9_91_PM_ID) {
  const pm = (manifest.resources || []).find((r) => r.type === 'payment_method' && r.id === pmId);
  if (!pm) return null;
  const customers = (manifest.resources || []).filter(
    (r) => r.type === 'customer' && r.slot === pm.slot,
  );
  if (customers.length !== 1) return null;
  return customers[0];
}

/**
 * Clasifica residuo PM a partir del manifiesto (sin Stripe).
 * Hipótesis local — NO certificada frente a evidencia real.
 */
export function classifyResidualPmFromManifest(manifest, pmId = E9_91_PM_ID) {
  const pm = (manifest.resources || []).find((r) => r.type === 'payment_method' && r.id === pmId);
  if (!pm) return { class: 'NOT_IN_MANIFEST', operative: false, certified: false };
  if (pm.deletedAt) {
    return {
      class: pm.extra?.cleanupDisposition || 'MARKED_DELETED',
      operative: false,
      physicallyDeleted: false,
      certified: Boolean(
        pm.extra?.detachVerifiedAt || pm.extra?.reconcileEvidence === 'detach_verified',
      ),
      note: pm.extra?.note || 'manifest_deletedAt_set',
    };
  }
  const customers = (manifest.resources || []).filter(
    (r) => r.type === 'customer' && r.slot === pm.slot,
  );
  const customerDeleted = customers.length > 0 && customers.every((c) => c.deletedAt);
  const subsActive = activeResources(manifest, 'subscription').filter((s) => s.slot === pm.slot);
  if (customerDeleted && subsActive.length === 0) {
    return {
      class: 'RESIDUAL_NON_OPERATIVE_MANIFEST_STALE',
      operative: false,
      physicallyDeleted: false,
      certified: false,
      note:
        'manifest_hypothesis_only; real_diag_returned_ATTACHED_TO_CUSTOMER_NEEDS_DETACH_AUTH; NOT_certified',
      activeCountIncludesStalePm: true,
    };
  }
  return {
    class: 'PENDING_STRIPE_DIAG',
    operative: true,
    certified: false,
    note: 'customer_or_sub_still_active_in_manifest',
  };
}

/**
 * Gate de identidad y pertenencia exclusiva al run (puro / offline-testeable).
 * Bloquea cualquier discrepancia de identidad, relación comercial ajena o livemode=true.
 */
export function gatePmDetachIdentity({
  pmId,
  pmLivemode,
  pmCustomerId,
  pmMetadata = {},
  fixtureCustomerId,
  fixtureCustomerIdFp,
  fixtureCustomerEmail = E9_91_CUSTOMER_EMAIL,
  runId,
  expectedRunId = E9_91_RUN_ID,
  expectedPmId = E9_91_PM_ID,
  customerLivemode = false,
  customerDeleted = null,
  customerMetadata = null,
  customerEmail = null,
  activeCommercialSubCount = 0,
  foreignSubCount = 0,
  subscriptionsChecked = true,
}) {
  if (pmId !== expectedPmId) {
    return { ok: false, code: 'pm_id_mismatch' };
  }
  if (runId !== expectedRunId) {
    return { ok: false, code: 'run_id_mismatch' };
  }
  if (pmLivemode === true || customerLivemode === true) {
    return { ok: false, code: 'livemode_blocked' };
  }
  const pmMeta = pmMetadata && typeof pmMetadata === 'object' ? pmMetadata : {};
  const pmMetaRun = String(pmMeta.dq_e9_run_id || '').trim();
  if (pmMetaRun && pmMetaRun !== expectedRunId) {
    return { ok: false, code: 'pm_metadata_run_mismatch' };
  }
  if ((pmMeta.barId || pmMeta.bar_id) && pmMeta.dq_e9_fixture !== '1') {
    return { ok: false, code: 'pm_foreign_commercial_metadata' };
  }
  if (!pmCustomerId) {
    return { ok: true, code: 'already_detached', note: 'customer_null_idempotent' };
  }
  if (!fixtureCustomerId || pmCustomerId !== fixtureCustomerId) {
    return { ok: false, code: 'customer_identity_mismatch' };
  }
  if (fixtureCustomerIdFp && fingerprintId(pmCustomerId) !== fixtureCustomerIdFp) {
    return { ok: false, code: 'customer_fp_mismatch' };
  }
  if (foreignSubCount > 0) {
    return { ok: false, code: 'foreign_subscription_relation' };
  }
  if (activeCommercialSubCount > 0) {
    return { ok: false, code: 'active_commercial_subscription_present' };
  }
  if (customerDeleted === true) {
    return {
      ok: true,
      code: 'identity_ok_customer_deleted_detach_may_fail',
      note: 'expect_real_stripe_error_if_detach_rejected_no_artificial_pass',
    };
  }
  if (customerDeleted === false) {
    if (!subscriptionsChecked) {
      return { ok: false, code: 'subscriptions_not_verified_for_live_customer' };
    }
    const cMeta = customerMetadata && typeof customerMetadata === 'object' ? customerMetadata : {};
    const cRun = String(cMeta.dq_e9_run_id || '').trim();
    const cFix = String(cMeta.dq_e9_fixture || '').trim();
    if (cRun !== expectedRunId || cFix !== '1') {
      return { ok: false, code: 'customer_metadata_fixture_mismatch' };
    }
    if (customerEmail && fixtureCustomerEmail && String(customerEmail) !== fixtureCustomerEmail) {
      return { ok: false, code: 'customer_email_mismatch' };
    }
    return { ok: true, code: 'identity_ok_live_fixture_customer_ready_detach' };
  }
  return { ok: false, code: 'customer_state_unverified' };
}

export function classifyDetachHttpError(status, body) {
  const err = body?.error || {};
  const code = String(err.code || '');
  const type = String(err.type || '');
  const msg = String(err.message || '').toLowerCase();
  if (status === 401 || type === 'authentication_error') return 'credentials_invalid';
  if (
    status === 403 ||
    code === 'out_of_scope' ||
    code === 'permission_error' ||
    msg.includes('permission') ||
    msg.includes('not allowed')
  ) {
    return 'permission_insufficient_payment_methods_write';
  }
  if (msg.includes('not attached') || msg.includes('already detached')) {
    return 'already_detached_verify_get';
  }
  if (
    (status === 400 || status === 404 || code === 'resource_missing') &&
    (msg.includes('deleted') || msg.includes('no such customer') || (msg.includes('customer') && msg.includes('removed')))
  ) {
    return 'customer_already_deleted_detach_rejected';
  }
  if (status === 404 || code === 'resource_missing') {
    if (msg.includes('payment') || msg.includes('no such payment')) {
      return 'payment_method_absent';
    }
    return 'resource_missing';
  }
  return 'unexpected_detach_error';
}

export function inspectCustomerSubscriptions(subsList, manifest, expectedRunId = E9_91_RUN_ID) {
  const manifestSubIds = new Set(
    (manifest.resources || []).filter((r) => r.type === 'subscription').map((r) => r.id),
  );
  const activeStatuses = new Set(['active', 'trialing', 'past_due', 'unpaid', 'incomplete', 'paused']);
  let activeCommercialSubCount = 0;
  let foreignSubCount = 0;
  const rows = Array.isArray(subsList) ? subsList : [];
  for (const sub of rows) {
    const id = String(sub?.id || '');
    const status = String(sub?.status || '').toLowerCase();
    const meta = sub?.metadata && typeof sub.metadata === 'object' ? sub.metadata : {};
    const runMatch = String(meta.dq_e9_run_id || '').trim() === expectedRunId;
    const inManifest = manifestSubIds.has(id);
    if (!inManifest || !runMatch) {
      foreignSubCount += 1;
    }
    if (activeStatuses.has(status)) {
      activeCommercialSubCount += 1;
    }
  }
  return { total: rows.length, activeCommercialSubCount, foreignSubCount };
}

export function listPublicationCommitFiles() {
  return {
    include: [
      'src/modules/payments/bar-stripe-checkout.service.ts',
      'src/modules/payments/bar-stripe-checkout.service.spec.ts',
      'src/modules/subscriptions/subscription-provider-cancellation.port.ts',
      'src/modules/subscriptions/subscription-provider-cancellation.port.spec.ts',
      'tools/fase6-3-7e9-stripe-automate.ps1',
      'tools/fase6-3-7e9-stripe-credentials.mjs',
      'tools/fase6-3-7e9-stripe-live-runner.mjs',
      'tools/fase6-3-7e9-stripe-prep.mjs',
      'tools/fase6-3-7e9-7-grouped-deploy.ps1',
      'tools/fase6-3-7e9-7-grouped-deploy-offline.mjs',
      'tools/fase6-3-7e9-7-render-response.mjs',
      'tools/fase6-3-7e9-8-pg-revoke.ps1',
      'tools/fase6-3-7e9-8-pg-session-check.mjs',
      'tools/fase6-3-7e9-8-stripe-final.ps1',
      'tools/fase6-3-7e9-9-schedule-recovery.mjs',
      'tools/fase6-3-7e9-9-1-residual-and-preflight.mjs',
      'tools/fase6-3-7e9-10-final-revalidation.mjs',
      'tools/fase6-3-7e9-10-it01-deploy-and-run.ps1',
      'docs/FASE6_3_7E9_7_GROUPED_DEPLOY_AUTOMATION.md',
      'docs/FASE6_3_7E9_7_1_DEPLOY_RESPONSE_RECOVERY.md',
      'docs/FASE6_3_7E9_8_PG_ROTATION_AND_STRIPE_READINESS.md',
      'docs/FASE6_3_7E9_9_STRIPE_SCHEDULE_RECOVERY.md',
      'docs/FASE6_3_7E9_9_1_RESIDUAL_AND_PUBLICATION_PREFLIGHT.md',
      'docs/FASE6_3_7E9_10_PUBLICATION_AND_FINAL_REVALIDATION.md',
    ],
    excludeNote:
      'Conservar ajenos: docs FASE6_3_5*, E7/E8 tooling, FASE6_3_7D7/E7/E8 docs modificados no E.9',
  };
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

  const { manifest } = loadManifestRaw(E9_91_RUN_ID);
  ok('run_id', manifest.runId === E9_91_RUN_ID);
  const fixture = fixtureCustomerFromManifest(manifest);
  ok('fixture_customer_exact', fixture?.id === E9_91_CUSTOMER_ID);
  ok('fixture_customer_fp', fixture?.idFp === E9_91_CUSTOMER_FP);
  ok('fixture_customer_tail', idTail(fixture?.id) === E9_91_CUSTOMER_TAIL);
  ok('fixture_customer_email', fixture?.extra?.email === E9_91_CUSTOMER_EMAIL);
  ok('pm_id_exact', (manifest.resources || []).some((r) => r.id === E9_91_PM_ID));

  const cls = classifyResidualPmFromManifest(manifest);
  info(`pm_manifest_class=${cls.class}`);
  info(`pm_manifest_certified=${cls.certified ? 1 : 0}`);
  const activePmCount = activeResources(manifest, 'payment_method').length;
  const activeTotalCount = activeResources(manifest).length;
  const resolvedDetached =
    activePmCount === 0 && activeTotalCount === 0 && cls.class === 'detached' && cls.certified === true;
  if (resolvedDetached) {
    ok('e42a2aec_pm_detached_and_reconciled', true);
    ok('e42a2aec_active_count_zero', true);
    info('e42a2aec_recovery=COMPLETED_ALL_5_RESOLVED');
  } else {
    ok('stale_not_certified', cls.certified !== true);
    ok('active_pm_one', activePmCount === 1);
    ok('other_types_cleared', activeTotalCount === 1);
    info('real_diag_certified_class=ATTACHED_TO_CUSTOMER_NEEDS_DETACH_AUTH');
    info('offline_stale_NOT_certified=1');
  }

  // Identity & commercial-relation gates
  const allowLive = gatePmDetachIdentity({
    pmId: E9_91_PM_ID,
    pmLivemode: false,
    pmCustomerId: E9_91_CUSTOMER_ID,
    fixtureCustomerId: E9_91_CUSTOMER_ID,
    fixtureCustomerIdFp: E9_91_CUSTOMER_FP,
    runId: E9_91_RUN_ID,
    customerDeleted: false,
    customerMetadata: { dq_e9_run_id: E9_91_RUN_ID, dq_e9_fixture: '1' },
    customerEmail: E9_91_CUSTOMER_EMAIL,
    subscriptionsChecked: true,
  });
  ok('gate_allows_live_fixture_match', allowLive.ok && allowLive.code === 'identity_ok_live_fixture_customer_ready_detach');

  const allowDel = gatePmDetachIdentity({
    pmId: E9_91_PM_ID,
    pmLivemode: false,
    pmCustomerId: E9_91_CUSTOMER_ID,
    fixtureCustomerId: E9_91_CUSTOMER_ID,
    fixtureCustomerIdFp: E9_91_CUSTOMER_FP,
    runId: E9_91_RUN_ID,
    customerDeleted: true,
  });
  ok('gate_handles_deleted_customer', allowDel.ok && allowDel.code === 'identity_ok_customer_deleted_detach_may_fail');

  const blockForeign = gatePmDetachIdentity({
    pmId: E9_91_PM_ID,
    pmLivemode: false,
    pmCustomerId: 'cus_FOREIGN_HISTORICAL',
    fixtureCustomerId: E9_91_CUSTOMER_ID,
    fixtureCustomerIdFp: E9_91_CUSTOMER_FP,
    runId: E9_91_RUN_ID,
    customerDeleted: false,
  });
  ok('gate_blocks_foreign_customer', !blockForeign.ok && blockForeign.code === 'customer_identity_mismatch');

  const blockForeignSub = gatePmDetachIdentity({
    pmId: E9_91_PM_ID,
    pmLivemode: false,
    pmCustomerId: E9_91_CUSTOMER_ID,
    fixtureCustomerId: E9_91_CUSTOMER_ID,
    fixtureCustomerIdFp: E9_91_CUSTOMER_FP,
    runId: E9_91_RUN_ID,
    customerDeleted: false,
    customerMetadata: { dq_e9_run_id: E9_91_RUN_ID, dq_e9_fixture: '1' },
    foreignSubCount: 1,
  });
  ok('gate_blocks_foreign_sub', !blockForeignSub.ok && blockForeignSub.code === 'foreign_subscription_relation');

  const blockActiveSub = gatePmDetachIdentity({
    pmId: E9_91_PM_ID,
    pmLivemode: false,
    pmCustomerId: E9_91_CUSTOMER_ID,
    fixtureCustomerId: E9_91_CUSTOMER_ID,
    fixtureCustomerIdFp: E9_91_CUSTOMER_FP,
    runId: E9_91_RUN_ID,
    customerDeleted: false,
    customerMetadata: { dq_e9_run_id: E9_91_RUN_ID, dq_e9_fixture: '1' },
    activeCommercialSubCount: 1,
  });
  ok('gate_blocks_active_sub', !blockActiveSub.ok && blockActiveSub.code === 'active_commercial_subscription_present');

  const blockLive = gatePmDetachIdentity({
    pmId: E9_91_PM_ID,
    pmLivemode: true,
    pmCustomerId: E9_91_CUSTOMER_ID,
    fixtureCustomerId: E9_91_CUSTOMER_ID,
    runId: E9_91_RUN_ID,
    customerDeleted: true,
  });
  ok('gate_blocks_livemode', !blockLive.ok && blockLive.code === 'livemode_blocked');

  const blockUnverifiedSubs = gatePmDetachIdentity({
    pmId: E9_91_PM_ID,
    pmLivemode: false,
    pmCustomerId: E9_91_CUSTOMER_ID,
    fixtureCustomerId: E9_91_CUSTOMER_ID,
    fixtureCustomerIdFp: E9_91_CUSTOMER_FP,
    runId: E9_91_RUN_ID,
    customerDeleted: false,
    customerMetadata: { dq_e9_run_id: E9_91_RUN_ID, dq_e9_fixture: '1' },
    subscriptionsChecked: false,
  });
  ok(
    'gate_blocks_unverified_subs_live_cust',
    !blockUnverifiedSubs.ok && blockUnverifiedSubs.code === 'subscriptions_not_verified_for_live_customer',
  );

  const already = gatePmDetachIdentity({
    pmId: E9_91_PM_ID,
    pmLivemode: false,
    pmCustomerId: null,
    fixtureCustomerId: E9_91_CUSTOMER_ID,
    runId: E9_91_RUN_ID,
  });
  ok('gate_idempotent_detached', already.ok && already.code === 'already_detached');

  const subInspectForeign = inspectCustomerSubscriptions(
    [{ id: 'sub_historical_legend', status: 'active', metadata: {} }],
    manifest,
  );
  ok(
    'inspect_subs_flags_historical',
    subInspectForeign.foreignSubCount === 1 && subInspectForeign.activeCommercialSubCount === 1,
  );

  const subInspectFixtureCanceled = inspectCustomerSubscriptions(
    [
      {
        id: 'sub_1UnQ343bZf7cqrTsKASdtGpO',
        status: 'canceled',
        metadata: { dq_e9_run_id: E9_91_RUN_ID },
      },
    ],
    manifest,
  );
  ok(
    'inspect_subs_allows_canceled_fixture',
    subInspectFixtureCanceled.foreignSubCount === 0 &&
      subInspectFixtureCanceled.activeCommercialSubCount === 0,
  );

  ok(
    'detach_err_permission',
    classifyDetachHttpError(403, { error: { code: 'out_of_scope' } }) ===
      'permission_insufficient_payment_methods_write',
  );
  ok(
    'detach_err_customer_deleted_400',
    classifyDetachHttpError(400, {
      error: { type: 'invalid_request_error', message: 'Cannot detach from a deleted customer' },
    }) === 'customer_already_deleted_detach_rejected',
  );
  ok(
    'detach_err_customer_gone_404',
    classifyDetachHttpError(404, {
      error: { code: 'resource_missing', message: 'No such customer: cus_x' },
    }) === 'customer_already_deleted_detach_rejected',
  );

  // Evidence validation tests
  ok(
    'evidence_rejects_unverified',
    !validateDetachEvidenceObject({
      runId: E9_91_RUN_ID,
      pmIdFp: E9_91_PM_FP,
      verified: false,
      postCustomerNull: false,
      livemode: false,
      disposition: 'detach_failed',
    }).ok,
  );
  ok(
    'evidence_accepts_verified_detached',
    validateDetachEvidenceObject({
      runId: E9_91_RUN_ID,
      pmIdFp: E9_91_PM_FP,
      verified: true,
      postCustomerNull: true,
      livemode: false,
      disposition: 'detached',
    }).ok,
  );

  const src = fs.readFileSync(
    path.join(__dirname, 'fase6-3-7e9-9-1-residual-and-preflight.mjs'),
    'utf8',
  );
  ok('has_pm_detach_mode', src.includes("mode === 'pm-detach'"));
  ok('has_evidence_file_gate', src.includes('validateDetachEvidenceObject'));
  ok(
    'no_auto_permission_grant',
    !/\bcreateRestrictedKey\b/.test(src) && !/\bstripe\.permissions\.(update|create)\b/.test(src),
  );

  const runner = fs.readFileSync(path.join(__dirname, 'fase6-3-7e9-stripe-live-runner.mjs'), 'utf8');
  ok('cleanup_handles_pm', runner.includes('payment_method_detach') || runner.includes('/detach'));
  ok('cleanup_marks_residual', runner.includes('residual_non_operative'));
  ok('cleanup_no_fake_pm_delete', runner.includes('stripe_pm_not_physically_deleted'));

  const backend = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'modules', 'payments', 'bar-stripe-checkout.service.ts'),
    'utf8',
  );
  ok('backend_release_before_cancel', backend.includes('dq-cancel-release-sched'));
  const barDel = fs.readFileSync(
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
  ok('bar_delete_schedule', barDel.includes('subscriptionSchedules.release'));

  const autom = fs.readFileSync(path.join(__dirname, 'fase6-3-7e9-stripe-automate.ps1'), 'utf8');
  ok('automate_residual_prepare', autom.includes("Mode -eq 'residual-pm-prepare'"));
  ok('automate_pm_detach_prepare', autom.includes("Mode -eq 'residual-pm-detach-prepare'"));
  ok('automate_pm_detach_execute', autom.includes("Mode -eq 'residual-pm-detach-execute'"));
  ok('automate_restore_verify_prepare', autom.includes("Mode -eq 'restore-verify-prepare'"));
  ok('automate_publication_preflight', autom.includes("Mode -eq 'publication-preflight'"));

  const acta = path.join(
    __dirname,
    '..',
    'docs',
    'FASE6_3_7E9_9_1_RESIDUAL_AND_PUBLICATION_PREFLIGHT.md',
  );
  ok('acta_exists', fs.existsSync(acta));
  const actaText = fs.readFileSync(acta, 'utf8');
  ok('acta_mentions_attached', actaText.includes('ATTACHED_TO_CUSTOMER_NEEDS_DETACH_AUTH'));
  ok('acta_mentions_pm_write', actaText.includes('PaymentMethods:Write'));

  const files = listPublicationCommitFiles();
  ok('commit_list_has_backend', files.include.some((f) => f.includes('bar-stripe-checkout')));
  info(`commit_include_count=${files.include.length}`);
  info(`min_permission=${E9_91_PM_DETACH_MIN_PERMISSION}`);
  info(`read_permissions=${E9_91_PM_DETACH_READ_PERMISSIONS.join(',')}`);
  info('approved_evidence_unchanged=G-A,E9-T01/T02');
  info('not_approved=E9-T11,E9-renewal,E9-D01,E9-E01');
  info('cursor_stripe_mutate=0');

  if (failed) {
    console.error(`[e9.9.1-residual] FAIL count=${failed}`);
    process.exit(1);
  }
  info('OFFLINE_E9_9_1_RESIDUAL_PREFLIGHT=PASS');
}

async function inspectPmAndCustomerReadOnly(secret, manifest, fixture) {
  const res = await stripeRequest(secret, 'GET', `/payment_methods/${encodeURIComponent(E9_91_PM_ID)}`);
  info(`pm_http=${res.status}`);
  if (res.status === 404) {
    return { pmStatus: 404, pm: null, cust: null, customerDeleted: null };
  }
  if (res.status !== 200) {
    const kind = classifyDetachHttpError(res.status, res.json);
    throw new Error(`pm_get_failed status=${res.status} class=${kind}`);
  }
  const pm = res.json;
  info(`livemode=${pm.livemode === true ? 1 : 0}`);
  if (pm.livemode === true) throw new Error('pm_livemode_blocked');
  const cust = pm.customer ? String(pm.customer) : null;
  info(`customer=${cust ? `present_fp=${idTail(cust)}` : 'null'}`);
  info(`customer_exact_match=${cust === E9_91_CUSTOMER_ID ? 1 : 0}`);
  info(`type=${pm.type || 'none'}`);
  info(`card_present=${pm.card ? 1 : 0}`);

  let customerDeleted = null;
  let customerLivemode = false;
  let customerMetadata = null;
  let customerEmail = null;
  let activeCommercialSubCount = 0;
  let foreignSubCount = 0;
  let subscriptionsChecked = false;

  if (cust) {
    if (cust !== E9_91_CUSTOMER_ID) {
      info('classification=BLOCKED_FOREIGN_CUSTOMER');
      throw new Error('pm_customer_not_fixture');
    }
    const cres = await stripeRequest(secret, 'GET', `/customers/${encodeURIComponent(cust)}`);
    info(`customer_http=${cres.status}`);
    if (cres.status === 200) {
      customerDeleted = cres.json?.deleted === true;
      customerLivemode = cres.json?.livemode === true;
      customerMetadata = cres.json?.metadata || null;
      customerEmail = cres.json?.email || null;
      info(`customer_deleted=${customerDeleted ? 1 : 0}`);
      info(`customer_livemode=${customerLivemode ? 1 : 0}`);
      info(`customer_meta_run_match=${customerMetadata?.dq_e9_run_id === E9_91_RUN_ID ? 1 : 0}`);
    } else if (cres.status === 404) {
      customerDeleted = true;
      info('customer_deleted=1');
      info('customer_note=404_resource_missing');
    } else {
      const kind = classifyDetachHttpError(cres.status, cres.json);
      info(`customer_get_error class=${kind} status=${cres.status}`);
      throw new Error(`customer_get_failed status=${cres.status} class=${kind}`);
    }

    const sres = await stripeRequest(
      secret,
      'GET',
      `/subscriptions?customer=${encodeURIComponent(cust)}&status=all&limit=10`,
    );
    info(`customer_subs_http=${sres.status}`);
    if (sres.status === 200) {
      const inspected = inspectCustomerSubscriptions(sres.json?.data || [], manifest, E9_91_RUN_ID);
      activeCommercialSubCount = inspected.activeCommercialSubCount;
      foreignSubCount = inspected.foreignSubCount;
      subscriptionsChecked = true;
      info(
        `customer_subs_total=${inspected.total} active_commercial=${activeCommercialSubCount} foreign=${foreignSubCount}`,
      );
    } else if (customerDeleted === true && (sres.status === 404 || sres.status === 400)) {
      subscriptionsChecked = true;
      info('customer_subs_note=customer_deleted_no_subs_list');
    } else {
      info(`customer_subs_check_blocked status=${sres.status}`);
      subscriptionsChecked = false;
    }
  }

  const gate = gatePmDetachIdentity({
    pmId: E9_91_PM_ID,
    pmLivemode: pm.livemode === true,
    pmCustomerId: cust,
    pmMetadata: pm.metadata || {},
    fixtureCustomerId: E9_91_CUSTOMER_ID,
    fixtureCustomerIdFp: fixture.idFp,
    fixtureCustomerEmail: fixture.extra?.email || E9_91_CUSTOMER_EMAIL,
    runId: manifest.runId,
    customerLivemode,
    customerDeleted,
    customerMetadata,
    customerEmail,
    activeCommercialSubCount,
    foreignSubCount,
    subscriptionsChecked,
  });
  info(`gate_code=${gate.code}`);
  if (!gate.ok) throw new Error(`pm_identity_gate_blocked code=${gate.code}`);

  return {
    pmStatus: 200,
    pm,
    cust,
    customerDeleted,
    gate,
  };
}

async function runPmDiag(env = process.env) {
  if (String(env.DRINKQUEST_IT_STRIPE_E9_PM_DIAG_AUTHORIZED || '') !== '1') {
    throw new Error('pm_diag_not_authorized');
  }
  if (String(env.DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED || '') === '1') {
    throw new Error('pm_diag_must_not_mutate');
  }
  if (String(env.DRINKQUEST_IT_STRIPE_E9_PM_DETACH_AUTHORIZED || '') === '1') {
    throw new Error('pm_diag_must_not_detach');
  }
  const secret = String(env.DQ_IT_STRIPE_SECRET_KEY || env.STRIPE_SECRET_KEY || '').trim();
  classifyStripeIntegrationKey(secret);
  const runId = String(env.DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID || E9_91_RUN_ID).trim();
  if (runId !== E9_91_RUN_ID) throw new Error(`run_id_blocked got=${runId}`);
  const { manifest } = loadManifestRaw(runId);
  const pmRow = (manifest.resources || []).find(
    (r) => r.type === 'payment_method' && r.id === E9_91_PM_ID,
  );
  if (!pmRow) throw new Error('pm_not_in_manifest');
  const fixture = fixtureCustomerFromManifest(manifest);
  if (!fixture || fixture.id !== E9_91_CUSTOMER_ID) {
    throw new Error('fixture_customer_manifest_mismatch');
  }
  info(`manifest_pm id_fp=${pmRow.idFp} deletedAt=${pmRow.deletedAt || 'null'}`);
  info(`manifest_customer id_fp=${fixture.idFp} deletedAt=${fixture.deletedAt || 'null'}`);
  info(`manifest_hypothesis=${classifyResidualPmFromManifest(manifest).class} certified=0`);

  const state = await inspectPmAndCustomerReadOnly(secret, manifest, fixture);
  if (state.pmStatus === 404) {
    const evPath = writeSanitizedEvidence(runId, {
      verified: true,
      postCustomerNull: true,
      livemode: false,
      disposition: 'absent',
      httpStatus: 404,
      customerDeleted: null,
    });
    info(`evidence_written=${evPath}`);
    info('classification=ABSENT_RECONCILE_OK');
    info('PM_DIAG=DONE');
    return;
  }

  if (state.cust) {
    info('classification=ATTACHED_TO_CUSTOMER_NEEDS_DETACH_AUTH');
    info(`min_permission=${E9_91_PM_DETACH_MIN_PERMISSION}`);
  } else {
    const evPath = writeSanitizedEvidence(runId, {
      verified: true,
      postCustomerNull: true,
      livemode: false,
      disposition: 'already_detached',
      httpStatus: 200,
      customerDeleted: state.customerDeleted,
    });
    info(`evidence_written=${evPath}`);
    info('classification=RESIDUAL_NON_OPERATIVE_DETACHED');
    info('physically_deleted=0');
  }
  info('PM_DIAG=DONE');
}

async function runPmDetach(env = process.env) {
  if (String(env.DRINKQUEST_IT_STRIPE_E9_PM_DETACH_AUTHORIZED || '') !== '1') {
    throw new Error('pm_detach_not_authorized');
  }
  if (String(env.DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED || '') !== '1') {
    throw new Error('pm_detach_requires_mutate_authorized');
  }
  if (String(env.DRINKQUEST_IT_STRIPE_E9_PM_DETACH_EXECUTE || '') !== '1') {
    throw new Error('pm_detach_execute_not_set');
  }
  if (String(env.DRINKQUEST_IT_STRIPE_E9_CLEANUP || '') === '1') {
    throw new Error('pm_detach_refuses_broad_cleanup_flag');
  }
  const onlyPm = String(env.DRINKQUEST_IT_STRIPE_E9_PM_DETACH_ONLY_ID || '').trim();
  if (onlyPm !== E9_91_PM_ID) throw new Error('pm_detach_only_id_required_and_exact');

  const secret = String(env.DQ_IT_STRIPE_SECRET_KEY || env.STRIPE_SECRET_KEY || '').trim();
  classifyStripeIntegrationKey(secret);
  const runId = String(env.DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID || E9_91_RUN_ID).trim();
  if (runId !== E9_91_RUN_ID) throw new Error(`run_id_blocked got=${runId}`);

  const { manifest } = loadManifestRaw(runId);
  const fixture = fixtureCustomerFromManifest(manifest);
  if (!fixture || fixture.id !== E9_91_CUSTOMER_ID) {
    throw new Error('fixture_customer_manifest_mismatch');
  }
  info(`scope=payment_method_only id_fp=${E9_91_PM_FP}`);
  info(`fixture_customer id_fp=${fixture.idFp} tail=${E9_91_CUSTOMER_TAIL}`);
  info(`min_permission=${E9_91_PM_DETACH_MIN_PERMISSION}`);

  const pre = await inspectPmAndCustomerReadOnly(secret, manifest, fixture);
  if (pre.pmStatus === 404) {
    writeSanitizedEvidence(runId, {
      verified: true,
      postCustomerNull: true,
      livemode: false,
      disposition: 'absent',
      httpStatus: 404,
      customerDeleted: null,
    });
    info('DETACH_VERIFIED=1');
    info('PM_DETACH=DONE_IDEMPOTENT_ABSENT');
    return { status: 'absent', verified: true };
  }

  if (pre.gate.code === 'already_detached') {
    writeSanitizedEvidence(runId, {
      verified: true,
      postCustomerNull: true,
      livemode: false,
      disposition: 'already_detached',
      httpStatus: 200,
      customerDeleted: pre.customerDeleted,
    });
    info('classification=ALREADY_DETACHED_IDEMPOTENT');
    info('DETACH_VERIFIED=1');
    info('physically_deleted=0');
    info('PM_DETACH=DONE_IDEMPOTENT');
    return { status: 'already_detached', verified: true };
  }

  const det = await stripeRequest(
    secret,
    'POST',
    `/payment_methods/${encodeURIComponent(E9_91_PM_ID)}/detach`,
  );
  info(`detach_http=${det.status}`);
  if (det.status !== 200) {
    const kind = classifyDetachHttpError(det.status, det.json);
    const errType = det.json?.error?.type || 'none';
    const errCode = det.json?.error?.code || 'none';
    writeSanitizedEvidence(runId, {
      verified: false,
      postCustomerNull: false,
      livemode: false,
      disposition: 'detach_rejected',
      httpStatus: det.status,
      customerDeleted: pre.customerDeleted,
      errorClass: kind,
      stripeErrorType: errType,
      stripeErrorCode: errCode,
    });
    info(`detach_error_class=${kind}`);
    info(`detach_error_type=${errType} detach_error_code=${errCode}`);
    info(`customer_deleted=${pre.customerDeleted ? 1 : 0}`);
    info('DETACH_VERIFIED=0');
    info('PM_DETACH=FAIL');
    // Sin PASS artificial cuando Stripe rechaza (p.ej. cliente eliminado o falta PaymentMethods:Write).
    throw new Error(`pm_detach_rejected class=${kind} status=${det.status}`);
  }

  // Re-consulta obligatoria post-detach para exigir evidencia real de desvinculación.
  const get2 = await stripeRequest(secret, 'GET', `/payment_methods/${encodeURIComponent(E9_91_PM_ID)}`);
  info(`post_pm_http=${get2.status}`);
  if (get2.status !== 200) {
    writeSanitizedEvidence(runId, {
      verified: false,
      postCustomerNull: false,
      livemode: false,
      disposition: 'post_verify_failed',
      httpStatus: get2.status,
      customerDeleted: pre.customerDeleted,
      errorClass: 'post_get_failed',
    });
    info('DETACH_VERIFIED=0');
    throw new Error(`post_pm_get_failed status=${get2.status}`);
  }
  const postCust = get2.json?.customer ? String(get2.json.customer) : null;
  info(`post_customer=${postCust ? `present_fp=${idTail(postCust)}` : 'null'}`);
  info(`post_livemode=${get2.json?.livemode === true ? 1 : 0}`);
  if (get2.json?.livemode === true) throw new Error('post_livemode_blocked');
  if (postCust) {
    writeSanitizedEvidence(runId, {
      verified: false,
      postCustomerNull: false,
      livemode: false,
      disposition: 'still_attached',
      httpStatus: 200,
      customerDeleted: pre.customerDeleted,
      errorClass: 'detach_incomplete_customer_still_present',
    });
    info('DETACH_VERIFIED=0');
    throw new Error('detach_incomplete_customer_still_present');
  }

  const evPath = writeSanitizedEvidence(runId, {
    verified: true,
    postCustomerNull: true,
    livemode: false,
    disposition: 'detached',
    httpStatus: 200,
    customerDeleted: pre.customerDeleted,
  });
  info(`evidence_written=${evPath}`);
  info('DETACH_VERIFIED=1');
  info('physically_deleted=0');
  info('classification=DETACHED_VERIFIED_READY_RECONCILE');
  info('PM_DETACH=DONE');
  return { status: 'detached', verified: true };
}

function manifestReconcilePm() {
  if (String(process.env.DRINKQUEST_IT_STRIPE_E9_MANIFEST_RECONCILE_AUTHORIZED || '') !== '1') {
    throw new Error('manifest_reconcile_not_authorized');
  }
  const runId = String(process.env.DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID || E9_91_RUN_ID).trim();
  if (runId !== E9_91_RUN_ID) throw new Error(`run_id_blocked got=${runId}`);
  const { manifest } = loadManifestRaw(runId);

  // Exigir evidencia real escrita por pm-detach / pm-diag (no basta bandera de entorno).
  const evPath = resolveDetachEvidencePath(runId);
  if (!fs.existsSync(evPath)) {
    throw new Error('reconcile_refused_detach_evidence_file_missing');
  }
  const ev = JSON.parse(fs.readFileSync(evPath, 'utf8'));
  const check = validateDetachEvidenceObject(ev, runId);
  if (!check.ok) {
    throw new Error(`reconcile_refused_evidence_invalid code=${check.code}`);
  }

  const row = (manifest.resources || []).find(
    (r) => r.type === 'payment_method' && r.id === E9_91_PM_ID,
  );
  if (!row) throw new Error('pm_not_in_manifest');
  if (row.deletedAt) {
    info('manifest_already_reconciled=1');
    info(`active_count_now=${activeResources(manifest).length}`);
    info('MANIFEST_RECONCILE_PM=DONE_IDEMPOTENT');
    return;
  }

  const okMark = markDeleted(manifest, 'payment_method', E9_91_PM_ID);
  if (!okMark) throw new Error('pm_mark_deleted_failed');
  const updated = manifest.resources.find(
    (r) => r.type === 'payment_method' && r.id === E9_91_PM_ID,
  );
  updated.extra = {
    ...(updated.extra || {}),
    cleanupDisposition: check.disposition,
    note: 'reconciled_after_verified_detach_not_physically_deleted',
    reconcileEvidence: 'detach_verified',
    detachVerifiedAt: ev.recordedAt || updated.deletedAt,
    physicallyDeleted: false,
  };
  const p = saveManifest(manifest);
  info(`manifest_reconciled path=${p}`);
  info(`disposition=${check.disposition}`);
  info(`active_count_now=${activeResources(manifest).length}`);
  info('MANIFEST_RECONCILE_PM=DONE');
}

function restoreVerifyPrepare() {
  info('mode=restore-verify-prepare');
  info('CHECK_webhooks=credentials-check REQUIRE_WEBHOOK_DISABLED=1');
  info('CHECK_pending_events=Dashboard Developers -> Events / API events (manual RO)');
  info('CHECK_it01_temp_flags=Render env: BAR_TRIAL_ENABLED,STRIPE_CANCEL_ENABLED,CLOCK_* (read API)');
  info('CHECK_health_sha=IT01 e294a4d... IT02 5fd345f7... until new publish');
  info('CHECK_pg_v2=DATABASE_URL user drinkquest_test_v2 both services');
  info('CHECK_workers=DISABLE_*_WORKER=1');
  info('ANNOUNCED_vs_EFFECTIVE=cleanup fixtures partial; PM attached pending detach; no auto restore IT env');
  info('RESTORE_VERIFY_PREPARE=DONE');
}

function detachPrepareOffline() {
  info('mode=pm-detach-prepare');
  info(`run_id=${E9_91_RUN_ID}`);
  info(`pm_id_fp=${E9_91_PM_FP}`);
  info(`customer_id_fp=${E9_91_CUSTOMER_FP}`);
  info(`customer_tail=${E9_91_CUSTOMER_TAIL}`);
  info('real_diag=ATTACHED_TO_CUSTOMER_NEEDS_DETACH_AUTH');
  info('manifest_hypothesis=RESIDUAL_NON_OPERATIVE_MANIFEST_STALE_NOT_CERTIFIED');
  info(`min_permission=${E9_91_PM_DETACH_MIN_PERMISSION}`);
  info(`read_permissions=${E9_91_PM_DETACH_READ_PERMISSIONS.join(',')}`);
  info('permission_grant=Dashboard -> Developers -> API keys -> Restricted key -> Payment methods: Write (temporary)');
  info('permission_revoke=same path -> revert Payment methods Write to Read-only/None after detach');
  info('no_new_key=1');
  info('no_auto_expand=1');
  info('mutate_from_cursor=0');
  info('PM_DETACH_PREPARE=DONE');
}

async function main() {
  const mode = (process.argv[2] || 'offline').trim();
  if (mode === 'offline') {
    offlineMain();
    return;
  }
  if (mode === 'pm-diag') {
    await runPmDiag(process.env);
    return;
  }
  if (mode === 'pm-detach-prepare') {
    detachPrepareOffline();
    return;
  }
  if (mode === 'pm-detach') {
    await runPmDetach(process.env);
    return;
  }
  if (mode === 'manifest-reconcile-pm') {
    manifestReconcilePm();
    return;
  }
  if (mode === 'restore-verify-prepare') {
    restoreVerifyPrepare();
    return;
  }
  if (mode === 'commit-list') {
    console.log(JSON.stringify(listPublicationCommitFiles(), null, 2));
    return;
  }
  throw new Error(`mode_rejected=${mode}`);
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  main().catch((err) => {
    console.error(`[e9.9.1-residual] FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}

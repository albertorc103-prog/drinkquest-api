#!/usr/bin/env node
/**
 * E.9.16 — Pruebas offline positivas y negativas del tooling.
 * 0 red externa, 0 Stripe, 0 escrituras de negocio.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  expectedApiCommercialState,
  expectedSurface,
  isCommerciallyActive,
} from './fase6-3-7e9-16-policy.mjs';
import { requestJson, requireBodyEvidence } from './fase6-3-7e9-16-http.mjs';
import {
  assertNoOtpBypass,
  extractOtpFromMessage,
  fetchAuthorizedOtp,
  resolveOtpMailboxConfig,
} from './fase6-3-7e9-16-otp.mjs';
import {
  resolveCommercialAuthReadiness,
  sessionFromLoginBody,
  assertAdminSession,
  loginStandard,
  verifyEmailWithAuthorizedOtp,
} from './fase6-3-7e9-16-auth.mjs';
import {
  buildOfflineSnapshot,
  collectLiveEntitlementsSnapshot,
  evaluateBenefitObservation,
  evaluateEntitlementsSnapshot,
  evaluateVisibilityObservation,
  itemBelongsToBar,
  liveExecutionRequirements,
  mergePaginatedFeedPages,
} from './fase6-3-7e9-16-probe.mjs';
import {
  assertCleanupAuthorized,
  planSelectiveCleanup,
  reconcileRunRo,
} from './fase6-3-7e9-16-cleanup.mjs';
import { reviewBarDeletionSafety } from './fase6-3-7e9-16-deletion-review.mjs';
import {
  assertExecuteAuthorized,
  assertSyncSmokeIndependent,
  runOfflineOrchestrator,
} from './fase6-3-7e9-16-orchestrator.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let passed = 0;

function ok(name, condition) {
  assert.equal(Boolean(condition), true, name);
  passed += 1;
  process.stdout.write(`ok ${name}\n`);
}

async function run() {
  // Positivo: los tres planes en gracia conservan beneficios de plan.
  for (const plan of ['EXPLORER', 'INTERMEDIATE', 'LEGEND']) {
    const snap = buildOfflineSnapshot({ plan, state: 'RENEWAL_GRACE' });
    const verdict = evaluateEntitlementsSnapshot(snap);
    ok(`grace_active_${plan}`, verdict.ok);
  }

  ok(
    'explorer_grace_no_promotions',
    expectedSurface('EXPLORER', 'RENEWAL_GRACE', 'promotionsCreate').outcome === 'deny',
  );
  ok(
    'legend_grace_magazine_visible',
    expectedSurface('LEGEND', 'RENEWAL_GRACE', 'magazineFeed').visible === true,
  );
  ok(
    'intermediate_expired_hidden_special_drinks',
    expectedSurface('INTERMEDIATE', 'GRACE_EXPIRED', 'specialDrinksFeed').visible === false,
  );
  ok('trial_expired_inactive', isCommerciallyActive('TRIAL_EXPIRED') === false);
  ok('payment_recovered_active', isCommerciallyActive('PAYMENT_RECOVERED') === true);
  ok('upgrade_rejected_keeps_plan_benefits', isCommerciallyActive('UPGRADE_REJECTED') === true);
  ok('downgrade_scheduled_still_active', isCommerciallyActive('DOWNGRADE_SCHEDULED') === true);
  ok(
    'trial_expired_maps_to_api_first_payment_rejected',
    expectedApiCommercialState('TRIAL_EXPIRED') === 'FIRST_PAYMENT_REJECTED',
  );
  ok(
    'upgrade_rejected_maps_to_paid_active',
    expectedApiCommercialState('UPGRADE_REJECTED') === 'PAID_ACTIVE',
  );
  ok(
    'payment_recovered_maps_to_paid_active',
    expectedApiCommercialState('PAYMENT_RECOVERED') === 'PAID_ACTIVE',
  );
  ok(
    'nested_feed_item_matches_bar',
    itemBelongsToBar({ id: 'promo-1', bar: { id: 'bar-x' } }, 'bar-x') === true,
  );

  // Negativo: HTTP 200 sin cuerpo no aprueba.
  ok(
    'http_200_without_body_rejected',
    requireBodyEvidence({ status: 200, body: null }, 'access').ok === false,
  );

  // Negativo: beneficio denegado que responde 200 es FAIL.
  const falseAllow = evaluateBenefitObservation('EXPLORER', 'PAID_ACTIVE', 'promotionsCreate', {
    status: 200,
    body: { id: 'promo' },
  });
  ok('explorer_promo_http_200_is_fail', falseAllow.ok === false);

  // Negativo: QR con planTier incorrecto.
  const badTier = evaluateBenefitObservation('LEGEND', 'PAID_ACTIVE', 'qrAnalytics', {
    status: 200,
    body: { planTier: 'basic' },
  });
  ok('legend_wrong_plan_tier_fail', badTier.ok === false);

  // Negativo: snapshot con feed que muestra un BAR cancelado.
  const canceled = buildOfflineSnapshot({ plan: 'LEGEND', state: 'CANCELED', barId: 'bar-x' });
  canceled.observations.magazineFeed.body.items = [{ id: 'bar-x' }];
  ok('canceled_legend_visible_is_fail', evaluateEntitlementsSnapshot(canceled).ok === false);

  const nestedHidden = evaluateVisibilityObservation(
    'LEGEND',
    'CANCELED',
    'promotionsFeed',
    { status: 200, body: { items: [{ id: 'promo-1', bar: { id: 'bar-x' } }] } },
    'bar-x',
  );
  ok('nested_canceled_promo_visible_is_fail', nestedHidden.ok === false);

  const incomplete = evaluateVisibilityObservation(
    'INTERMEDIATE',
    'PAID_ACTIVE',
    'promotionsFeed',
    { status: 200, body: { items: [] }, incompleteScan: true },
    'bar-x',
  );
  ok('incomplete_feed_scan_is_fail', incomplete.ok === false);

  const merged = mergePaginatedFeedPages([
    { status: 200, body: { items: [{ bar: { id: 'other' } }], total: 2 } },
    { status: 200, body: { items: [{ bar: { id: 'bar-x' } }], total: 2 } },
  ]);
  ok('paginated_merge_finds_bar_on_later_page', merged.body.items.length === 2);

  const writeSkipped = evaluateBenefitObservation('LEGEND', 'PAID_ACTIVE', 'promotionsCreate', {
    status: 0,
    body: null,
    skipped: 'WRITE_NOT_AUTHORIZED',
  });
  ok('write_probe_without_authorization_is_fail', writeSkipped.ok === false);

  const liveBlocked = await collectLiveEntitlementsSnapshot({});
  ok('live_probe_without_credentials_blocked', liveBlocked.status === 'BLOCKED');

  // OTP: sin buzón => BLOCKED, nunca código inventado.
  const otpMissing = resolveOtpMailboxConfig({});
  ok('otp_missing_blocked', otpMissing.status === 'BLOCKED');
  const otpFetch = await fetchAuthorizedOtp({ env: {}, recipient: 'a@b.c' });
  ok('otp_fetch_without_mailbox_blocked', otpFetch.status === 'BLOCKED' && !otpFetch.code);
  ok(
    'otp_extract_requires_recipient',
    extractOtpFromMessage({ to: 'other@x.y', text: 'code 123456' }, 'bar@x.y') == null,
  );
  ok(
    'otp_extract_real_code',
    extractOtpFromMessage({ to: 'bar@x.y', text: 'Tu código es 654321' }, 'bar@x.y') === '654321',
  );
  const otpSources = ['fase6-3-7e9-16-orchestrator.mjs', 'fase6-3-7e9-16-auth.mjs', 'fase6-3-7e9-16-probe.mjs']
    .map((name) => fs.readFileSync(path.join(__dirname, name), 'utf8'))
    .join('\n');
  ok('no_otp_bypass_tokens', assertNoOtpBypass(otpSources).length === 0);
  const verifyMissing = await verifyEmailWithAuthorizedOtp({
    baseUrl: 'https://example.invalid',
    code: '',
    requestJson: async () => ({ status: 200, body: { ok: true } }),
  });
  ok('verify_email_without_otp_blocked', verifyMissing.status === 'BLOCKED');

  // Auth: credenciales ausentes BLOCKED; login sin token no es sesión.
  const authMissing = resolveCommercialAuthReadiness({});
  ok('auth_missing_blocked', authMissing.status === 'BLOCKED');
  ok('login_200_without_token_rejected', sessionFromLoginBody({ ok: true }).ok === false);
  ok(
    'bar_token_is_not_admin',
    assertAdminSession({ ok: true, accessToken: 't', role: 'BAR' }).ok === false,
  );
  const loginMissing = await loginStandard({
    baseUrl: 'https://example.invalid',
    email: '',
    password: '',
    requestJson: async () => ({ status: 200, body: { accessToken: 'x' } }),
  });
  ok('login_without_credentials_blocked', loginMissing.status === 'BLOCKED');
  const loginNoToken = await loginStandard({
    baseUrl: 'https://example.invalid',
    email: 'bar@x.y',
    password: 'secret',
    requestJson: async () => ({ status: 200, body: { ok: true } }),
  });
  ok('login_http_200_without_token_fail', loginNoToken.ok === false);

  // 429: reintenta de forma limitada y no aprueba si se agota.
  let calls = 0;
  const fetch429 = async () => {
    calls += 1;
    return {
      status: 429,
      ok: false,
      headers: { get: () => '0' },
      text: async () => '{"error":"rate"}',
    };
  };
  const exhausted = await requestJson({
    url: 'https://example.invalid/x',
    fetchImpl: fetch429,
    sleep: async () => {},
    max429Retries: 2,
  });
  ok('retry_429_limited', calls === 3 && exhausted.exhausted429 === true);

  let recoveredCalls = 0;
  const fetchRecover = async () => {
    recoveredCalls += 1;
    if (recoveredCalls < 2) {
      return {
        status: 429,
        ok: false,
        headers: { get: () => '0' },
        text: async () => '',
      };
    }
    return {
      status: 200,
      ok: true,
      headers: { get: () => null },
      text: async () => '{"planTier":"advanced"}',
    };
  };
  const recovered = await requestJson({
    url: 'https://example.invalid/y',
    fetchImpl: fetchRecover,
    sleep: async () => {},
  });
  ok('retry_429_then_body', recovered.status === 200 && recovered.body.planTier === 'advanced');

  // Cleanup: solo runId exacto; histórico protegido; override prohibido.
  const plan = planSelectiveCleanup({
    runId: 'e916abc1',
    resources: [
      { id: 'cus_1', runId: 'e916abc1' },
      { id: 'cus_hist', runId: 'other99' },
      { id: 'cus_none' },
    ],
  });
  ok('cleanup_exact_run_only', plan.selected.length === 1 && plan.selected[0].id === 'cus_1');
  ok('cleanup_protects_foreign', plan.refusedHistorical === 2);
  const recon = reconcileRunRo({
    runId: 'e916abc1',
    manifestResources: [{ id: 'cus_1', runId: 'e916abc1' }],
    observedResources: [{ id: 'cus_1', runId: 'e916abc1', deleted: false }],
  });
  ok('reconcile_detects_leftover', recon.clean === false && recon.leftovers.length === 1);
  ok(
    'cleanup_not_authorized_by_default',
    assertCleanupAuthorized({}).reason === 'CLEANUP_NOT_AUTHORIZED',
  );
  ok(
    'cleanup_rejects_hard_delete_override',
    assertCleanupAuthorized({
      DRINKQUEST_IT_E9_16_CLEANUP: '1',
      BAR_HARD_DELETE_ALLOW_STRIPE_LINKED: '1',
    }).reason === 'HARD_DELETE_OVERRIDE_FORBIDDEN',
  );

  // Eliminación BAR: invariantes presentes en src/, sin modificarlo.
  const review = reviewBarDeletionSafety(path.resolve(__dirname, '..'));
  ok('deletion_review_invariants', review.ok === true);
  ok(
    'deletion_review_reports_pg_residual',
    review.residualRisks.some((r) => r.id === 'stripe-cancel-inside-db-transaction'),
  );

  // Orquestador: execute no autorizado; resume no repite PASS; sync-smoke independiente.
  ok('execute_default_blocked', assertExecuteAuthorized({}).ok === false);
  const orchSrc = fs.readFileSync(path.join(__dirname, 'fase6-3-7e9-16-orchestrator.mjs'), 'utf8');
  ok('sync_smoke_independent', assertSyncSmokeIndependent(orchSrc).ok === true);
  ok(
    'live_requirements_include_otp_mailbox',
    liveExecutionRequirements().some((line) => line.includes('OTP_MAILBOX')),
  );

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e916-'));
  const first = await runOfflineOrchestrator({
    runId: 'e916offline1',
    root: tmp,
    resume: false,
    env: {},
  });
  ok('offline_orchestrator_no_fail', first.fail === 0);
  ok('offline_orchestrator_blocks_otp_and_auth', first.blocked >= 2);
  const evidenceDir = path.join(tmp, 'e916offline1', 'evidence');
  ok('evidence_written', fs.existsSync(path.join(evidenceDir, 'bar-deletion-safety.json')));

  const before = fs.readFileSync(path.join(evidenceDir, 'entitlements-legend-paid_active.json'), 'utf8');
  const second = await runOfflineOrchestrator({
    runId: 'e916offline1',
    root: tmp,
    resume: true,
    env: {},
  });
  const after = fs.readFileSync(path.join(evidenceDir, 'entitlements-legend-paid_active.json'), 'utf8');
  ok('resume_keeps_approved_evidence', before === after && second.fail === 0);
  ok(
    'stripe_linked_deletion_case_present',
    fs.existsSync(path.join(evidenceDir, 'bar-deletion-stripe-linked.json')),
  );

  process.stdout.write(`E9_16_OFFLINE_TESTS_PASSED=${passed}\n`);
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

#!/usr/bin/env node
/**
 * Preparación E.9 Stripe Test Mode (Sandbox). Offline por defecto.
 * No crea precios, no genera eventos y no muta recursos históricos.
 */
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const PROD_API_HOST = 'drinkquest-api.onrender.com';
export const IT_API_HOSTS = Object.freeze([
  'drinkquest-api-integration-test-01.onrender.com',
  'drinkquest-api-integration-test-02.onrender.com',
]);
export const IT01_WEBHOOK_URL =
  'https://drinkquest-api-integration-test-01.onrender.com/api/v1/webhooks/stripe';
export const PROD_WEBHOOK_URL =
  'https://drinkquest-api.onrender.com/api/v1/webhooks/stripe';

export const FIXTURE_EMAIL_DOMAIN = 'it.drinkquest.invalid';
export const FIXTURE_PREFIX = 'e9.';
export const FIXTURE_METADATA_RUN_KEY = 'dq_e9_run_id';
export const FIXTURE_METADATA_SLOT_KEY = 'dq_e9_slot';

/** Price IDs transcritos del Sandbox DrinkQuest (validar por API antes de usar). */
export const EXPECTED_PRICES = Object.freeze({
  EXPLORER: {
    id: 'price_1TpzXk3bZf7cqrTscPlvWVTe',
    unitAmountMxn: 499,
    unitAmountCentavos: 49900,
    nicknameHint: 'Explorer',
  },
  INTERMEDIATE: {
    id: 'price_1TpzaG3bZf7cqrTs0KmSStHJ',
    unitAmountMxn: 1000,
    unitAmountCentavos: 100000,
    nicknameHint: 'Mixologist',
  },
  LEGEND: {
    id: 'price_1Tpzbi3bZf7cqrTswAMvRjjW',
    unitAmountMxn: 1500,
    unitAmountCentavos: 150000,
    nicknameHint: 'Legend',
  },
});

export const E9_WEBHOOK_NAME = 'DrinkQuest Integration E9';
export const E9_WEBHOOK_API_VERSION = '2026-06-24.dahlia';

/** Account ID exacto Sandbox DrinkQuest (Dashboard; no secreto). */
export const AUTHORIZED_STRIPE_ACCOUNT_ID = 'acct_1Tpypj3bZf7cqrTs';
/** Fingerprint sha256(accountId).slice(0,12) validado E.9.2. */
export const AUTHORIZED_STRIPE_ACCOUNT_FP = 'd2cc505bf840';
/** Webhook Endpoint ID exacto E9 (Dashboard; no secreto). */
export const AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID = 'we_1UnKJO3bZf7cqrTsyCD5SQdC';

/** Eventos obligatorios — 8 configurados en Dashboard (E.9.5). */
export const E9_WEBHOOK_EVENTS_REQUIRED = Object.freeze([
  'checkout.session.completed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'customer.subscription.pending_update_applied',
  'customer.subscription.pending_update_expired',
  'invoice.paid',
  'invoice.payment_failed',
]);

/** Eventos opcionales (trial + schedules). No configurados aún. */
export const E9_WEBHOOK_EVENTS_OPTIONAL = Object.freeze([
  'customer.subscription.trial_will_end',
  'subscription_schedule.created',
  'subscription_schedule.updated',
  'subscription_schedule.completed',
  'subscription_schedule.canceled',
  'subscription_schedule.released',
]);

/** Compat: lista = required (8). */
export const E9_WEBHOOK_EVENTS = E9_WEBHOOK_EVENTS_REQUIRED;

/** Gap Dashboard cerrado en E.9.5 (8 eventos). Opcionales siguen fuera. */
export const E9_WEBHOOK_EVENT_GAP = Object.freeze([]);

export const AUTHORIZED_SHA_IT01 = 'e294a4d6d3d36ea701177827579c6195ca43e3fa';
export const AUTHORIZED_SHA_IT02 = '5fd345f7a9ca824104ff528b72a5535d0086dea9';

/**
 * Matriz live E.9.3 agrupada (A–I). execute bloqueado hasta autorización.
 * Test Clocks: preferidos para trial/renovación/gracia; expiración interna gracia
 * se valida con reloj DrinkQuest (no solo avanzar clock Stripe).
 */
export const E9_CASES = Object.freeze([
  // A — Identidad, credenciales, precios, aislamiento
  { id: 'E9-A01', group: 'A', case: 'test_key_and_account_isolation' },
  { id: 'E9-A02', group: 'A', case: 'prices_active_monthly_mxn_amounts' },
  { id: 'E9-A03', group: 'A', case: 'webhook_e9_disabled_events_and_api_version' },
  { id: 'E9-A04', group: 'A', case: 'prod_sandbox_webhook_disabled_before_events' },
  { id: 'E9-A05', group: 'A', case: 'account_pin_exact_id_when_supplied' },
  { id: 'E9-A06', group: 'A', case: 'postgres_redis_it_isolation' },
  // B / T — Trial TRIAL-01..07 (E.9.4)
  { id: 'E9-T01', group: 'T', case: 'eligible_business_starts_trial_with_valid_pm' },
  { id: 'E9-T02', group: 'T', case: 'no_initial_subscription_charge' },
  { id: 'E9-T03', group: 'T', case: 'benefits_per_explorer_mixologist_legend' },
  { id: 'E9-T04', group: 'T', case: 'abandoned_checkout_does_not_consume_eligibility' },
  { id: 'E9-T05', group: 'T', case: 'second_trial_unauthorized_rejected' },
  { id: 'E9-T06', group: 'T', case: 'concurrent_attempts_single_trial' },
  { id: 'E9-T07', group: 'T', case: 'admin_exception_single_use' },
  { id: 'E9-T08', group: 'T', case: 'bar_cannot_grant_exception' },
  { id: 'E9-T09', group: 'T', case: 'plan_change_during_trial_no_charge_keeps_trial_end' },
  { id: 'E9-T10', group: 'T', case: 'cancel_during_trial_no_renewal_charge' },
  { id: 'E9-T11', group: 'T', case: 'trial_end_first_payment_success' },
  { id: 'E9-T12', group: 'T', case: 'first_payment_rejected_suspend_no_grace' },
  { id: 'E9-T13', group: 'T', case: 'recover_after_first_payment_regularized' },
  { id: 'E9-T14', group: 'T', case: 'later_renewal_failure_seven_day_sticky_grace' },
  { id: 'E9-T15', group: 'T', case: 'grace_expiry_and_recovery' },
  { id: 'E9-B01', group: 'B', case: 'trial_parametrized_fixture_not_prod_enabled' },
  { id: 'E9-B06', group: 'B', case: 'checkout_successful_payment' },
  // C — Upgrade
  { id: 'E9-C01', group: 'C', case: 'upgrade_in_place_always_invoice_pending_if_incomplete' },
  { id: 'E9-C02', group: 'C', case: 'upgrade_proration_amount_from_stripe' },
  { id: 'E9-C03', group: 'C', case: 'upgrade_rejected_keeps_prior_plan' },
  { id: 'E9-C04', group: 'C', case: 'upgrade_sca_pending_update' },
  // D — Downgrade
  { id: 'E9-D01', group: 'D', case: 'downgrade_scheduled_next_renewal' },
  { id: 'E9-D02', group: 'D', case: 'downgrade_benefits_until_period_end' },
  { id: 'E9-D03', group: 'D', case: 'downgrade_conflicts_with_cancel_upgrade_delete' },
  // E — Cancelación / eliminación BAR
  { id: 'E9-E01', group: 'E', case: 'voluntary_cancel_at_period_end' },
  { id: 'E9-E02', group: 'E', case: 'bar_delete_cancels_renewals_no_refund' },
  { id: 'E9-E03', group: 'E', case: 'closed_bar_webhook_no_reactivation' },
  // F — Gracia 7 días
  { id: 'E9-F01', group: 'F', case: 'renewal_failure_starts_sticky_grace' },
  { id: 'E9-F02', group: 'F', case: 'grace_no_reset_on_duplicate_webhooks' },
  { id: 'E9-F03', group: 'F', case: 'grace_expiry_suspends_benefits_app_clock' },
  { id: 'E9-F04', group: 'F', case: 'grace_recovery_on_invoice_paid' },
  // G — Idempotencia / ownership
  { id: 'E9-G01', group: 'G', case: 'duplicate_subscription_prevention' },
  { id: 'E9-G02', group: 'G', case: 'concurrency_and_idempotency' },
  { id: 'E9-G03', group: 'G', case: 'ownership_validation' },
  // H — Webhooks
  { id: 'E9-H01', group: 'H', case: 'webhook_signature_validation' },
  { id: 'E9-H02', group: 'H', case: 'event_id_dedup_persistent' },
  { id: 'E9-H03', group: 'H', case: 'out_of_order_and_reconciliation' },
  // I — Limpieza
  { id: 'E9-I01', group: 'I', case: 'cleanup_fixtures_only_restore' },
  // Legacy aliases (compat runners previos)
  { id: 'E9-01', group: 'A', case: 'test_key_and_account_isolation' },
  { id: 'E9-CLEAN', group: 'I', case: 'cleanup_and_restore' },
]);

export const COMMERCIAL_DECISIONS_APPROVED = Object.freeze([
  {
    id: 'DEC-01 / TRIAL-01..07',
    topic: 'trial 30d + PM + elegibilidad + excepciones admin',
    status: 'approved',
    note: 'BAR_TRIAL_DAYS=30; BAR_TRIAL_ENABLED default false (no prod); reserva TTL; googlePlaceId|barId hash.',
  },
  {
    id: 'DEC-02',
    topic: 'upgrade prorrateo inmediato',
    status: 'approved',
    note: 'always_invoice + pending_if_incomplete; beneficios tras pago.',
  },
  {
    id: 'DEC-03',
    topic: 'downgrade siguiente renovación',
    status: 'approved',
    note: 'Subscription Schedules; sin créditos inmediatos.',
  },
  {
    id: 'DEC-04',
    topic: 'cancelación voluntaria fin de periodo',
    status: 'approved',
    note: 'cancel_at_period_end=true.',
  },
  {
    id: 'DEC-05',
    topic: 'upgrade rechazado conserva plan',
    status: 'approved',
    note: 'pending_update / incomplete no aplica plan superior.',
  },
  {
    id: 'DEC-06',
    topic: 'gracia 7 días renovación pagada',
    status: 'approved',
    note: 'Sticky graceStartedAt; suspensión al vencer reloj app.',
  },
  {
    id: 'DEC-07',
    topic: 'eliminación BAR cancela renovaciones',
    status: 'approved',
    note: 'subscriptions.cancel inmediato si STRIPE_CANCEL_ENABLED; sin refund.',
  },
  {
    id: 'DEC-08',
    topic: 'reembolsos manuales',
    status: 'approved',
    note: 'Sin Refunds Write.',
  },
  {
    id: 'DEC-09',
    topic: 'IVA',
    status: 'open_pending_accountant',
    note: 'No modificar precios ni tax behavior.',
  },
]);

/** @deprecated usar COMMERCIAL_DECISIONS_APPROVED */
export const COMMERCIAL_DECISIONS_OPEN = COMMERCIAL_DECISIONS_APPROVED;

export const E9_PERMISSIONS_MATRIX = Object.freeze([
  { resource: 'Accounts', ops: ['Read'], required: true, note: 'credentials-check + pin' },
  { resource: 'Products', ops: ['Read'], required: true, note: 'via price.product' },
  { resource: 'Prices', ops: ['Read'], required: true, note: 'montos MXN' },
  { resource: 'Webhook Endpoints', ops: ['Read'], required: true, note: 'no Write desde Cursor' },
  { resource: 'Customers', ops: ['Read', 'Write'], required: 'execute', note: 'solo fixtures e9' },
  { resource: 'Checkout Sessions', ops: ['Write'], required: 'execute', note: 'alta B' },
  { resource: 'Subscriptions', ops: ['Read', 'Write'], required: 'execute', note: 'upgrade/cancel' },
  {
    resource: 'Subscription Schedules',
    ops: ['Read', 'Write'],
    required: 'execute',
    note: 'DEC-03 downgrade',
  },
  { resource: 'Invoices', ops: ['Read'], required: 'execute', note: 'prorrateo / gracia' },
  { resource: 'Payment Methods', ops: ['Read', 'Write'], required: 'execute', note: 'fixtures PM' },
  { resource: 'Events', ops: ['Read'], required: 'optional', note: 'reconciliación' },
  {
    resource: 'Test Clocks',
    ops: ['Read', 'Write'],
    required: 'execute',
    note: 'E.9.6: fixtures trial/renovación/downgrade/cancel; Dashboard → Test helpers → Test clocks',
  },
  { resource: 'Refunds', ops: ['Write'], required: false, note: 'DEC-08 prohibido' },
  { resource: 'Products/Prices', ops: ['Write'], required: false, note: 'históricos protegidos' },
]);

/** Permiso Stripe exacto a conceder en rk_test_ (Dashboard Restricted key). */
export const E9_TEST_CLOCKS_PERMISSION = Object.freeze({
  resource: 'Test Clocks',
  ops: ['Read', 'Write'],
  dashboardPath: 'Developers → API keys → Restricted key → Test helpers → Test clocks',
  redundantForbidden: ['Refunds Write', 'Products Write', 'Prices Write', 'Webhook Endpoints Write'],
});

/**
 * Casos consolidados A–I / T1–T15 para ejecución agrupada.
 * clock=stripe → Test Clock; clock=app → DRINKQUEST_IT_CLOCK_*; interactive=Checkout UI.
 */
export const E9_GROUPED_SCENARIOS = Object.freeze([
  {
    id: 'G-A',
    covers: ['E9-A01', 'E9-A02', 'E9-A03', 'E9-A04', 'E9-A05', 'E9-A06'],
    mode: 'read',
    clock: 'none',
    note: 'identidad, precios, webhook disabled, aislamiento',
  },
  {
    id: 'G-T-CLOCK',
    covers: ['E9-T01', 'E9-T02', 'E9-T03', 'E9-T09', 'E9-T10', 'E9-T11', 'E9-T12', 'E9-T13', 'E9-B01'],
    mode: 'subscription_api',
    clock: 'stripe',
    note: 'trial 30d + primer cobro ok/fail + recover vía Test Clock (no Checkout)',
  },
  {
    id: 'G-T-APP',
    covers: ['E9-T14', 'E9-T15', 'E9-F01', 'E9-F02', 'E9-F03', 'E9-F04'],
    mode: 'subscription_api',
    clock: 'app',
    note: 'gracia 7d sticky con reloj DrinkQuest IT (offset)',
  },
  {
    id: 'G-T-INTERACTIVE',
    covers: ['E9-T04', 'E9-T05', 'E9-T06', 'E9-T07', 'E9-T08', 'E9-B06'],
    mode: 'interactive',
    clock: 'none',
    note: 'Checkout real / concurrencia / admin exception — intervención manual',
  },
  {
    id: 'G-C',
    covers: ['E9-C01', 'E9-C02', 'E9-C03', 'E9-C04'],
    mode: 'subscription_api',
    clock: 'stripe',
    note: 'upgrade; C04 SCA puede ser interactive',
  },
  {
    id: 'G-D',
    covers: ['E9-D01', 'E9-D02', 'E9-D03'],
    mode: 'subscription_api',
    clock: 'stripe',
    note: 'downgrade schedule + period end',
  },
  {
    id: 'G-E',
    covers: ['E9-E01', 'E9-E02', 'E9-E03'],
    mode: 'subscription_api',
    clock: 'stripe',
    note: 'cancel period end + bar delete cancel',
  },
  {
    id: 'G-G',
    covers: ['E9-G01', 'E9-G02', 'E9-G03'],
    mode: 'app_api',
    clock: 'none',
    note: 'idempotencia / ownership vía IT-01',
  },
  {
    id: 'G-H',
    covers: ['E9-H01', 'E9-H02', 'E9-H03'],
    mode: 'webhook',
    clock: 'none',
    note: 'firma + dedup (fixtures previos)',
  },
  {
    id: 'G-I',
    covers: ['E9-I01', 'E9-CLEAN'],
    mode: 'cleanup',
    clock: 'none',
    note: 'cleanup manifiesto + Test Clocks del run',
  },
]);

function info(msg) {
  console.log(`[e9-stripe-prep] ${msg}`);
}

export function assertItApiHost(host) {
  const value = String(host || '').trim().toLowerCase();
  if (value === PROD_API_HOST || value === 'drinkquest-api.onrender.com') {
    throw new Error('prod_api_rejected');
  }
  if (!IT_API_HOSTS.includes(value)) throw new Error('api_host_rejected');
  return value;
}

/**
 * Claves de integración E.9:
 * - Permitidas: sk_test_ (secret) y rk_test_ (restricted, mínimo privilegio).
 * - Rechazadas: sk_live_, rk_live_, pk_test_, pk_live_ y cualquier otro prefijo.
 * @returns {'SECRET_TEST'|'RESTRICTED_TEST'}
 */
export function classifyStripeIntegrationKey(key) {
  const value = String(key || '').trim();
  if (!value) throw new Error('stripe_secret_absent');
  if (value.startsWith('sk_live_') || value.startsWith('rk_live_')) {
    throw new Error('stripe_live_key_blocked');
  }
  if (value.startsWith('pk_test_') || value.startsWith('pk_live_')) {
    throw new Error('stripe_publishable_key_blocked');
  }
  if (value.startsWith('sk_test_')) {
    if (value.length < 20) throw new Error('stripe_secret_too_short');
    return 'SECRET_TEST';
  }
  if (value.startsWith('rk_test_')) {
    if (value.length < 20) throw new Error('stripe_restricted_key_too_short');
    return 'RESTRICTED_TEST';
  }
  throw new Error('stripe_key_format_unauthorized');
}

export function assertStripeTestSecretKey(key) {
  classifyStripeIntegrationKey(key);
  return true;
}

export function assertWebhookSecretShape(secret) {
  const value = String(secret || '').trim();
  if (!value) throw new Error('stripe_webhook_secret_absent');
  if (!value.startsWith('whsec_')) throw new Error('stripe_webhook_secret_shape');
  if (value.length < 16) throw new Error('stripe_webhook_secret_too_short');
  return true;
}

export function assertExpectedPriceId(plan, priceId) {
  const expected = EXPECTED_PRICES[plan];
  if (!expected) throw new Error('plan_unknown');
  if (String(priceId || '').trim() !== expected.id) {
    throw new Error(`price_id_mismatch plan=${plan}`);
  }
  return expected;
}

export function isFixtureEmail(email) {
  return /^e9\.[a-z0-9-]+\.[a-z0-9-]+@it\.drinkquest\.invalid$/.test(String(email || ''));
}

export function buildFixtureEmail(runId, slot) {
  const email = `${FIXTURE_PREFIX}${runId}.${slot}@${FIXTURE_EMAIL_DOMAIN}`;
  if (!isFixtureEmail(email)) throw new Error('fixture_email_invalid');
  return email;
}

export function canCleanupFixture(email) {
  return isFixtureEmail(email);
}

export function assertHistoricalResourceProtected(resource, runId) {
  const meta = resource?.metadata || {};
  const ownedRun = String(meta[FIXTURE_METADATA_RUN_KEY] || '').trim();
  if (!ownedRun || ownedRun !== String(runId || '').trim()) {
    throw new Error('historical_stripe_resource_protected');
  }
  return true;
}

export function assertLivemodeFalse(resource, label = 'resource') {
  if (resource && resource.livemode === true) {
    throw new Error(`livemode_true_blocked label=${label}`);
  }
  if (resource && typeof resource.livemode === 'boolean' && resource.livemode !== false) {
    throw new Error(`livemode_unexpected label=${label}`);
  }
  return true;
}

export function assertAuthorizedStripeAccountId(accountId) {
  const value = String(accountId || '').trim();
  if (value !== AUTHORIZED_STRIPE_ACCOUNT_ID) {
    throw new Error('stripe_account_id_pin_mismatch');
  }
  return true;
}

export function assertAuthorizedE9WebhookEndpointId(endpointId) {
  const value = String(endpointId || '').trim();
  if (value !== AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID) {
    throw new Error('e9_webhook_endpoint_id_pin_mismatch');
  }
  return true;
}

/** Fingerprint estable (sha256 hex 12) — sin secretos. */
export function accountIdFingerprint(accountId) {
  return createHash('sha256').update(String(accountId)).digest('hex').slice(0, 12);
}

export function assertExecuteNotAuthorized(env = process.env) {
  if (String(env.DRINKQUEST_IT_STRIPE_E9_EXECUTE || '') === '1') {
    throw new Error('execute_not_allowed_in_preparation');
  }
  return true;
}

export function assertMutationsNotAuthorized(env = process.env) {
  if (String(env.DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED || '') === '1') {
    throw new Error('mutate_not_allowed_in_preparation');
  }
  return true;
}

export function runOffline() {
  assertItApiHost(IT_API_HOSTS[0]);
  let prodRejected = false;
  try {
    assertItApiHost(PROD_API_HOST);
  } catch {
    prodRejected = true;
  }
  if (!prodRejected) throw new Error('prod_api_must_fail');

  if (classifyStripeIntegrationKey('sk_test_placeholder_offline_shape_check_xx') !== 'SECRET_TEST') {
    throw new Error('secret_test_key_type');
  }
  if (classifyStripeIntegrationKey('rk_test_placeholder_offline_shape_check_xx') !== 'RESTRICTED_TEST') {
    throw new Error('restricted_test_key_type');
  }
  for (const bad of [
    'sk_live_must_fail_xxxxxxxxxxxx',
    'rk_live_must_fail_xxxxxxxxxxxx',
    'pk_test_must_fail_xxxxxxxxxxxx',
    'pk_live_must_fail_xxxxxxxxxxxx',
    'ak_test_must_fail_xxxxxxxxxxxx',
  ]) {
    let blocked = false;
    try {
      classifyStripeIntegrationKey(bad);
    } catch {
      blocked = true;
    }
    if (!blocked) throw new Error(`key_must_fail prefix=${bad.slice(0, 8)}`);
  }
  info('key_allow=sk_test_,rk_test_');
  info('key_deny=sk_live_,rk_live_,pk_test_,pk_live_,other');

  for (const plan of Object.keys(EXPECTED_PRICES)) {
    assertExpectedPriceId(plan, EXPECTED_PRICES[plan].id);
  }

  const email = buildFixtureEmail('run1', 'bara');
  if (!canCleanupFixture(email)) throw new Error('fixture_cleanup_rejected');
  if (canCleanupFixture('owner@example.com')) throw new Error('foreign_cleanup_allowed');

  let histProtected = false;
  try {
    assertHistoricalResourceProtected({ metadata: {} }, 'run1');
  } catch {
    histProtected = true;
  }
  if (!histProtected) throw new Error('historical_must_be_protected');
  assertHistoricalResourceProtected(
    { metadata: { [FIXTURE_METADATA_RUN_KEY]: 'run1', [FIXTURE_METADATA_SLOT_KEY]: 'bara' } },
    'run1',
  );

  assertLivemodeFalse({ livemode: false }, 'sample');
  let liveResBlocked = false;
  try {
    assertLivemodeFalse({ livemode: true }, 'live_sample');
  } catch {
    liveResBlocked = true;
  }
  if (!liveResBlocked) throw new Error('livemode_true_must_fail');

  assertExecuteNotAuthorized({});
  assertMutationsNotAuthorized({});

  if (E9_WEBHOOK_EVENTS_REQUIRED.length !== 8) throw new Error('webhook_events_required_count');
  if (E9_WEBHOOK_EVENTS_OPTIONAL.length !== 6) throw new Error('webhook_events_optional_count');
  if (E9_WEBHOOK_EVENT_GAP.length !== 0) throw new Error('webhook_event_gap_must_be_empty');
  if (!E9_WEBHOOK_EVENTS_REQUIRED.includes('checkout.session.completed')) {
    throw new Error('webhook_events_missing_checkout');
  }
  if (!E9_WEBHOOK_EVENTS_REQUIRED.includes('customer.subscription.pending_update_expired')) {
    throw new Error('webhook_events_missing_pending_update');
  }
  if (IT01_WEBHOOK_URL.includes(PROD_API_HOST)) throw new Error('webhook_url_prod');
  if (E9_PERMISSIONS_MATRIX.some((r) => r.resource === 'Refunds' && r.required !== false)) {
    throw new Error('refunds_write_must_remain_forbidden');
  }
  const testClocks = E9_PERMISSIONS_MATRIX.find((r) => r.resource === 'Test Clocks');
  if (!testClocks || testClocks.required !== 'execute') {
    throw new Error('test_clocks_must_be_execute_scoped');
  }
  if (E9_GROUPED_SCENARIOS.length < 8) throw new Error('grouped_scenarios_incomplete');

  assertAuthorizedStripeAccountId(AUTHORIZED_STRIPE_ACCOUNT_ID);
  assertAuthorizedE9WebhookEndpointId(AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID);
  const fp = accountIdFingerprint(AUTHORIZED_STRIPE_ACCOUNT_ID);
  if (fp !== AUTHORIZED_STRIPE_ACCOUNT_FP) {
    throw new Error(`account_fp_mismatch got=${fp} expected=${AUTHORIZED_STRIPE_ACCOUNT_FP}`);
  }
  let badPinBlocked = false;
  try {
    assertAuthorizedStripeAccountId('acct_WRONG');
  } catch {
    badPinBlocked = true;
  }
  if (!badPinBlocked) throw new Error('account_pin_must_reject_mismatch');
  let badWeBlocked = false;
  try {
    assertAuthorizedE9WebhookEndpointId('we_WRONG');
  } catch {
    badWeBlocked = true;
  }
  if (!badWeBlocked) throw new Error('webhook_id_pin_must_reject_mismatch');

  info(`cases=${E9_CASES.map((c) => c.id).join(',')}`);
  info(`expected_prices=explorer,mixologist,legend`);
  info(`authorized_stripe_account_id=${AUTHORIZED_STRIPE_ACCOUNT_ID}`);
  info(`authorized_stripe_account_fp=${AUTHORIZED_STRIPE_ACCOUNT_FP}`);
  info(`authorized_e9_webhook_endpoint_id=${AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID}`);
  info(`webhook_name=${E9_WEBHOOK_NAME}`);
  info(`webhook_api_version=${E9_WEBHOOK_API_VERSION}`);
  info(`webhook_events_required_count=${E9_WEBHOOK_EVENTS_REQUIRED.length}`);
  info(`webhook_events_required=${E9_WEBHOOK_EVENTS_REQUIRED.join(',')}`);
  info(`webhook_events_optional=${E9_WEBHOOK_EVENTS_OPTIONAL.join(',')}`);
  info('webhook_event_gap=none');
  info(`commercial_decisions_approved=${COMMERCIAL_DECISIONS_APPROVED.length}`);
  info(`authorized_sha_it01=${AUTHORIZED_SHA_IT01}`);
  info(`authorized_sha_it02=${AUTHORIZED_SHA_IT02}`);
  info('test_clocks_implemented_in_runner=1');
  info(`test_clocks_permission=${E9_TEST_CLOCKS_PERMISSION.resource}:${E9_TEST_CLOCKS_PERMISSION.ops.join('+')}`);
  info(`grouped_scenarios=${E9_GROUPED_SCENARIOS.map((s) => s.id).join(',')}`);
  info('historical_resources_protected=1');
  info('prod_webhook_must_stay_disabled_before_events=1');
  info('e9_webhook_starts_disabled=1');
  info('execute_not_activated=1');
  info('OFFLINE_E9_STRIPE_PREP=PASS');
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  try {
    runOffline();
  } catch (err) {
    console.error(`[e9-stripe-prep] FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

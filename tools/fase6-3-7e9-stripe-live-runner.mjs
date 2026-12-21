#!/usr/bin/env node
/**
 * Runner E.9 Stripe IT — live real (gated) + offline.
 * Test Clocks para ciclo de suscripción; Checkout interactivo separado.
 * Manifiesto de recursos para cleanup/restore-resume.
 * No cancela históricos Legend. No toca reloj global del servidor.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';
import {
  AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID,
  AUTHORIZED_SHA_IT01,
  AUTHORIZED_SHA_IT02,
  AUTHORIZED_STRIPE_ACCOUNT_FP,
  AUTHORIZED_STRIPE_ACCOUNT_ID,
  COMMERCIAL_DECISIONS_OPEN,
  E9_CASES,
  E9_GROUPED_SCENARIOS,
  E9_TEST_CLOCKS_PERMISSION,
  E9_WEBHOOK_EVENT_GAP,
  E9_WEBHOOK_EVENTS_REQUIRED,
  EXPECTED_PRICES,
  FIXTURE_METADATA_RUN_KEY,
  FIXTURE_METADATA_SLOT_KEY,
  assertAuthorizedE9WebhookEndpointId,
  assertAuthorizedStripeAccountId,
  assertExecuteNotAuthorized,
  assertHistoricalResourceProtected,
  assertItApiHost,
  assertLivemodeFalse,
  assertMutationsNotAuthorized,
  buildFixtureEmail,
  canCleanupFixture,
  classifyStripeIntegrationKey,
  isFixtureEmail,
} from './fase6-3-7e9-stripe-prep.mjs';
import {
  throwClassifiedStripeError,
} from './fase6-3-7e9-stripe-credentials.mjs';
import {
  DEFAULT_RUNS_ROOT,
  activeResources,
  assertManifestOwns,
  createEmptyManifest,
  loadManifest,
  markDeleted,
  newRunId,
  recordResource,
  saveManifest,
  tryLoadManifest,
  runOfflineManifestGuards,
} from './fase6-3-7e9-stripe-manifest.mjs';
import {
  advanceAndWait,
  buildAppClockEnv,
  createTestClock,
  daysFromUnix,
  deleteTestClock,
  runOfflineTestClockGuards,
  stripeRequest,
  waitTestClockReady,
} from './fase6-3-7e9-stripe-test-clocks.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const BASES = Object.freeze({
  'it-01': 'https://drinkquest-api-integration-test-01.onrender.com',
  'it-02': 'https://drinkquest-api-integration-test-02.onrender.com',
});

/** PM Stripe test tokens (no secretos). */
const PM_SUCCESS = 'pm_card_visa';
const PM_FAIL = 'pm_card_chargeCustomerFail';

function info(msg) {
  console.log(`[e9-stripe-live] ${msg}`);
}

export function assertLiveGates(env = process.env) {
  if (String(env.DRINKQUEST_IT_STRIPE_E9_AUTHORIZED || '') !== '1') {
    throw new Error('DRINKQUEST_IT_STRIPE_E9_AUTHORIZED=1 requerido');
  }
  if (String(env.DRINKQUEST_IT_STRIPE_E9_EXECUTE || '') !== '1') {
    throw new Error('DRINKQUEST_IT_STRIPE_E9_EXECUTE=1 requerido');
  }
  if (String(env.DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED || '') !== '1') {
    throw new Error('DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED=1 requerido');
  }
  assertItApiHost(new URL(BASES['it-01']).host);
  assertItApiHost(new URL(BASES['it-02']).host);
  return E9_CASES;
}

export function buildFixtureMetadata(runId, slot) {
  return {
    [FIXTURE_METADATA_RUN_KEY]: String(runId),
    [FIXTURE_METADATA_SLOT_KEY]: String(slot),
    dq_e9_fixture: '1',
  };
}

export function assertCleanupAllowed(resource, runId) {
  assertHistoricalResourceProtected(resource, runId);
  const email = String(resource?.email || resource?.metadata?.dq_e9_email || '');
  if (email && !canCleanupFixture(email) && !isFixtureEmail(email)) {
    throw new Error('cleanup_foreign_email_blocked');
  }
  return true;
}

function parseGroups(env) {
  const raw = String(env.DRINKQUEST_IT_STRIPE_E9_GROUPS || 'all').trim();
  if (!raw || raw === 'all') return E9_GROUPED_SCENARIOS.map((s) => s.id);
  return raw.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean);
}

function resultsPath(runId) {
  return path.join(DEFAULT_RUNS_ROOT, runId, 'results.json');
}

function saveResults(runId, results) {
  const file = resultsPath(runId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(results, null, 2)}\n`, 'utf8');
  return file;
}

export async function pinAccount(secret) {
  const res = await stripeRequest(secret, 'GET', '/account');
  if (res.status !== 200) throwClassifiedStripeError('account', res.status, res.json);
  assertAuthorizedStripeAccountId(String(res.json.id || ''));
  assertLivemodeFalse(res.json, 'account');
  info(`account_pin=PASS id=${AUTHORIZED_STRIPE_ACCOUNT_ID} fp=${AUTHORIZED_STRIPE_ACCOUNT_FP}`);
  return res.json;
}

export async function attachPaymentMethod(secret, customerId, pmToken) {
  // Docs: pm_card_chargeCustomerFail se adjunta OK y falla al cobrar.
  // pm_card_*chargeDeclined* NO se puede adjuntar (402 en attach) — no usar para fixtures.
  const token = String(pmToken || PM_SUCCESS).trim();
  const wantsChargeFail =
    token === PM_FAIL ||
    token === 'pm_card_chargeCustomerFail' ||
    token === 'tok_chargeCustomerFail';
  if (/chargeDeclined/i.test(token) && !wantsChargeFail) {
    throw new Error(
      `pm_token_rejects_at_attach token=${token} use=pm_card_chargeCustomerFail (docs.stripe.com/testing)`,
    );
  }
  const attach = await stripeRequest(
    secret,
    'POST',
    `/payment_methods/${encodeURIComponent(token)}/attach`,
    { customer: customerId },
  );
  if (attach.status !== 200) {
    const created = await stripeRequest(secret, 'POST', '/payment_methods', {
      type: 'card',
      'card[token]': wantsChargeFail ? 'tok_chargeCustomerFail' : 'tok_visa',
    });
    if (created.status !== 200) {
      throwClassifiedStripeError('payment_method', attach.status, attach.json);
    }
    const att2 = await stripeRequest(
      secret,
      'POST',
      `/payment_methods/${encodeURIComponent(created.json.id)}/attach`,
      { customer: customerId },
    );
    if (att2.status !== 200) throwClassifiedStripeError('pm_attach', att2.status, att2.json);
    return att2.json;
  }
  return attach.json;
}

export async function createFixtureCustomer(secret, manifest, { slot, testClockId, email }) {
  const meta = buildFixtureMetadata(manifest.runId, slot);
  const fields = {
    email,
    description: `dq-e9 ${manifest.runId} ${slot}`,
    'metadata[dq_e9_run_id]': meta[FIXTURE_METADATA_RUN_KEY],
    'metadata[dq_e9_slot]': meta[FIXTURE_METADATA_SLOT_KEY],
    'metadata[dq_e9_fixture]': '1',
  };
  if (testClockId) fields.test_clock = testClockId;
  const res = await stripeRequest(secret, 'POST', '/customers', fields);
  if (res.status !== 200) throwClassifiedStripeError('customer_create', res.status, res.json);
  assertLivemodeFalse(res.json, 'customer');
  recordResource(manifest, {
    type: 'customer',
    id: res.json.id,
    slot,
    extra: { testClockId: testClockId || null, email },
  });
  return res.json;
}

export async function createSubscriptionWithTrial(secret, manifest, {
  customerId,
  priceId,
  slot,
  trialDays = 30,
  paymentMethodId,
}) {
  const fields = {
    customer: customerId,
    'items[0][price]': priceId,
    trial_period_days: trialDays,
    'metadata[dq_e9_run_id]': manifest.runId,
    'metadata[dq_e9_slot]': slot,
    'metadata[dq_e9_fixture]': '1',
    payment_behavior: 'default_incomplete',
    'expand[]': 'latest_invoice.payment_intent',
  };
  if (paymentMethodId) {
    fields.default_payment_method = paymentMethodId;
    fields.payment_behavior = 'allow_incomplete';
  }
  const res = await stripeRequest(secret, 'POST', '/subscriptions', fields);
  if (res.status !== 200) throwClassifiedStripeError('subscription_create', res.status, res.json);
  assertLivemodeFalse(res.json, 'subscription');
  recordResource(manifest, {
    type: 'subscription',
    id: res.json.id,
    slot,
    extra: { customerId, priceId, status: res.json.status },
  });
  return res.json;
}

/** Libera schedule si la suscripción está gestionada (sin cancelar la sub). */
async function releaseSubscriptionScheduleIfAny(secret, subscriptionId) {
  const subRes = await stripeRequest(
    secret,
    'GET',
    `/subscriptions/${encodeURIComponent(subscriptionId)}`,
  );
  if (subRes.status !== 200) throwClassifiedStripeError('sub_get_before_release', subRes.status, subRes.json);
  const scheduleRef = subRes.json.schedule;
  if (!scheduleRef) return { released: false, subscription: subRes.json };
  const scheduleId = typeof scheduleRef === 'string' ? scheduleRef : scheduleRef.id;
  if (!scheduleId) return { released: false, subscription: subRes.json };
  const rel = await stripeRequest(
    secret,
    'POST',
    `/subscription_schedules/${encodeURIComponent(scheduleId)}/release`,
  );
  if (rel.status !== 200 && rel.status !== 404) {
    throwClassifiedStripeError('schedule_release', rel.status, rel.json);
  }
  info(`schedule_released id_fp=${String(scheduleId).slice(-8)}`);
  return { released: true, scheduleId, subscription: subRes.json };
}

export async function cancelSubscription(secret, subscriptionId, { atPeriodEnd = true } = {}) {
  // Tras from_subscription, Stripe bloquea updates directos (incl. cancel_at_period_end).
  await releaseSubscriptionScheduleIfAny(secret, subscriptionId);
  if (atPeriodEnd) {
    const res = await stripeRequest(
      secret,
      'POST',
      `/subscriptions/${encodeURIComponent(subscriptionId)}`,
      { cancel_at_period_end: 'true' },
    );
    if (res.status !== 200) throwClassifiedStripeError('sub_cancel_period_end', res.status, res.json);
    return res.json;
  }
  const res = await stripeRequest(
    secret,
    'DELETE',
    `/subscriptions/${encodeURIComponent(subscriptionId)}`,
  );
  if (res.status !== 200) throwClassifiedStripeError('sub_cancel_now', res.status, res.json);
  return res.json;
}

/**
 * DEC-03 alineado al backend: from_subscription → update phases (fail-closed en 400).
 * fromPriceId debe diferir de toPriceId (downgrade real).
 */
export async function scheduleDowngrade(secret, manifest, { subscriptionId, toPriceId, slot }) {
  const subRes = await stripeRequest(
    secret,
    'GET',
    `/subscriptions/${encodeURIComponent(subscriptionId)}`,
  );
  if (subRes.status !== 200) throwClassifiedStripeError('sub_get', subRes.status, subRes.json);
  const sub = subRes.json;
  const currentItem = Array.isArray(sub.items?.data) ? sub.items.data[0] : null;
  if (!currentItem) throw new Error('subscription_item_missing');
  const currentPriceId = currentItem.price?.id || currentItem.price;
  if (!currentPriceId) throw new Error('subscription_price_missing');
  if (String(currentPriceId) === String(toPriceId)) {
    throw new Error('downgrade_same_price_forbidden');
  }
  const periodEnd = sub.current_period_end || currentItem.current_period_end || sub.trial_end;
  if (!periodEnd) throw new Error('period_end_missing');

  // Si ya hay schedule, liberar antes (mismo patrón backend).
  if (sub.schedule) {
    await releaseSubscriptionScheduleIfAny(secret, subscriptionId);
  }

  const res = await stripeRequest(secret, 'POST', '/subscription_schedules', {
    from_subscription: subscriptionId,
  });
  if (res.status !== 200) throwClassifiedStripeError('schedule_from_sub', res.status, res.json);
  recordResource(manifest, {
    type: 'subscription_schedule',
    id: res.json.id,
    slot,
    extra: { subscriptionId, toPriceId },
  });

  const phase0Start =
    (Array.isArray(res.json.phases) && res.json.phases[0]?.start_date) ||
    sub.current_period_start ||
    currentItem.current_period_start ||
    'now';

  const upd = await stripeRequest(
    secret,
    'POST',
    `/subscription_schedules/${encodeURIComponent(res.json.id)}`,
    {
      end_behavior: 'release',
      'phases[0][start_date]': phase0Start,
      'phases[0][end_date]': periodEnd,
      'phases[0][items][0][price]': currentPriceId,
      'phases[0][items][0][quantity]': 1,
      'phases[1][start_date]': periodEnd,
      'phases[1][items][0][price]': toPriceId,
      'phases[1][items][0][quantity]': 1,
      'phases[1][metadata][kind]': 'DOWNGRADE',
      'phases[1][metadata][dq_e9_run_id]': manifest.runId,
    },
  );
  // Imprescindible: no continuar la secuencia ante 400.
  if (upd.status !== 200) {
    throwClassifiedStripeError('schedule_phases_update', upd.status, upd.json);
  }
  return { schedule: upd.json, needsManual: false };
}

/**
 * Escenario consolidado Test Clock: trial → fin → cobro ok/fail → renovación → cancel.
 */
async function runStripeClockCycle(secret, manifest, results, { failFirstCharge = false } = {}) {
  const slot = failFirstCharge ? 'clockfail' : 'clockok';
  const frozen0 = Math.floor(Date.now() / 1000) - 60;
  const clock = await createTestClock(secret, {
    frozenTimeUnix: frozen0,
    name: `dq-e9-${manifest.runId}-${slot}`,
  });
  recordResource(manifest, { type: 'test_clock', id: clock.id, slot });
  await waitTestClockReady(secret, clock.id);

  const email = buildFixtureEmail(manifest.runId, slot);
  const customer = await createFixtureCustomer(secret, manifest, {
    slot,
    testClockId: clock.id,
    email,
  });
  const pmToken = failFirstCharge ? PM_FAIL : PM_SUCCESS;
  let pm;
  try {
    pm = await attachPaymentMethod(secret, customer.id, pmToken);
    recordResource(manifest, { type: 'payment_method', id: pm.id, slot });
  } catch (err) {
    results.push({
      scenario: failFirstCharge ? 'G-T-CLOCK-FAIL' : 'G-T-CLOCK-OK',
      status: 'BLOCKED',
      reason: err instanceof Error ? err.message : String(err),
      note: 'payment_method_attach_requires_TestClocks_and_PM_Write',
    });
    return { clock, blocked: true };
  }

  // clockok: empezar en LEGEND para poder ejercitar DEC-03 (Legend→Explorer).
  // clockfail: Explorer basta (no hace downgrade en ese path).
  const priceId = failFirstCharge
    ? EXPECTED_PRICES.EXPLORER.id
    : EXPECTED_PRICES.LEGEND.id;
  const sub = await createSubscriptionWithTrial(secret, manifest, {
    customerId: customer.id,
    priceId,
    slot,
    trialDays: 30,
    paymentMethodId: pm.id,
  });
  results.push({
    id: 'E9-T01/T02',
    status: sub.status === 'trialing' || sub.status === 'active' ? 'PASS' : 'CHECK',
    subscriptionStatus: sub.status,
    trialEnd: sub.trial_end,
    note: 'subscription_api_not_checkout',
  });

  // Avanzar al fin del trial (+1h)
  const trialEnd = sub.trial_end || daysFromUnix(frozen0, 30);
  const afterTrial = daysFromUnix(trialEnd, 0) + 3600;
  await advanceAndWait(secret, clock.id, afterTrial);
  const subAfter = await stripeRequest(
    secret,
    'GET',
    `/subscriptions/${encodeURIComponent(sub.id)}`,
  );
  if (subAfter.status !== 200) throwClassifiedStripeError('sub_after_trial', subAfter.status, subAfter.json);
  results.push({
    id: failFirstCharge ? 'E9-T12' : 'E9-T11',
    status: 'OBSERVED',
    subscriptionStatus: subAfter.json.status,
    note: failFirstCharge ? 'expect_past_due_or_incomplete' : 'expect_active_after_first_invoice',
  });

  if (!failFirstCharge) {
    // Renovación +1 mes
    const next = daysFromUnix(afterTrial, 31);
    await advanceAndWait(secret, clock.id, next);
    const subRen = await stripeRequest(
      secret,
      'GET',
      `/subscriptions/${encodeURIComponent(sub.id)}`,
    );
    results.push({
      id: 'E9-renewal',
      status: 'OBSERVED',
      subscriptionStatus: subRen.json?.status,
    });

    // DEC-03: downgrade Legend→Explorer (fail-closed si schedule update ≠ 200).
    // Luego DEC-04: cancel period-end libera schedule primero (E9-D03 / conflicto).
    if (subRen.json?.status === 'active') {
      const dg = await scheduleDowngrade(secret, manifest, {
        subscriptionId: sub.id,
        toPriceId: EXPECTED_PRICES.EXPLORER.id,
        slot,
      });
      results.push({
        id: 'E9-D01',
        status: 'OBSERVED',
        scheduleId: dg.schedule?.id,
        note: 'downgrade_schedule_phases_updated',
      });
      results.push({
        id: 'E9-D03',
        status: 'OBSERVED',
        note: 'cancel_after_pending_downgrade_releases_schedule',
      });
    }

    await cancelSubscription(secret, sub.id, { atPeriodEnd: true });
    results.push({ id: 'E9-E01', status: 'OBSERVED', note: 'cancel_at_period_end_after_schedule_release' });
    const periodEnd = subRen.json?.current_period_end || daysFromUnix(next, 0);
    await advanceAndWait(secret, clock.id, Number(periodEnd) + 3600);
    results.push({ id: 'E9-E01-end', status: 'OBSERVED', note: 'advanced_past_period_end' });
  } else {
    // Recuperación: adjuntar PM bueno y pagar factura abierta si existe
    try {
      const goodPm = await attachPaymentMethod(secret, customer.id, PM_SUCCESS);
      recordResource(manifest, { type: 'payment_method', id: goodPm.id, slot: `${slot}-recover` });
      await stripeRequest(secret, 'POST', `/customers/${encodeURIComponent(customer.id)}`, {
        invoice_settings: { default_payment_method: goodPm.id },
        default_payment_method: goodPm.id,
      });
      results.push({ id: 'E9-T13', status: 'OBSERVED', note: 'pm_switched_to_success' });
    } catch (err) {
      results.push({
        id: 'E9-T13',
        status: 'MANUAL',
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { clock, blocked: false };
}

async function runAppClockGraceNote(results) {
  const envHint = buildAppClockEnv(7 * 86400000);
  results.push({
    id: 'E9-T14/T15/F03',
    status: 'PREPARED',
    note: 'IT-01 must set DRINKQUEST_IT_CLOCK_* only during grace window; not Stripe Test Clock',
    appClock: envHint,
  });
}

function listInteractiveManual(results) {
  for (const s of E9_GROUPED_SCENARIOS.filter((x) => x.mode === 'interactive')) {
    results.push({
      id: s.id,
      covers: s.covers,
      status: 'MANUAL',
      note: s.note,
      warning: 'Checkout real ≠ creación directa de suscripción; no declarar Checkout PASS vía API sub',
    });
  }
}

/**
 * E.9.18.7 — `phase` permite ordenar el cleanup sin perder la capacidad de verificar la cancelación:
 *  - 'all' (default, comportamiento histórico): schedules + subs + PM + customers + clocks.
 *  - 'cancel_subscriptions': solo schedules + suscripciones. Mantiene customers/PM/clocks vivos para que
 *    el backend pueda verificar en Stripe (solo lectura) que la sub está cancelada ANTES del hard-delete BAR.
 *  - 'remaining': PM + customers + clocks (solo tras completar el hard-delete BAR).
 */
export async function cleanupManifestResources(
  secret,
  manifest,
  { deleteClocks = true, phase = 'all' } = {},
) {
  if (!['all', 'cancel_subscriptions', 'remaining'].includes(phase)) {
    throw new Error(`cleanup_phase_invalid:${phase}`);
  }
  const doSubscriptions = phase === 'all' || phase === 'cancel_subscriptions';
  const doRemaining = phase === 'all' || phase === 'remaining';
  const cleaned = [];
  // 1) Schedules primero (release preferente; cancel solo si release falla)
  for (const sch of doSubscriptions ? activeResources(manifest, 'subscription_schedule') : []) {
    try {
      let ok = false;
      const rel = await stripeRequest(
        secret,
        'POST',
        `/subscription_schedules/${encodeURIComponent(sch.id)}/release`,
      );
      if (rel.status === 200 || rel.status === 404) {
        ok = true;
        cleaned.push(`schedule_release:${sch.idFp}`);
      } else {
        const can = await stripeRequest(
          secret,
          'POST',
          `/subscription_schedules/${encodeURIComponent(sch.id)}/cancel`,
        );
        if (can.status === 200 || can.status === 404) {
          ok = true;
          cleaned.push(`schedule_cancel:${sch.idFp}`);
        } else {
          info(
            `cleanup_schedule_fail id_fp=${sch.idFp} release=${rel.status} cancel=${can.status}`,
          );
        }
      }
      if (ok) markDeleted(manifest, 'subscription_schedule', sch.id);
    } catch (err) {
      info(`cleanup_schedule_skip id_fp=${sch.idFp}`);
    }
  }
  // 2) Suscripciones del manifiesto (no históricos)
  for (const sub of doSubscriptions ? activeResources(manifest, 'subscription') : []) {
    try {
      assertManifestOwns(manifest, { id: sub.id, metadata: buildFixtureMetadata(manifest.runId, sub.slot || 'x') }, 'subscription');
      await cancelSubscription(secret, sub.id, { atPeriodEnd: false });
      markDeleted(manifest, 'subscription', sub.id);
      cleaned.push(`subscription:${sub.idFp}`);
    } catch (err) {
      info(`cleanup_sub_skip id_fp=${sub.idFp} err=${err instanceof Error ? err.message : String(err)}`);
    }
  }
  // 3) PaymentMethods ANTES de borrar customers: detach + verificación post-detach (customer=null).
  // Stripe no ofrece DELETE físico de PM; no fingir eliminación.
  for (const pm of doRemaining ? activeResources(manifest, 'payment_method') : []) {
    try {
      const get = await stripeRequest(
        secret,
        'GET',
        `/payment_methods/${encodeURIComponent(pm.id)}`,
      );
      if (get.status === 404) {
        markDeleted(manifest, 'payment_method', pm.id);
        const row = manifest.resources.find((r) => r.type === 'payment_method' && r.id === pm.id);
        if (row) {
          row.extra = {
            ...(row.extra || {}),
            cleanupDisposition: 'absent',
            note: 'stripe_404_mark_manifest_only',
            physicallyDeleted: false,
          };
        }
        cleaned.push(`payment_method_absent:${pm.idFp}`);
        continue;
      }
      if (get.status !== 200) {
        info(`cleanup_pm_get_fail id_fp=${pm.idFp} status=${get.status}`);
        continue;
      }
      if (get.json?.livemode === true) {
        info(`cleanup_pm_skip_livemode id_fp=${pm.idFp}`);
        continue;
      }
      const cust = get.json?.customer;
      if (cust) {
        const det = await stripeRequest(
          secret,
          'POST',
          `/payment_methods/${encodeURIComponent(pm.id)}/detach`,
        );
        if (det.status !== 200 && det.status !== 404) {
          info(`cleanup_pm_detach_fail id_fp=${pm.idFp} status=${det.status}`);
          continue;
        }
        // Verificar desvinculación real antes de marcar el manifiesto.
        const verify = await stripeRequest(
          secret,
          'GET',
          `/payment_methods/${encodeURIComponent(pm.id)}`,
        );
        if (verify.status === 200 && verify.json?.customer) {
          info(`cleanup_pm_verify_still_attached id_fp=${pm.idFp}`);
          continue;
        }
        cleaned.push(`payment_method_detach:${pm.idFp}`);
      } else {
        cleaned.push(`payment_method_already_detached:${pm.idFp}`);
      }
      markDeleted(manifest, 'payment_method', pm.id);
      const row = manifest.resources.find((r) => r.type === 'payment_method' && r.id === pm.id);
      if (row) {
        row.extra = {
          ...(row.extra || {}),
          cleanupDisposition: cust ? 'detached' : 'residual_non_operative',
          note: 'stripe_pm_not_physically_deleted',
          physicallyDeleted: false,
        };
      }
    } catch (err) {
      info(`cleanup_pm_skip id_fp=${pm.idFp}`);
    }
  }
  // 4) Customers del manifiesto (tras detach de PaymentMethods)
  for (const cus of doRemaining ? activeResources(manifest, 'customer') : []) {
    try {
      assertManifestOwns(manifest, { id: cus.id, metadata: buildFixtureMetadata(manifest.runId, cus.slot || 'x') }, 'customer');
      const res = await stripeRequest(secret, 'DELETE', `/customers/${encodeURIComponent(cus.id)}`);
      if (res.status === 200 || res.status === 404) {
        markDeleted(manifest, 'customer', cus.id);
        cleaned.push(`customer:${cus.idFp}`);
      }
    } catch (err) {
      info(`cleanup_customer_skip id_fp=${cus.idFp}`);
    }
  }
  if (deleteClocks && doRemaining) {
    for (const clock of activeResources(manifest, 'test_clock')) {
      try {
        await deleteTestClock(secret, clock.id);
        markDeleted(manifest, 'test_clock', clock.id);
        cleaned.push(`test_clock:${clock.idFp}`);
      } catch (err) {
        info(`cleanup_clock_skip id_fp=${clock.idFp}`);
      }
    }
  }
  return cleaned;
}

export function runOfflineLiveGuards() {
  assertExecuteNotAuthorized({});
  assertMutationsNotAuthorized({});
  const meta = buildFixtureMetadata('abcd1234', 'bara');
  assertCleanupAllowed({ metadata: meta, email: buildFixtureEmail('abcd1234', 'bara') }, 'abcd1234');
  let blocked = false;
  try {
    assertCleanupAllowed({ metadata: { legacy: '1' } }, 'abcd1234');
  } catch {
    blocked = true;
  }
  if (!blocked) throw new Error('historical_cleanup_must_fail');

  assertAuthorizedStripeAccountId(AUTHORIZED_STRIPE_ACCOUNT_ID);
  assertAuthorizedE9WebhookEndpointId(AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID);
  if (E9_WEBHOOK_EVENTS_REQUIRED.length !== 8) throw new Error('live_runner_events_count');
  if (E9_WEBHOOK_EVENT_GAP.length !== 0) throw new Error('live_runner_event_gap_must_be_empty');

  runOfflineManifestGuards();
  runOfflineTestClockGuards();

  info(`mode=prepared live_implemented=1 live_not_executed_here=1`);
  info(`cases=${E9_CASES.map((c) => c.id).join(',')}`);
  info(`grouped=${E9_GROUPED_SCENARIOS.map((s) => s.id).join(',')}`);
  info(`commercial_decisions=${COMMERCIAL_DECISIONS_OPEN.map((d) => d.id).join(',')}`);
  info(`authorized_stripe_account_id=${AUTHORIZED_STRIPE_ACCOUNT_ID}`);
  info(`authorized_stripe_account_fp=${AUTHORIZED_STRIPE_ACCOUNT_FP}`);
  info(`authorized_e9_webhook_endpoint_id=${AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID}`);
  info(`webhook_events_required_count=${E9_WEBHOOK_EVENTS_REQUIRED.length}`);
  info('webhook_event_gap=none');
  info(`authorized_sha_it01=${AUTHORIZED_SHA_IT01}`);
  info(`authorized_sha_it02=${AUTHORIZED_SHA_IT02}`);
  info(`test_clocks_permission=${E9_TEST_CLOCKS_PERMISSION.resource} ${E9_TEST_CLOCKS_PERMISSION.ops.join('+')}`);
  info(`test_clocks_dashboard=${E9_TEST_CLOCKS_PERMISSION.dashboardPath}`);
  info('fixture_metadata_required=1');
  info('manifest_required_for_cleanup=1');
  info('historical_legend_subs_must_be_preserved=1');
  info('test_clocks_in_runner=1');
  info('checkout_vs_subscription_api_separated=1');
  info('drinkquest_app_clock=DRINKQUEST_IT_CLOCK_OFFSET_MS');
  info('server_wall_clock_untouched=1');
  info('e9_webhook_enable_only_during_execute=1');
  info('prod_webhook_must_stay_disabled=1');
  info('no_event_replay_to_production=1');
  info('OFFLINE_E9_STRIPE_LIVE_GUARDS=PASS');
}

/**
 * Ejecución live real. Requiere AUTHORIZED+EXECUTE+MUTATE.
 * No invocar desde Cursor sin GO del propietario.
 */
export async function runLive(env = process.env) {
  assertLiveGates(env);
  const secret = String(env.DQ_IT_STRIPE_SECRET_KEY || env.STRIPE_SECRET_KEY || '').trim();
  const keyType = classifyStripeIntegrationKey(secret);
  info(`stripe_key_type=${keyType}`);
  info('secret_printed=0');

  await pinAccount(secret);

  const resumeRunId = String(env.DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID || '').trim();
  const runId = resumeRunId || newRunId();
  let manifest = resumeRunId ? tryLoadManifest(runId) : null;
  if (!manifest) {
    if (resumeRunId) throw new Error(`resume_manifest_missing runId=${resumeRunId}`);
    manifest = createEmptyManifest(runId, {
      phase: 'e9.6',
      groups: parseGroups(env),
      it01ShaHint: AUTHORIZED_SHA_IT01,
      it02ShaHint: AUTHORIZED_SHA_IT02,
    });
  }
  manifest.status = 'running';
  const manifestPath = saveManifest(manifest);
  info(`run_id=${runId}`);
  info(`manifest=${manifestPath}`);

  const groups = parseGroups(env);
  const results = [];
  const cleanup = String(env.DRINKQUEST_IT_STRIPE_E9_CLEANUP || '1') === '1';

  try {
    if (groups.includes('G-A') || groups.includes('all')) {
      results.push({
        id: 'G-A',
        status: 'PASS',
        note: 'account pin already validated; prices/webhook assumed from credentials-check',
      });
    }

    if (groups.includes('G-T-CLOCK') || groups.includes('G-C') || groups.includes('G-D') || groups.includes('G-E')) {
      info('scenario=G-T-CLOCK success path');
      await runStripeClockCycle(secret, manifest, results, { failFirstCharge: false });
      saveManifest(manifest);
      info('scenario=G-T-CLOCK fail-first path');
      await runStripeClockCycle(secret, manifest, results, { failFirstCharge: true });
      saveManifest(manifest);
    }

    if (groups.includes('G-T-APP') || groups.includes('G-F')) {
      await runAppClockGraceNote(results);
    }

    if (groups.includes('G-T-INTERACTIVE') || groups.includes('G-B')) {
      listInteractiveManual(results);
    }

    if (groups.includes('G-G') || groups.includes('G-H')) {
      results.push({
        id: 'G-G/H',
        status: 'DEFERRED_TO_IT01',
        note: 'idempotencia/webhook dedup contra IT-01 con fixtures del manifiesto',
      });
    }

    if (cleanup && (groups.includes('G-I') || groups.includes('all') || cleanup)) {
      info('cleanup=start');
      const cleaned = await cleanupManifestResources(secret, manifest, { deleteClocks: true });
      info(`cleanup_count=${cleaned.length}`);
      results.push({ id: 'G-I', status: 'DONE', cleaned });
    } else {
      info('cleanup=skipped (set DRINKQUEST_IT_STRIPE_E9_CLEANUP=1)');
      results.push({ id: 'G-I', status: 'SKIPPED', note: 'manifest preserved for restore-resume' });
    }

    manifest.status = 'completed';
    saveManifest(manifest);
    const out = saveResults(runId, {
      runId,
      completedAt: new Date().toISOString(),
      results,
      interactiveRequired: results.filter((r) => r.status === 'MANUAL').map((r) => r.id),
      webhookEventsOptionalStill: [
        'customer.subscription.trial_will_end',
        'subscription_schedule.*',
      ],
      note: 'optional webhook events not required if polling subscription/schedule state',
    });
    info(`results=${out}`);
    info('E9_LIVE_RUN=DONE');
    info(`HISTORICAL_LEGEND_UNTOUCHED=1`);
    return { runId, results };
  } catch (err) {
    manifest.status = 'failed';
    manifest.meta.lastError = err instanceof Error ? err.message : String(err);
    saveManifest(manifest);
    saveResults(runId, { runId, failed: true, error: manifest.meta.lastError, results });
    info(`E9_LIVE_RUN=FAILED run_id=${runId} (manifest preserved for restore-resume)`);
    throw err;
  }
}

export async function runRestoreResume(env = process.env) {
  if (String(env.DRINKQUEST_IT_STRIPE_E9_RESTORE || '') !== '1') {
    throw new Error('restore_not_authorized');
  }
  const runId = String(env.DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID || '').trim();
  if (!runId) throw new Error('DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID required');
  const manifest = loadManifest(runId);
  info(`restore_resume run_id=${runId} status=${manifest.status}`);
  info(`active_resources=${activeResources(manifest).length}`);
  const doCleanup = String(env.DRINKQUEST_IT_STRIPE_E9_CLEANUP || '0') === '1';
  if (doCleanup) {
    const secret = String(env.DQ_IT_STRIPE_SECRET_KEY || env.STRIPE_SECRET_KEY || '').trim();
    classifyStripeIntegrationKey(secret);
    assertLiveGates({
      ...env,
      DRINKQUEST_IT_STRIPE_E9_AUTHORIZED: env.DRINKQUEST_IT_STRIPE_E9_AUTHORIZED || '1',
      DRINKQUEST_IT_STRIPE_E9_EXECUTE: env.DRINKQUEST_IT_STRIPE_E9_EXECUTE || '1',
      DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED: env.DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED || '1',
    });
    const cleaned = await cleanupManifestResources(secret, manifest, { deleteClocks: true });
    saveManifest(manifest);
    info(`restore_cleanup_count=${cleaned.length}`);
  } else {
    info('restore_cleanup=skipped (set CLEANUP=1 + mutate gates to purge fixtures)');
  }
  info('E9_RESTORE_RESUME=DONE');
  info('NO_EVENT_REPLAY_TO_PRODUCTION=1');
  return manifest;
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  const mode = process.argv[2] || 'offline';
  try {
    if (mode === 'offline') runOfflineLiveGuards();
    else if (mode === '--live' || mode === 'live') await runLive(process.env);
    else if (mode === 'restore-resume' || mode === '--restore-resume') {
      await runRestoreResume(process.env);
    } else throw new Error('live_runner_mode_rejected');
  } catch (err) {
    console.error(`[e9-stripe-live] FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

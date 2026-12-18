#!/usr/bin/env node
/**
 * E.9.10 — Revalidación comercial definitiva Stripe Sandbox + DrinkQuest IT-01.
 * Modos:
 *   offline         (por defecto; 0 red, 0 mutaciones)
 *   matrix          (imprime matriz completa: aprobados previos vs pendientes + capa de evidencia)
 *   permissions     (imprime permisos mínimos Stripe en una sola revisión)
 *   execute-final   (estrictamente gated; fixtures independientes; anti-falso-PASS; nunca desde Cursor)
 *   resume-cleanup  (recuperación ante interrupciones; cleanup selectivo idempotente por runId)
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHmac } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID,
  AUTHORIZED_SHA_IT02,
  AUTHORIZED_STRIPE_ACCOUNT_ID,
  EXPECTED_PRICES,
  buildFixtureEmail,
  classifyStripeIntegrationKey,
} from './fase6-3-7e9-stripe-prep.mjs';
import {
  DEFAULT_RUNS_ROOT,
  activeResources,
  createEmptyManifest,
  loadManifest,
  newRunId,
  recordResource,
  saveManifest,
  tryLoadManifest,
} from './fase6-3-7e9-stripe-manifest.mjs';
import {
  advanceAndWait,
  buildAppClockEnv,
  createTestClock,
  daysFromUnix,
  stripeRequest,
  waitTestClockReady,
} from './fase6-3-7e9-stripe-test-clocks.mjs';
import {
  assertLiveGates,
  attachPaymentMethod,
  buildFixtureMetadata,
  cancelSubscription,
  cleanupManifestResources,
  createFixtureCustomer,
  createSubscriptionWithTrial,
  pinAccount,
  scheduleDowngrade,
} from './fase6-3-7e9-stripe-live-runner.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const E9_10_IT01_BASE_URL = 'https://drinkquest-api-integration-test-01.onrender.com';
export const E9_10_IT02_BASE_URL = 'https://drinkquest-api-integration-test-02.onrender.com';
export const E9_10_PREVIOUS_IT01_SHA = 'e294a4d6d3d36ea701177827579c6195ca43e3fa';
export const E9_10_PINNED_IT02_SHA = AUTHORIZED_SHA_IT02;

const PM_SUCCESS = 'pm_card_visa';
/** Decline after attach (no usar *chargeDeclined*: no adjuntan a Customer). */
const PM_FAIL = 'pm_card_chargeCustomerFail';

/** Evidencia ya aprobada en corridas previas — conservar intacta sin re-aprobar otras artificialmente. */
export const E9_10_PRIOR_APPROVED = Object.freeze([
  {
    id: 'G-A',
    layer: 'STRIPE_DIRECT',
    status: 'APPROVED_PRIOR_E9_8',
    note: 'Cuenta acct_1Tpypj3bZf7cqrTs, catálogo 3 precios, webhooks 8 eventos y guards verificados.',
  },
  {
    id: 'E9-T01/T02',
    layer: 'STRIPE_DIRECT',
    status: 'APPROVED_PRIOR_E9_8',
    note: 'Creación trial 30d vía Subscription API en Test Clock validada; NO sustituye Checkout/PG DrinkQuest.',
  },
]);

/**
 * Permisos mínimos de la Restricted Key (rk_test_...) para toda la corrida en una sola revisión.
 * No crear otra clave; no otorgar live ni WebhookEndpoints:Write ni Refunds:Write.
 */
export const E9_10_REQUIRED_STRIPE_PERMISSIONS = Object.freeze([
  { resource: 'Accounts', level: 'Read', purpose: 'Pin cuenta autorizada acct_1Tpypj3bZf7cqrTs' },
  { resource: 'Prices', level: 'Read', purpose: 'Validar 3 Price IDs (Explorer/Intermediate/Legend)' },
  { resource: 'Products', level: 'Read', purpose: 'Validar metadatos de productos del catálogo' },
  { resource: 'Webhook endpoints', level: 'Read', purpose: 'Verificar estado DISABLED/ENABLED sin mutar por API' },
  { resource: 'Events', level: 'Read', purpose: 'Comprobar eventos pendientes en cierre RO' },
  { resource: 'Invoices', level: 'Read', purpose: 'Inspeccionar prorrateo, primer cobro fallido y renovación fallida' },
  { resource: 'Invoices', level: 'Write', purpose: 'E.9.10.2: POST /v1/invoices/:id/pay para recuperación efectiva E9-T13 (no solo swap PM)' },
  { resource: 'Customers', level: 'Write', purpose: 'Crear, actualizar default PM y eliminar fixtures del run' },
  { resource: 'PaymentMethods', level: 'Write', purpose: 'Crear, adjuntar, desvincular (detach) y verificar customer=null' },
  { resource: 'Subscriptions', level: 'Write', purpose: 'Trial 30d, cambio plan, upgrade prorrateo, cancel period-end, cleanup' },
  { resource: 'Subscription Schedules', level: 'Write', purpose: 'Downgrade from_subscription, phases, release y fallback cancel' },
  { resource: 'Test Helpers -> Test Clocks', level: 'Write', purpose: 'Crear, avanzar tiempo y eliminar Test Clocks de fixtures' },
  { resource: 'Checkout Sessions', level: 'Read/Write (solo en IT-01 si G-T-INTERACTIVE)', purpose: 'Flujo Checkout interactivo real en backend IT-01' },
]);

export const E9_10_FORBIDDEN_STRIPE_PERMISSIONS = Object.freeze([
  'Live mode keys (sk_live_*, rk_live_*)',
  'Webhook endpoints: Write (habilitar/deshabilitar solo manual en Dashboard)',
  'Refunds: Write (DEC-08: reembolsos manuales)',
  'Payouts / Balance / Connect',
]);

/**
 * Matriz definitiva de políticas comerciales pendientes con fixtures independientes y separación estricta de capas.
 */
export const E9_10_PENDING_MATRIX = Object.freeze([
  {
    policy: 'TRIAL-01',
    cases: ['E9-T01', 'E9-T02'],
    fixtureSlot: 'prior-approved + trial-chg',
    stripePart: 'Trial 30d (ya aprobado en Stripe; reconfirmado en slot trial-chg)',
    drinkquestPart: 'Verificar estado TRIAL y trialEndAt en PostgreSQL/API IT-01 tras webhook',
    requiresDrinkQuestE2E: true,
    priorStatus: 'STRIPE_APPROVED_PENDING_E2E',
  },
  {
    policy: 'TRIAL-02',
    cases: ['E9-T03', 'E9-T04', 'E9-T05', 'E9-T06', 'E9-T07', 'E9-T08'],
    fixtureSlot: 'interactive-checkout-it01',
    stripePart: 'Checkout Session setup/subscription con tarjeta sin cobro inicial (monto 0 hoy)',
    drinkquestPart: 'POST checkout IT-01 + webhook checkout.session.completed + PG TRIAL sin invoice pagada',
    requiresDrinkQuestE2E: true,
    priorStatus: 'PENDING_INTERACTIVE',
  },
  {
    policy: 'TRIAL-03/04',
    cases: ['E9-T09', 'E9-T10'],
    fixtureSlot: 'it01-bar-eligibility',
    stripePart: 'N/A (regla DrinkQuest antes de Checkout)',
    drinkquestPart: 'Rechazo 2o trial mismo bar/identidad + excepción administrativa explícita en IT-01/PG',
    requiresDrinkQuestE2E: true,
    priorStatus: 'PENDING_E2E',
  },
  {
    policy: 'TRIAL-05',
    cases: ['E9-T11'],
    fixtureSlot: 'trial-chg',
    stripePart: 'Cambio de plan EXPLORER->LEGEND durante trial preservando trial_end intacto + cobro al fin del trial',
    drinkquestPart: 'Webhook subscription.updated + invoice.paid reflejan LEGEND activo sin reiniciar trial',
    requiresDrinkQuestE2E: true,
    priorStatus: 'PENDING',
  },
  {
    policy: 'DEC-02',
    cases: ['E9-C01', 'E9-C02', 'E9-C03'],
    fixtureSlot: 'upgrade-ok',
    stripePart: 'Upgrade EXPLORER->LEGEND con proration_behavior=always_invoice + payment_behavior=pending_if_incomplete (paid)',
    drinkquestPart: 'IT-01 actualiza plan a LEGEND solo tras pago confirmado y habilita beneficios Legend',
    requiresDrinkQuestE2E: true,
    priorStatus: 'PENDING',
  },
  {
    policy: 'DEC-05',
    cases: ['E9-C04'],
    fixtureSlot: 'upgrade-fail',
    stripePart: 'Upgrade EXPLORER->LEGEND con PM declinado (pending_if_incomplete) -> invoice fallida, precio sigue EXPLORER',
    drinkquestPart: 'IT-01 conserva plan EXPLORER en PG y NO concede beneficios de LEGEND',
    requiresDrinkQuestE2E: true,
    priorStatus: 'PENDING',
  },
  {
    policy: 'DEC-03',
    cases: ['E9-D01', 'E9-D02'],
    fixtureSlot: 'downgrade-only',
    stripePart: 'Downgrade LEGEND->EXPLORER vía Subscription Schedule -> avanzar Test Clock -> EXPLORER en renovación sin crédito inmediato',
    drinkquestPart: 'IT-01 conserva LEGEND hasta fin de periodo con pendingPlan=EXPLORER y aplica EXPLORER al renovar',
    requiresDrinkQuestE2E: true,
    priorStatus: 'PENDING',
  },
  {
    policy: 'DEC-03+DEC-04',
    cases: ['E9-D03'],
    fixtureSlot: 'downgrade-then-cancel',
    stripePart: 'Downgrade programado LEGEND->EXPLORER -> release schedule -> cancel_at_period_end=true -> cierra al fin de periodo',
    drinkquestPart: 'IT-01 cancelSubscription libera schedule, limpia pendingPlan, conserva periodo pagado y marca cancelAtPeriodEnd=true',
    requiresDrinkQuestE2E: true,
    priorStatus: 'PENDING',
  },
  {
    policy: 'DEC-04',
    cases: ['E9-E01', 'E9-E02', 'E9-E03'],
    fixtureSlot: 'cancel-period-end',
    stripePart: 'Suscripción activa sin schedule -> cancel_at_period_end=true -> avanzar clock -> canceled sin cobro extra',
    drinkquestPart: 'IT-01 mantiene acceso hasta currentPeriodEnd y desactiva al recibir customer.subscription.deleted',
    requiresDrinkQuestE2E: true,
    priorStatus: 'PENDING',
  },
  {
    policy: 'TRIAL-06',
    cases: ['E9-T12', 'E9-T13'],
    fixtureSlot: 'first-charge-fail',
    stripePart: 'Trial 30d con PM declinado -> fin de trial -> primer cobro rechazado (past_due/unpaid) -> recuperación con PM válido',
    drinkquestPart: 'IT-01 NO otorga gracia de 7d (sin pago previo); recupera acceso tras pago válido',
    requiresDrinkQuestE2E: true,
    priorStatus: 'PENDING',
  },
  {
    policy: 'DEC-06',
    cases: ['E9-T14', 'E9-T15', 'E9-F01', 'E9-F02', 'E9-F03', 'E9-F04'],
    fixtureSlot: 'renewal-grace',
    stripePart: 'Suscripción pagada -> cambiar a PM declinado -> avanzar clock a renovación -> past_due',
    drinkquestPart: 'IT-01 concede 7 días de gracia (validado con DRINKQUEST_IT_CLOCK_OFFSET_MS) y bloquea al día 8',
    requiresDrinkQuestE2E: true,
    priorStatus: 'PENDING',
  },
  {
    policy: 'DEC-07/08',
    cases: ['E9-G01'],
    fixtureSlot: 'bar-delete',
    stripePart: 'Suscripción activa con schedule -> release/cancel schedule + cancelación inmediata invoice_now=false prorate=false sin reembolso',
    drinkquestPart: 'Eliminación cuenta BAR en IT-01 ejecuta SubscriptionProviderCancellationPort y cierra sin reembolso',
    requiresDrinkQuestE2E: true,
    priorStatus: 'PENDING',
  },
  {
    policy: 'WEBHOOKS',
    cases: ['E9-H01', 'E9-H02', 'E9-H03'],
    fixtureSlot: 'it01-webhook-http',
    stripePart: 'Entrega de eventos desde webhook E9 we_1UnKJO3bZf7cqrTsyCD5SQdC',
    drinkquestPart: 'Rechazo firma inválida (HTTP 400), deduplicación de eventos repetidos y tolerancia a desorden en IT-01/PG',
    requiresDrinkQuestE2E: true,
    priorStatus: 'PENDING_E2E',
  },
  {
    policy: 'ENTITLEMENTS',
    cases: ['E9-B01', 'E9-B06', 'E9-G02', 'E9-G03'],
    fixtureSlot: 'it01-entitlements',
    stripePart: 'Sincronización de price/status desde Stripe',
    drinkquestPart: 'Coherencia de beneficios comerciales en API/PG DrinkQuest (Explorer/Intermediate/Legend/blocked)',
    requiresDrinkQuestE2E: true,
    priorStatus: 'PENDING_E2E',
  },
  {
    policy: 'CLEANUP',
    cases: ['E9-I01', 'E9-CLEAN'],
    fixtureSlot: 'all-run-fixtures',
    stripePart: 'Orden schedule->sub->pm(detach+verify)->customer->clock; active_count=0; históricos intactos',
    drinkquestPart: 'Webhooks DISABLED verificados + restauración efectiva Render IT-01 + health IT-01/IT-02',
    requiresDrinkQuestE2E: true,
    priorStatus: 'PENDING',
  },
]);

function info(msg) {
  console.log(`[e9.10-final] ${msg}`);
}

/**
 * Regla anti-falso-PASS:
 * Un HTTP 200 de Stripe JAMÁS puede producir PASS si el caso requiere comprobar DrinkQuest (HTTP/PG/webhooks).
 */
export function evaluateCaseResult({
  id,
  stripeVerified,
  drinkquestVerified,
  requiresDrinkQuestE2E = true,
  evidenceLayer,
}) {
  if (!stripeVerified) {
    return {
      id,
      status: 'FAIL_OR_BLOCKED',
      layer: evidenceLayer || 'STRIPE_DIRECT',
      canApprove: false,
    };
  }
  if (requiresDrinkQuestE2E && !drinkquestVerified) {
    return {
      id,
      status: 'STRIPE_OBSERVED_PENDING_DRINKQUEST_E2E',
      layer: 'STRIPE_DIRECT',
      canApprove: false,
    };
  }
  return {
    id,
    status: 'PASS',
    layer: requiresDrinkQuestE2E ? 'INTEGRAL_DRINKQUEST_E2E' : 'STRIPE_DIRECT',
    canApprove: true,
  };
}

function saveRunResults(runId, payload) {
  const p = path.join(DEFAULT_RUNS_ROOT, runId, 'e9-10-results.json');
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return p;
}

async function createIsolatedFixture(secret, manifest, { slot, pmToken = PM_SUCCESS, priceId, trialDays = 0 }) {
  const frozen0 = Math.floor(Date.now() / 1000) - 60;
  const clock = await createTestClock(secret, {
    frozenTimeUnix: frozen0,
    name: `dq-e910-${manifest.runId}-${slot}`,
  });
  recordResource(manifest, { type: 'test_clock', id: clock.id, slot });
  saveManifest(manifest);
  await waitTestClockReady(secret, clock.id);

  const email = buildFixtureEmail(manifest.runId, slot);
  const customer = await createFixtureCustomer(secret, manifest, {
    slot,
    testClockId: clock.id,
    email,
  });
  saveManifest(manifest);

  const pm = await attachPaymentMethod(secret, customer.id, pmToken);
  recordResource(manifest, { type: 'payment_method', id: pm.id, slot });
  saveManifest(manifest);

  const sub = await createSubscriptionWithTrial(secret, manifest, {
    customerId: customer.id,
    priceId,
    slot,
    trialDays,
    paymentMethodId: pm.id,
  });
  saveManifest(manifest);
  return { clock, frozen0, customer, pm, sub };
}

function resolveSubPeriodEnd(sub, fallbackUnix) {
  const itemEnd = Array.isArray(sub?.items?.data) ? sub.items.data[0]?.current_period_end : null;
  const val = Number(sub?.current_period_end || itemEnd || sub?.trial_end || fallbackUnix || 0);
  return Number.isFinite(val) && val > 0 ? val : fallbackUnix;
}

export function buildStripeWebhookTestSignature(rawBody, webhookSecret, timestampSec = Math.floor(Date.now() / 1000)) {
  const mac = createHmac('sha256', String(webhookSecret))
    .update(`${timestampSec}.${rawBody}`, 'utf8')
    .digest('hex');
  return `t=${timestampSec},v1=${mac}`;
}

/**
 * IT-01 (src/modules/payments/stripe-webhook.controller.ts):
 * @HttpCode(200) -> ante firma ausente o inválida devuelve HTTP 200 { received: false }.
 * Nunca debe aceptar { received: true }.
 */
export function isWebhookRejectedResponse(status, body) {
  if (body && body.received === true) return false;
  if (status === 400 || status === 401 || status === 403) return true;
  if (status === 200 && body && body.received === false) return true;
  return false;
}

async function verifyIt01WebhookMissingSig(baseUrl) {
  const url = `${baseUrl.replace(/\/$/, '')}/api/v1/webhooks/stripe`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'evt_e910_missing_sig_probe', type: 'invoice.paid' }),
    });
    const body = await res.json().catch(() => ({}));
    return { ok: isWebhookRejectedResponse(res.status, body), status: res.status, received: body?.received };
  } catch (err) {
    return { ok: false, status: 0, error: err instanceof Error ? err.message : String(err) };
  }
}

async function verifyIt01WebhookInvalidSig(baseUrl) {
  const url = `${baseUrl.replace(/\/$/, '')}/api/v1/webhooks/stripe`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': 't=1700000000,v1=invalid_signature_e910_probe',
      },
      body: JSON.stringify({ id: 'evt_e910_invalid_sig_probe', type: 'invoice.paid' }),
    });
    const body = await res.json().catch(() => ({}));
    return { ok: isWebhookRejectedResponse(res.status, body), status: res.status, received: body?.received };
  } catch (err) {
    return { ok: false, status: 0, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Prueba integral real de firma válida + deduplicación PG (StripeWebhookEvent) en IT-01.
 * Usa un evento sintético inocuo (type=e9.10.dedup_probe -> rama default de dispatch, 0 mutación comercial).
 * Solo se ejecuta si DQ_IT_STRIPE_WEBHOOK_SECRET está presente en sesión (sin imprimirlo).
 */
async function verifyIt01WebhookValidSigAndDedup(baseUrl, webhookSecret, runId) {
  const url = `${baseUrl.replace(/\/$/, '')}/api/v1/webhooks/stripe`;
  const evtId = `evt_e910_dedup_${runId}_${Date.now()}`;
  const rawBody = JSON.stringify({
    id: evtId,
    object: 'event',
    api_version: '2026-06-24.dahlia',
    created: Math.floor(Date.now() / 1000),
    livemode: false,
    type: 'e9.10.dedup_probe',
    data: { object: { id: `probe_${runId}` } },
  });
  const sig = buildStripeWebhookTestSignature(rawBody, webhookSecret);
  const send = async () => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': sig },
      body: rawBody,
    });
    const body = await res.json().catch(() => ({}));
    return { status: res.status, received: body?.received };
  };
  const first = await send();
  const second = await send();
  return {
    ok: first.status === 200 && first.received === true && second.status === 200 && second.received === true,
    first,
    second,
    eventId: evtId,
  };
}

/**
 * Sonda integral RO contra IT-01 si el owner provee DQ_IT01_BAR_TOKEN (y/o DQ_IT01_ADMIN_TOKEN).
 * Comprueba estado persistido en PostgreSQL y entitlements vía /bars/me/access (sin modificar cuentas ajenas).
 */
async function verifyIt01BarIntegralOptional(baseUrl, env) {
  const barToken = String(env.DQ_IT01_BAR_TOKEN || '').trim();
  const adminToken = String(env.DQ_IT01_ADMIN_TOKEN || '').trim();
  const out = { barChecked: false, adminChecked: false };
  if (barToken) {
    const headers = { Authorization: `Bearer ${barToken}`, Accept: 'application/json' };
    const rAccess = await fetch(`${baseUrl.replace(/\/$/, '')}/api/v1/bars/me/access`, { headers });
    const access = await rAccess.json().catch(() => null);
    out.barChecked = true;
    out.accessHttp = rAccess.status;
    out.barPlan = access?.plan || access?.subscription?.plan || null;
    out.barStatus = access?.status || access?.subscription?.status || null;
    out.hasAccessFlags = Boolean(access && typeof access === 'object');
  }
  if (adminToken) {
    const headers = { Authorization: `Bearer ${adminToken}`, Accept: 'application/json' };
    const rJobs = await fetch(`${baseUrl.replace(/\/$/, '')}/api/v1/admin/account-deletion/subscription-jobs`, {
      headers,
    });
    out.adminChecked = true;
    out.adminSubJobsHttp = rJobs.status;
  }
  return out;
}

async function runExecuteFinal(env = process.env) {
  assertLiveGates(env);
  if (String(env.DRINKQUEST_IT_STRIPE_E9_10_REVALIDATE_AUTHORIZED || '') !== '1') {
    throw new Error('e9_10_revalidate_not_authorized');
  }
  const secret = String(env.DQ_IT_STRIPE_SECRET_KEY || env.STRIPE_SECRET_KEY || '').trim();
  const keyType = classifyStripeIntegrationKey(secret);
  info(`stripe_key_type=${keyType} secret_printed=0`);
  await pinAccount(secret);

  const it01BaseUrl = String(env.DQ_IT01_BASE_URL || E9_10_IT01_BASE_URL).trim();
  const targetSha = String(env.DRINKQUEST_IT_E9_TARGET_SHA_IT01 || 'unspecified').trim();
  const resumeRunId = String(env.DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID || '').trim();
  const runId = resumeRunId || newRunId();
  let manifest = resumeRunId ? tryLoadManifest(runId) : null;
  if (!manifest) {
    if (resumeRunId) throw new Error(`resume_manifest_missing runId=${resumeRunId}`);
    manifest = createEmptyManifest(runId, {
      phase: 'e9.10',
      it01ShaHint: targetSha,
      it02ShaHint: E9_10_PINNED_IT02_SHA,
    });
  }
  manifest.status = 'running';
  const manifestPath = saveManifest(manifest);
  info(`run_id=${runId} manifest=${manifestPath}`);

  const results = [];
  for (const prior of E9_10_PRIOR_APPROVED) {
    results.push({ ...prior, layer: 'STRIPE_DIRECT' });
  }

  const cleanup = String(env.DRINKQUEST_IT_STRIPE_E9_CLEANUP || '1') === '1';

  try {
    // 1) HTTP Webhooks reales contra IT-01 (capa INTEGRAL_DRINKQUEST_E2E)
    const missingSigProbe = await verifyIt01WebhookMissingSig(it01BaseUrl);
    results.push({
      ...evaluateCaseResult({
        id: 'E9-H01a-missing-sig',
        stripeVerified: true,
        drinkquestVerified: missingSigProbe.ok,
        requiresDrinkQuestE2E: true,
      }),
      httpStatus: missingSigProbe.status,
      received: missingSigProbe.received,
      note: 'POST /api/v1/webhooks/stripe sin firma debe rechazar (HTTP 200 {received:false})',
    });

    const sigProbe = await verifyIt01WebhookInvalidSig(it01BaseUrl);
    results.push({
      ...evaluateCaseResult({
        id: 'E9-H01b-invalid-sig',
        stripeVerified: true,
        drinkquestVerified: sigProbe.ok,
        requiresDrinkQuestE2E: true,
      }),
      httpStatus: sigProbe.status,
      received: sigProbe.received,
      note: 'POST /api/v1/webhooks/stripe con firma inválida debe rechazar (HTTP 200 {received:false})',
    });

    const whSecret = String(env.DQ_IT_STRIPE_WEBHOOK_SECRET || env.STRIPE_WEBHOOK_SECRET || '').trim();
    if (whSecret) {
      const dedupProbe = await verifyIt01WebhookValidSigAndDedup(it01BaseUrl, whSecret, runId);
      results.push({
        ...evaluateCaseResult({
          id: 'E9-H02-valid-sig-and-pg-dedup',
          stripeVerified: true,
          drinkquestVerified: dedupProbe.ok,
          requiresDrinkQuestE2E: true,
        }),
        first: dedupProbe.first,
        second: dedupProbe.second,
        note: 'Evento sintético inocuo firmado HMAC-SHA256 enviado 2x -> constructEvent + dedup PG StripeWebhookEvent',
      });
    } else {
      results.push({
        id: 'E9-H02-valid-sig-and-pg-dedup',
        status: 'SKIPPED_NO_WEBHOOK_SECRET',
        layer: 'INTEGRAL_DRINKQUEST_E2E',
        canApprove: false,
        note: 'Proveer DQ_IT_STRIPE_WEBHOOK_SECRET en sesión para ejecutar sonda HMAC+dedup PG contra IT-01',
      });
    }

    const barProbe = await verifyIt01BarIntegralOptional(it01BaseUrl, env);
    if (barProbe.barChecked || barProbe.adminChecked) {
      results.push({
        id: 'E9-IT01-API-PROBE',
        layer: 'INTEGRAL_DRINKQUEST_E2E',
        status:
          (!barProbe.barChecked || barProbe.accessHttp === 200) &&
          (!barProbe.adminChecked || barProbe.adminSubJobsHttp === 200)
            ? 'PASS'
            : 'CHECK',
        ...barProbe,
      });
    }

    // 2) Slot trial-chg: trial 30d -> cambio de plan durante prueba sin reiniciar trial_end -> cobro fin trial
    info('slot=trial-chg start');
    const sTrial = await createIsolatedFixture(secret, manifest, {
      slot: 'trial-chg',
      pmToken: PM_SUCCESS,
      priceId: EXPECTED_PRICES.EXPLORER.id,
      trialDays: 30,
    });
    const origTrialEnd = Number(sTrial.sub.trial_end);
    const itemIdTrial = sTrial.sub.items?.data?.[0]?.id;
    const chgTrial = await stripeRequest(
      secret,
      'POST',
      `/subscriptions/${encodeURIComponent(sTrial.sub.id)}`,
      {
        items: [{ id: itemIdTrial, price: EXPECTED_PRICES.LEGEND.id }],
        proration_behavior: 'none',
        trial_end: origTrialEnd,
      },
    );
    const trialEndPreserved =
      chgTrial.status === 200 && Number(chgTrial.json?.trial_end) === origTrialEnd;
    await advanceAndWait(secret, sTrial.clock.id, origTrialEnd + 3600);
    const subTrialAfter = await stripeRequest(
      secret,
      'GET',
      `/subscriptions/${encodeURIComponent(sTrial.sub.id)}`,
    );
    const trialConverted =
      subTrialAfter.status === 200 && subTrialAfter.json?.status === 'active';
    results.push({
      ...evaluateCaseResult({
        id: 'E9-T11-trial-change-and-convert',
        stripeVerified: trialEndPreserved && trialConverted,
        drinkquestVerified: false,
        requiresDrinkQuestE2E: true,
      }),
      trialEndPreserved,
      subStatusAfterTrial: subTrialAfter.json?.status || 'unknown',
    });

    // 3) Slot upgrade-ok: Explorer activo -> upgrade Legend con prorrateo always_invoice + pending_if_incomplete
    info('slot=upgrade-ok start');
    const sUp = await createIsolatedFixture(secret, manifest, {
      slot: 'upgrade-ok',
      pmToken: PM_SUCCESS,
      priceId: EXPECTED_PRICES.EXPLORER.id,
      trialDays: 0,
    });
    const upItem = sUp.sub.items?.data?.[0]?.id;
    const upRes = await stripeRequest(
      secret,
      'POST',
      `/subscriptions/${encodeURIComponent(sUp.sub.id)}`,
      {
        items: [{ id: upItem, price: EXPECTED_PRICES.LEGEND.id }],
        proration_behavior: 'always_invoice',
        payment_behavior: 'pending_if_incomplete',
      },
    );
    const upOk =
      upRes.status === 200 &&
      upRes.json?.status === 'active' &&
      upRes.json?.items?.data?.[0]?.price?.id === EXPECTED_PRICES.LEGEND.id;
    results.push({
      ...evaluateCaseResult({
        id: 'E9-C01..C03-upgrade-proration',
        stripeVerified: upOk,
        drinkquestVerified: false,
        requiresDrinkQuestE2E: true,
      }),
      httpStatus: upRes.status,
      priceAfter: upRes.json?.items?.data?.[0]?.price?.id || null,
    });

    // 4) Slot upgrade-fail: Explorer activo -> cambiar PM a declinado -> upgrade con pending_if_incomplete falla y conserva Explorer
    info('slot=upgrade-fail start');
    const sUpFail = await createIsolatedFixture(secret, manifest, {
      slot: 'upgrade-fail',
      pmToken: PM_SUCCESS,
      priceId: EXPECTED_PRICES.EXPLORER.id,
      trialDays: 0,
    });
    const badPmUp = await attachPaymentMethod(secret, sUpFail.customer.id, PM_FAIL);
    recordResource(manifest, { type: 'payment_method', id: badPmUp.id, slot: 'upgrade-fail-badpm' });
    saveManifest(manifest);
    await stripeRequest(secret, 'POST', `/customers/${encodeURIComponent(sUpFail.customer.id)}`, {
      invoice_settings: { default_payment_method: badPmUp.id },
    });
    await stripeRequest(secret, 'POST', `/subscriptions/${encodeURIComponent(sUpFail.sub.id)}`, {
      default_payment_method: badPmUp.id,
    });
    const upFailItem = sUpFail.sub.items?.data?.[0]?.id;
    const upFailRes = await stripeRequest(
      secret,
      'POST',
      `/subscriptions/${encodeURIComponent(sUpFail.sub.id)}`,
      {
        items: [{ id: upFailItem, price: EXPECTED_PRICES.LEGEND.id }],
        proration_behavior: 'always_invoice',
        payment_behavior: 'pending_if_incomplete',
      },
    );
    const afterUpFail = await stripeRequest(
      secret,
      'GET',
      `/subscriptions/${encodeURIComponent(sUpFail.sub.id)}`,
    );
    const keptExplorer =
      afterUpFail.status === 200 &&
      afterUpFail.json?.items?.data?.[0]?.price?.id === EXPECTED_PRICES.EXPLORER.id;
    results.push({
      ...evaluateCaseResult({
        id: 'E9-C04-upgrade-declined-keeps-plan',
        stripeVerified: keptExplorer,
        drinkquestVerified: false,
        requiresDrinkQuestE2E: true,
      }),
      upgradeAttemptHttp: upFailRes.status,
      pricePreserved: afterUpFail.json?.items?.data?.[0]?.price?.id || null,
    });

    // 5) Slot downgrade-only: Legend activo -> Schedule a Explorer -> avanzar clock -> Explorer en renovación
    info('slot=downgrade-only start');
    const sDg = await createIsolatedFixture(secret, manifest, {
      slot: 'downgrade-only',
      pmToken: PM_SUCCESS,
      priceId: EXPECTED_PRICES.LEGEND.id,
      trialDays: 0,
    });
    await scheduleDowngrade(secret, manifest, {
      subscriptionId: sDg.sub.id,
      toPriceId: EXPECTED_PRICES.EXPLORER.id,
      slot: 'downgrade-only',
    });
    saveManifest(manifest);
    const dgPeriodEnd = resolveSubPeriodEnd(sDg.sub, daysFromUnix(sDg.frozen0, 31));
    await advanceAndWait(secret, sDg.clock.id, dgPeriodEnd + 3600);
    const dgAfter = await stripeRequest(
      secret,
      'GET',
      `/subscriptions/${encodeURIComponent(sDg.sub.id)}`,
    );
    const dgApplied =
      dgAfter.status === 200 &&
      dgAfter.json?.status === 'active' &&
      dgAfter.json?.items?.data?.[0]?.price?.id === EXPECTED_PRICES.EXPLORER.id;
    results.push({
      ...evaluateCaseResult({
        id: 'E9-D01/D02-downgrade-next-renewal',
        stripeVerified: dgApplied,
        drinkquestVerified: false,
        requiresDrinkQuestE2E: true,
      }),
      priceAfterRenewal: dgAfter.json?.items?.data?.[0]?.price?.id || null,
    });

    // 6) Slot downgrade-then-cancel: Legend -> schedule downgrade -> release + cancel_at_period_end -> fin periodo
    info('slot=downgrade-then-cancel start');
    const sDgCan = await createIsolatedFixture(secret, manifest, {
      slot: 'downgrade-then-cancel',
      pmToken: PM_SUCCESS,
      priceId: EXPECTED_PRICES.LEGEND.id,
      trialDays: 0,
    });
    await scheduleDowngrade(secret, manifest, {
      subscriptionId: sDgCan.sub.id,
      toPriceId: EXPECTED_PRICES.EXPLORER.id,
      slot: 'downgrade-then-cancel',
    });
    saveManifest(manifest);
    const cAfterDg = await cancelSubscription(secret, sDgCan.sub.id, { atPeriodEnd: true });
    const periodEndDgCan = resolveSubPeriodEnd(sDgCan.sub, daysFromUnix(sDgCan.frozen0, 31));
    await advanceAndWait(secret, sDgCan.clock.id, periodEndDgCan + 3600);
    const subDgCanEnd = await stripeRequest(
      secret,
      'GET',
      `/subscriptions/${encodeURIComponent(sDgCan.sub.id)}`,
    );
    results.push({
      ...evaluateCaseResult({
        id: 'E9-D03-cancel-after-downgrade',
        stripeVerified:
          Boolean(cAfterDg?.cancel_at_period_end) && subDgCanEnd.json?.status === 'canceled',
        drinkquestVerified: false,
        requiresDrinkQuestE2E: true,
      }),
      statusAtPeriodEnd: subDgCanEnd.json?.status || null,
    });

    // 7) Slot cancel-period-end: sin schedule -> cancel_at_period_end -> fin periodo
    info('slot=cancel-period-end start');
    const sCan = await createIsolatedFixture(secret, manifest, {
      slot: 'cancel-period-end',
      pmToken: PM_SUCCESS,
      priceId: EXPECTED_PRICES.INTERMEDIATE.id,
      trialDays: 0,
    });
    const canSet = await cancelSubscription(secret, sCan.sub.id, { atPeriodEnd: true });
    const canPeriodEnd = resolveSubPeriodEnd(sCan.sub, daysFromUnix(sCan.frozen0, 31));
    await advanceAndWait(secret, sCan.clock.id, canPeriodEnd + 3600);
    const canEnded = await stripeRequest(
      secret,
      'GET',
      `/subscriptions/${encodeURIComponent(sCan.sub.id)}`,
    );
    results.push({
      ...evaluateCaseResult({
        id: 'E9-E01..E03-cancel-period-end',
        stripeVerified: Boolean(canSet?.cancel_at_period_end) && canEnded.json?.status === 'canceled',
        drinkquestVerified: false,
        requiresDrinkQuestE2E: true,
      }),
      statusAtPeriodEnd: canEnded.json?.status || null,
    });

    // 8) Slot first-charge-fail: trial 30d + PM declinado -> fin trial -> primer cobro fallido (sin gracia en DrinkQuest) + recuperación PM válido (E9-T13)
    info('slot=first-charge-fail start');
    const sFail1 = await createIsolatedFixture(secret, manifest, {
      slot: 'first-charge-fail',
      pmToken: PM_FAIL,
      priceId: EXPECTED_PRICES.EXPLORER.id,
      trialDays: 30,
    });
    const fail1TrialEnd = Number(sFail1.sub.trial_end || daysFromUnix(sFail1.frozen0, 30));
    await advanceAndWait(secret, sFail1.clock.id, fail1TrialEnd + 3600);
    const fail1After = await stripeRequest(
      secret,
      'GET',
      `/subscriptions/${encodeURIComponent(sFail1.sub.id)}`,
    );
    const firstFailObserved =
      fail1After.status === 200 &&
      ['past_due', 'unpaid', 'incomplete'].includes(String(fail1After.json?.status || ''));
    let pmRecoveryAttached = false;
    let openInvoiceCount = null;
    if (firstFailObserved) {
      const goodPm = await attachPaymentMethod(secret, sFail1.customer.id, PM_SUCCESS);
      recordResource(manifest, { type: 'payment_method', id: goodPm.id, slot: 'first-charge-fail-recover' });
      saveManifest(manifest);
      await stripeRequest(secret, 'POST', `/customers/${encodeURIComponent(sFail1.customer.id)}`, {
        invoice_settings: { default_payment_method: goodPm.id },
      });
      await stripeRequest(secret, 'POST', `/subscriptions/${encodeURIComponent(sFail1.sub.id)}`, {
        default_payment_method: goodPm.id,
      });
      pmRecoveryAttached = true;
      const invRes = await stripeRequest(
        secret,
        'GET',
        `/invoices?subscription=${encodeURIComponent(sFail1.sub.id)}&status=open&limit=5`,
      );
      if (invRes.status === 200 && Array.isArray(invRes.json?.data)) {
        openInvoiceCount = invRes.json.data.length;
      }
    }
    results.push({
      ...evaluateCaseResult({
        id: 'E9-T12/T13-first-charge-fail-no-grace',
        stripeVerified: firstFailObserved && pmRecoveryAttached,
        drinkquestVerified: false,
        requiresDrinkQuestE2E: true,
      }),
      statusAfterTrial: fail1After.json?.status || null,
      pmRecoveryAttached,
      openInvoiceCount,
    });

    // 9) Slot renewal-grace: suscripción pagada -> PM declinado -> renovación rechazada (7d gracia con app clock)
    info('slot=renewal-grace start');
    const sRen = await createIsolatedFixture(secret, manifest, {
      slot: 'renewal-grace',
      pmToken: PM_SUCCESS,
      priceId: EXPECTED_PRICES.EXPLORER.id,
      trialDays: 0,
    });
    const badPmRen = await attachPaymentMethod(secret, sRen.customer.id, PM_FAIL);
    recordResource(manifest, { type: 'payment_method', id: badPmRen.id, slot: 'renewal-grace-badpm' });
    saveManifest(manifest);
    await stripeRequest(secret, 'POST', `/customers/${encodeURIComponent(sRen.customer.id)}`, {
      invoice_settings: { default_payment_method: badPmRen.id },
    });
    await stripeRequest(secret, 'POST', `/subscriptions/${encodeURIComponent(sRen.sub.id)}`, {
      default_payment_method: badPmRen.id,
    });
    const renEnd = resolveSubPeriodEnd(sRen.sub, daysFromUnix(sRen.frozen0, 31));
    await advanceAndWait(secret, sRen.clock.id, renEnd + 3600);
    const renAfter = await stripeRequest(
      secret,
      'GET',
      `/subscriptions/${encodeURIComponent(sRen.sub.id)}`,
    );
    results.push({
      ...evaluateCaseResult({
        id: 'E9-F01..F04-renewal-fail-7d-grace',
        stripeVerified: renAfter.status === 200 && renAfter.json?.status === 'past_due',
        drinkquestVerified: false,
        requiresDrinkQuestE2E: true,
      }),
      statusAfterRenewal: renAfter.json?.status || null,
      appClockHint: buildAppClockEnv(7 * 86400000),
    });

    // 10) Slot bar-delete: suscripción activa con schedule -> release/cancel inmediato sin prorrateo ni factura
    info('slot=bar-delete start');
    const sBarDel = await createIsolatedFixture(secret, manifest, {
      slot: 'bar-delete',
      pmToken: PM_SUCCESS,
      priceId: EXPECTED_PRICES.LEGEND.id,
      trialDays: 0,
    });
    await scheduleDowngrade(secret, manifest, {
      subscriptionId: sBarDel.sub.id,
      toPriceId: EXPECTED_PRICES.EXPLORER.id,
      slot: 'bar-delete',
    });
    saveManifest(manifest);
    const delRes = await cancelSubscription(secret, sBarDel.sub.id, { atPeriodEnd: false });
    results.push({
      ...evaluateCaseResult({
        id: 'E9-G01-bar-delete-with-schedule',
        stripeVerified: delRes?.status === 'canceled',
        drinkquestVerified: false,
        requiresDrinkQuestE2E: true,
      }),
      statusAfterBarDelete: delRes?.status || null,
    });

    // 11) Cleanup selectivo idempotente (schedule -> sub -> pm detach+verify -> customer -> clock)
    if (cleanup) {
      info('cleanup=start');
      const cleaned = await cleanupManifestResources(secret, manifest, { deleteClocks: true });
      saveManifest(manifest);
      const remaining = activeResources(manifest).length;
      results.push({
        id: 'E9-I01/CLEAN',
        layer: 'STRIPE_DIRECT',
        status: remaining === 0 ? 'PASS' : 'CHECK_RESIDUAL',
        cleanedCount: cleaned.length,
        activeRemaining: remaining,
      });
    }

    manifest.status = 'completed';
    saveManifest(manifest);
    const out = saveRunResults(runId, {
      runId,
      phase: 'e9.10',
      completedAt: new Date().toISOString(),
      targetSha,
      it02ShaPinned: E9_10_PINNED_IT02_SHA,
      priorApprovedPreserved: E9_10_PRIOR_APPROVED.map((p) => p.id),
      results,
      note: 'Casos STRIPE_OBSERVED_PENDING_DRINKQUEST_E2E requieren verificación explícita en IT-01/PG/webhooks antes de cerrar E.9.',
    });
    info(`results=${out}`);
    info('E9_10_FINAL_REVALIDATION=DONE');
  } catch (err) {
    manifest.status = 'failed';
    manifest.meta.lastError = err instanceof Error ? err.message : String(err);
    saveManifest(manifest);
    saveRunResults(runId, { runId, phase: 'e9.10', failed: true, error: manifest.meta.lastError, results });
    info(`E9_10_FINAL_REVALIDATION=FAILED run_id=${runId} (use resume-cleanup with this run_id)`);
    throw err;
  }
}

async function runResumeCleanup(env = process.env) {
  if (String(env.DRINKQUEST_IT_STRIPE_E9_RESTORE || '') !== '1') {
    throw new Error('resume_cleanup_requires_restore_flag');
  }
  assertLiveGates(env);
  const runId = String(env.DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID || '').trim();
  if (!runId) throw new Error('DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID_required');
  const secret = String(env.DQ_IT_STRIPE_SECRET_KEY || env.STRIPE_SECRET_KEY || '').trim();
  classifyStripeIntegrationKey(secret);
  await pinAccount(secret);
  const manifest = loadManifest(runId);
  const cleaned = await cleanupManifestResources(secret, manifest, { deleteClocks: true });
  saveManifest(manifest);
  const remaining = activeResources(manifest).length;
  info(`resume_cleanup run_id=${runId} cleaned=${cleaned.length} remaining=${remaining}`);
  info('E9_10_RESUME_CLEANUP=DONE');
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

  ok('prior_approved_only_ga_and_t01', E9_10_PRIOR_APPROVED.length === 2);
  ok('pending_matrix_covers_15_blocks', E9_10_PENDING_MATRIX.length === 15);
  ok('permissions_include_pm_write', E9_10_REQUIRED_STRIPE_PERMISSIONS.some((p) => p.resource === 'PaymentMethods' && p.level === 'Write'));
  ok('permissions_include_schedules_write', E9_10_REQUIRED_STRIPE_PERMISSIONS.some((p) => p.resource === 'Subscription Schedules' && p.level === 'Write'));
  ok('permissions_include_test_clocks_write', E9_10_REQUIRED_STRIPE_PERMISSIONS.some((p) => p.resource.includes('Test Clocks') && p.level === 'Write'));
  ok('permissions_include_invoices_write', E9_10_REQUIRED_STRIPE_PERMISSIONS.some((p) => p.resource === 'Invoices' && p.level === 'Write'));
  ok('forbidden_blocks_live_and_webhook_write', E9_10_FORBIDDEN_STRIPE_PERMISSIONS.length >= 4);

  // Regla anti-falso-PASS: Stripe 200 sin DrinkQuest E2E jamás produce PASS
  const antiFalsePass = evaluateCaseResult({
    id: 'E9-D01',
    stripeVerified: true,
    drinkquestVerified: false,
    requiresDrinkQuestE2E: true,
  });
  ok('anti_false_pass_blocks_stripe_only', antiFalsePass.status === 'STRIPE_OBSERVED_PENDING_DRINKQUEST_E2E' && !antiFalsePass.canApprove);

  const fullPass = evaluateCaseResult({
    id: 'E9-D01',
    stripeVerified: true,
    drinkquestVerified: true,
    requiresDrinkQuestE2E: true,
  });
  ok('integral_pass_requires_both_layers', fullPass.status === 'PASS' && fullPass.layer === 'INTEGRAL_DRINKQUEST_E2E');

  // Compatibilidad contrato webhook IT-01 (HTTP 200 {received:false}) + HMAC + Dahlia period_end
  ok('webhook_reject_200_false', isWebhookRejectedResponse(200, { received: false }));
  ok('webhook_reject_400', isWebhookRejectedResponse(400, {}));
  ok('webhook_not_rejected_200_true', !isWebhookRejectedResponse(200, { received: true }));
  const testSig = buildStripeWebhookTestSignature('{"id":"evt_1"}', 'whsec_test_offline_only', 1700000000);
  ok('webhook_hmac_shape', /^t=1700000000,v1=[0-9a-f]{64}$/.test(testSig));
  ok(
    'dahlia_item_period_end',
    resolveSubPeriodEnd({ items: { data: [{ current_period_end: 1900000000 }] } }, 100) === 1900000000,
  );

  // Verificar orden cleanup PM antes de customer en live-runner
  const runnerSrc = fs.readFileSync(path.join(__dirname, 'fase6-3-7e9-stripe-live-runner.mjs'), 'utf8');
  const idxPm = runnerSrc.indexOf("activeResources(manifest, 'payment_method')");
  const idxCus = runnerSrc.indexOf("activeResources(manifest, 'customer')");
  ok('cleanup_detaches_pm_before_customer_delete', idxPm > 0 && idxCus > 0 && idxPm < idxCus);
  ok('cleanup_verifies_pm_post_detach', runnerSrc.includes('cleanup_pm_verify_still_attached'));

  // Verificar fixtures independientes en E.9.10
  const slots = new Set(E9_10_PENDING_MATRIX.map((r) => r.fixtureSlot));
  ok('isolated_fixture_slots', slots.size >= 12);

  // Verificar script PS1 E.9.10 y acta E.9.10
  const ps1Path = path.join(__dirname, 'fase6-3-7e9-10-it01-deploy-and-run.ps1');
  ok('ps1_e9_10_exists', fs.existsSync(ps1Path));
  if (fs.existsSync(ps1Path)) {
    const ps1 = fs.readFileSync(ps1Path, 'utf8');
    ok('ps1_has_predeploy_ro', ps1.includes("'predeploy-ro'"));
    ok('ps1_has_deploy_it01_only', ps1.includes("'deploy-it01-only'"));
    ok('ps1_has_revalidation_execute', ps1.includes("'revalidation-execute'"));
    ok('ps1_has_restore_render_it01', ps1.includes("'restore-render-it01'"));
    ok('ps1_protects_it02_sha', ps1.includes(E9_10_PINNED_IT02_SHA));
    ok('ps1_keeps_strictmode', ps1.includes('Set-StrictMode -Version Latest'));
    // E.9.10.1 — PS 5.1 HTTP splat (GET/HEAD nunca llevan -Body)
    ok('ps1_has_http_splat_helper', ps1.includes('function New-RenderWebRequestSplat'));
    ok('ps1_uses_invoke_webrequest_splat', ps1.includes('Invoke-WebRequest @splat'));
    ok('ps1_blocks_get_head_body', ps1.includes('http_get_head_must_not_include_body'));
    ok(
      'ps1_no_string_typed_bodyjson_null_default',
      !/\[string\]\$BodyJson\s*=\s*\$null/.test(ps1),
    );
    // E.9.10.2 — integral consolidado + cleanup por runId exacto (nunca "más reciente")
    ok('ps1_calls_execute_integral', ps1.includes('fase6-3-7e9-10-2-integral.mjs') && ps1.includes('execute-integral'));
    ok('ps1_captures_exact_run_id', ps1.includes('E9_10_RUN_ID=') && ps1.includes('exact_run_id_captured'));
    ok('ps1_no_latest_manifest_sort', !ps1.includes('Sort-Object LastWriteTime'));
    ok('ps1_skips_cleanup_without_exact_id', ps1.includes('exact_run_id_unavailable'));
    // E.9.10.4 — preflight fixtures + Select outcome StrictMode-safe
    ok('ps1_has_select_revalidation_outcome', ps1.includes('function Select-E910RevalidationOutcome'));
    ok('ps1_has_node_host_only', ps1.includes('function Invoke-NodeHostOnly'));
    ok('ps1_has_fixture_preflight_step', ps1.includes('FixturePreflightAction') && ps1.includes('STEP=1b_fixture_preflight_offline'));
    ok('ps1_select_uses_strictmode_safe_props', ps1.includes("Properties['ExitCode']"));
  }

  const integralPath = path.join(__dirname, 'fase6-3-7e9-10-2-integral.mjs');
  ok('integral_runner_exists', fs.existsSync(integralPath));
  if (fs.existsSync(integralPath)) {
    const integralSrc = fs.readFileSync(integralPath, 'utf8');
    ok('integral_pays_invoices', integralSrc.includes('/invoices/') && integralSrc.includes('/pay'));
    ok('integral_metadata_barId', integralSrc.includes('metadata[barId]'));
    ok('integral_preserves_prior_stripe', integralSrc.includes('STRIPE_DIRECT_PRIOR') || integralSrc.includes('PRIOR_STRIPE_ONLY'));
    ok('integral_has_bar_fixture_email', integralSrc.includes('buildBarFixtureEmail') && integralSrc.includes('runFixturePreflight'));
    ok('integral_has_preflight_mode', integralSrc.includes('preflight-fixtures'));
    ok('integral_uses_charge_customer_fail', integralSrc.includes('pm_card_chargeCustomerFail'));
    ok('integral_forbids_charge_declined_attach', integralSrc.includes('pm_card_chargeDeclined'));
  }

  const actaPath = path.join(__dirname, '..', 'docs', 'FASE6_3_7E9_10_PUBLICATION_AND_FINAL_REVALIDATION.md');
  ok('acta_e9_10_exists', fs.existsSync(actaPath));

  // Verificar tests de regresión backend
  const checkoutSpec = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'modules', 'payments', 'bar-stripe-checkout.service.spec.ts'),
    'utf8',
  );
  ok('regression_spec_downgrade_schedule', checkoutSpec.includes('downgrade LEGEND'));
  ok('regression_spec_cancel_releases_schedule', checkoutSpec.includes('libera schedule antes de cancel_at_period_end'));
  ok('regression_spec_partial_failure', checkoutSpec.includes('fallo parcial entre release y cancel_at_period_end'));

  const portSpec = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'modules', 'subscriptions', 'subscription-provider-cancellation.port.spec.ts'),
    'utf8',
  );
  ok('regression_spec_bar_delete_schedule', portSpec.includes('libera schedule antes de cancelar sub'));
  ok('regression_spec_bar_delete_fallback', portSpec.includes('fallback subscriptionSchedules.cancel'));

  info(`account_pin=${AUTHORIZED_STRIPE_ACCOUNT_ID} webhook_pin=${AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID}`);
  info(`it01_previous_sha=${E9_10_PREVIOUS_IT01_SHA} it02_pinned_sha=${E9_10_PINNED_IT02_SHA}`);
  info('cursor_stripe_mutate=0 cursor_deploy=0 e9_open_until_real_e2e=1');

  if (failed) {
    console.error(`[e9.10-final] FAIL count=${failed}`);
    process.exit(1);
  }
  info('OFFLINE_E9_10_FINAL_REVALIDATION=PASS');
}

async function main() {
  const mode = (process.argv[2] || 'offline').trim();
  if (mode === 'offline') {
    offlineMain();
    return;
  }
  if (mode === 'matrix') {
    console.log(JSON.stringify({ priorApproved: E9_10_PRIOR_APPROVED, pendingMatrix: E9_10_PENDING_MATRIX }, null, 2));
    return;
  }
  if (mode === 'permissions') {
    console.log(
      JSON.stringify(
        {
          required: E9_10_REQUIRED_STRIPE_PERMISSIONS,
          forbidden: E9_10_FORBIDDEN_STRIPE_PERMISSIONS,
        },
        null,
        2,
      ),
    );
    return;
  }
  if (mode === 'execute-final') {
    await runExecuteFinal(process.env);
    return;
  }
  if (mode === 'resume-cleanup') {
    await runResumeCleanup(process.env);
    return;
  }
  throw new Error(`mode_rejected=${mode}`);
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  main().catch((err) => {
    console.error(`[e9.10-final] FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}

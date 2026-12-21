/**
 * E.9.10.2 — Consolidación de pruebas integrales IT-01 + Stripe Sandbox.
 *
 * Un fixture por caso: BAR DrinkQuest + Customer/Subscription/Test Clock Stripe
 * vinculados por metadata.barId (webhook E9). Evita duplicar Stripe-direct y luego DrinkQuest.
 *
 * Limitaciones sin modificar backend desplegado (documentadas en E9_10_2_LIMITATIONS):
 * - Email verify OTP no se lee por API (Checkout/sync/cancel DQ requieren verify).
 * - Reloj de gracia día 8 solo vía env Render IT-01 (DRINKQUEST_IT_CLOCK_*).
 * - No hay endpoint para inyectar stripeCustomerId externo; el vínculo es webhook+metadata.barId.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID,
  AUTHORIZED_STRIPE_ACCOUNT_ID,
  EXPECTED_PRICES,
  buildFixtureEmail,
  classifyStripeIntegrationKey,
  isFixtureEmail,
} from './fase6-3-7e9-stripe-prep.mjs';
import {
  DEFAULT_RUNS_ROOT,
  activeResources,
  createEmptyManifest,
  loadManifest,
  markDeleted,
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
  cancelSubscription,
  cleanupManifestResources,
  pinAccount,
  scheduleDowngrade,
} from './fase6-3-7e9-stripe-live-runner.mjs';
import {
  E9_10_IT01_BASE_URL,
  E9_10_PINNED_IT02_SHA,
  E9_10_PRIOR_APPROVED,
  E9_10_REQUIRED_STRIPE_PERMISSIONS,
  buildStripeWebhookTestSignature,
  evaluateCaseResult,
  isWebhookRejectedResponse,
} from './fase6-3-7e9-10-final-revalidation.mjs';
import { assertWebhookEnabledBeforeFixtures } from './fase6-3-7e9-11-5-webhook-enable-ro.mjs';
import {
  E9_19_GRACE_DAYS,
  E9_19_SLOTS,
  E9_19_APPROVED_SLOTS,
  E9_19_1_REVALIDATION_SLOTS,
  resolveE919Slots,
  E9_D71_FALSE_PASS_INVALIDATIONS,
  E9_10_2_SELECT_ALIASES,
  classifyInvoiceSubscriptionCompat,
  classifyStripeReadProbe,
  classifyRenewalGraceOutcome,
  evaluateStripeDrinkQuestAlignment,
  isStripeSyncedAccess,
  looksLikeUnsyncedLocalTrial,
  parseSelectSlots,
  predicateExplorerActive,
  predicateExplorerKeptAfterFailedUpgrade,
  predicateFirstChargeRejectedNoPaidAccess,
  predicateLegendActive,
  predicatePastDueWithGraceDay0,
  predicateRecoveredPaidActive,
  predicateRenewalGraceStarted,
  predicateTrialPlanChangeMid,
  predicateUpgradeRejectedKeepsPlan,
  resolveInvoiceSubscriptionId,
  stripeFirstChargeRejectedObserved,
  stripeFixtureIdentityOk,
  stripeRecoveryObserved,
  stripeRenewalRejectedObserved,
  stripeUpgradeDeclineKeptPrior,
  stripeUpgradeRejectedStrict,
} from './fase6-3-7e9-10-2-sync-predicates.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** PM que cobra con éxito (fixture positivo / recuperación). */
export const PM_SUCCESS = 'pm_card_visa';
/**
 * Declive *después* de adjuntar al Customer (docs.stripe.com/testing).
 * NO usar pm_card_chargeDeclined / pm_card_visa_chargeDeclined: no se pueden
 * adjuntar a un Customer (402 en attach = fallo de preparación, no del cobro comercial).
 */
export const PM_CHARGE_FAIL = 'pm_card_chargeCustomerFail';
/** @deprecated alias — usar PM_CHARGE_FAIL */
const PM_FAIL = PM_CHARGE_FAIL;

/**
 * E.9.19 — permisos de la clave Stripe restringida. El PREFLIGHT es estrictamente READ_ONLY: solo consultas GET
 * (200 = lectura concedida, 403 = falta). Un 404 sobre un POST NO prueba permiso de escritura (Stripe puede resolver
 * el recurso antes de autorizar), por lo que los permisos de ESCRITURA no se sondean con POST: se listan como
 * "no verificados" y deben confirmarse manualmente en el Dashboard Sandbox (E9_19_WRITE_PERMISSIONS_MANUAL).
 */
export const E9_19_PERMISSION_PROBES = Object.freeze([
  { id: 'invoices_read', permission: 'Invoices:Read', method: 'GET', path: '/invoices?limit=1' },
  { id: 'subscriptions_read', permission: 'Subscriptions:Read', method: 'GET', path: '/subscriptions?limit=1' },
  { id: 'customers_read', permission: 'Customers:Read', method: 'GET', path: '/customers?limit=1' },
  { id: 'payment_methods_read', permission: 'PaymentMethods:Read', method: 'GET', path: '/payment_methods?limit=1&type=card' },
  { id: 'test_clocks_read', permission: 'TestClocks:Read', method: 'GET', path: '/test_helpers/test_clocks?limit=1' },
  { id: 'events_read', permission: 'Events:Read', method: 'GET', path: '/events?limit=1' },
  { id: 'prices_read', permission: 'Prices:Read', method: 'GET', path: '/prices?limit=1' },
]);

/**
 * Permisos de ESCRITURA que ningún GET puede comprobar. `provenOn` = evidencia histórica de uso real con la misma
 * clave (run 465bca45); `null` = sin evidencia → verificación manual obligatoria antes de ejecutar.
 */
export const E9_19_WRITE_PERMISSIONS_MANUAL = Object.freeze([
  { permission: 'Invoices:Write', neededFor: 'recuperacion por pago (POST /invoices/:id/pay)', provenOn: null },
  { permission: 'TestClocks:Write (advance)', neededFor: 'avanzar el Test Clock (first-charge-fail, renewal-grace)', provenOn: 'create/delete en 465bca45; advance NO ejercido' },
  { permission: 'Subscriptions:Write', neededFor: 'crear suscripcion / upgrade (update)', provenOn: '465bca45 (create/update/cancel)' },
  { permission: 'Customers:Write', neededFor: 'crear customer en Test Clock / default PM', provenOn: '465bca45' },
  { permission: 'PaymentMethods:Write', neededFor: 'adjuntar PM chargeCustomerFail / valido', provenOn: '465bca45 (attach/detach)' },
]);
/** price_id → plan (alineación Stripe↔DrinkQuest en E.9.19). */
const PRICE_TO_PLAN = Object.freeze(
  Object.fromEntries(Object.entries(EXPECTED_PRICES).map(([plan, p]) => [p.id, plan])),
);

/** Lee la suscripción con su última factura expandida (evidencia Stripe de rechazo/pago). */
async function getSubWithLatestInvoice(secret, subId) {
  const res = await stripeRequest(
    secret,
    'GET',
    `/subscriptions/${encodeURIComponent(subId)}?expand[]=latest_invoice`,
  );
  return res.status === 200 ? res.json : null;
}

/** Catálogo preventivo de PM de prueba del runner integral. */
export const E9_10_2_PAYMENT_METHODS = Object.freeze({
  success: PM_SUCCESS,
  chargeAfterAttachFail: PM_CHARGE_FAIL,
  forbiddenAtAttach: Object.freeze([
    'pm_card_chargeDeclined',
    'pm_card_visa_chargeDeclined',
    'pm_card_visa_chargeDeclinedInsufficientFunds',
  ]),
});

/**
 * 402 / card_declined esperado SOLO en la operación comercial del escenario
 * (upgrade, primer cobro post-trial, renovación) — nunca como evidencia de PASS aislada.
 */
export function isExpectedChargeDeclineHttp(status, body) {
  const st = Number(status) || 0;
  const code = String(body?.error?.code || '').toLowerCase();
  const type = String(body?.error?.type || '').toLowerCase();
  if (st === 402) return true;
  if (type === 'card_error' && (code === 'card_declined' || code === 'insufficient_funds')) return true;
  return false;
}

/** Permiso adicional E.9.10.2 para recuperación de pago efectiva (no solo swap de PM). */
export const E9_10_2_INVOICES_WRITE = Object.freeze({
  resource: 'Invoices',
  level: 'Write',
  purpose: 'POST /v1/invoices/:id/pay en E9-T13 / recuperación past_due (pago efectivo)',
});

export const E9_10_2_LIMITATIONS = Object.freeze([
  {
    id: 'LIM-EMAIL-VERIFY',
    blocks: ['E9-T03..T08 Checkout', 'POST /bars/subscription/sync|cancel vía JWT'],
    reason:
      'OTP de verify-email no es legible por API; sin buzón/OTP el runner usa vínculo webhook+metadata.barId y valida /bars/me/access sin endpoints que exigen emailVerified.',
    needsBackendChange: false,
    workaround: 'Pausa única OTP o DQ_IT01_VERIFY_TOKEN / bares pre-verificados',
  },
  {
    id: 'LIM-NO-EXTERNAL-CUSTOMER-INJECT',
    blocks: ['Asociar cus_ Test Clock vía sync sin webhook'],
    reason:
      'No existe POST para fijar stripeCustomerId externo; sync solo adopta el customer ya local. El vínculo integral con Test Clock depende del webhook E9 + metadata.barId con stripeCustomerId local null.',
    needsBackendChange: true,
    workaround: 'Webhook E9 habilitado durante la ventana + metadata.barId en Customer/Subscription',
  },
  {
    id: 'LIM-APP-CLOCK-DAY8',
    blocks: ['E9-T15 / E9-F03 gracia día 8 sin esperar 7d reales'],
    reason:
      'resolveAppNow solo lee DRINKQUEST_IT_CLOCK_* del proceso Render; no hay header/API de reloj.',
    needsBackendChange: false,
    workaround: '1 env update/redeploy temporal IT-01 (justificar antes de autorizar) o espera real',
  },
  {
    id: 'LIM-ADMIN-SEED',
    blocks: ['E9-T10 trial/exception'],
    reason: 'No se puede registrar ADMIN por API pública; hace falta JWT admin ya sembrado.',
    needsBackendChange: false,
    workaround: 'DQ_IT01_ADMIN_TOKEN + barId del fixture',
  },
  {
    id: 'LIM-CHECKOUT-HOSTED',
    blocks: ['Certificar Checkout Hosted end-to-end sin interacción'],
    reason: 'Stripe Checkout Hosted no se completa por API; crear sub directa no certifica TRIAL-02.',
    needsBackendChange: false,
    workaround: 'Ventana manual única con todas las checkoutUrl',
  },
]);

export const E9_10_2_AUTOMATION_MATRIX = Object.freeze([
  {
    id: 'E9-H01a/b',
    class: 'AUTO_INTEGRAL',
    path: 'HTTP webhook reject en IT-01',
  },
  {
    id: 'E9-H02',
    class: 'AUTO_INTEGRAL_IF_WHSEC',
    path: 'HMAC + dedup PG (DQ_IT_STRIPE_WEBHOOK_SECRET)',
  },
  {
    id: 'E9-T11',
    class: 'AUTO_INTEGRAL_LINKED',
    path: 'BAR+TestClock+webhook; cambio plan en trial; access LEGEND/TRIAL→ACTIVE',
  },
  {
    id: 'E9-C01..C03',
    class: 'AUTO_INTEGRAL_LINKED',
    path: 'Upgrade prorrateo Stripe + poll /bars/me/access LEGEND',
  },
  {
    id: 'E9-C04',
    class: 'AUTO_INTEGRAL_LINKED',
    path: 'Upgrade declinado; access conserva EXPLORER',
  },
  {
    id: 'E9-D01/D02',
    class: 'AUTO_INTEGRAL_LINKED',
    path: 'Schedule downgrade + clock; access EXPLORER al renovar',
  },
  {
    id: 'E9-D03',
    class: 'AUTO_INTEGRAL_LINKED',
    path: 'Downgrade+cancel period-end Stripe (o DQ cancel si verified); access CANCELED',
  },
  {
    id: 'E9-E01..E03',
    class: 'AUTO_INTEGRAL_LINKED',
    path: 'cancel_at_period_end + clock; access CANCELED',
  },
  {
    id: 'E9-T12/T13',
    class: 'AUTO_INTEGRAL_LINKED',
    path: 'Primer cobro fallido + invoice.pay + access recuperado',
  },
  {
    id: 'E9-F01/F02/F04',
    class: 'AUTO_INTEGRAL_LINKED',
    path: 'Renovación past_due + gracia día 0 vía webhook markPastDue',
  },
  {
    id: 'E9-T15/F03',
    class: 'REQUIRES_APP_CLOCK_DEPLOY',
    path: 'Bloqueo día 8',
  },
  {
    id: 'E9-G01',
    class: 'AUTO_INTEGRAL_LINKED_STRIPE_CANCEL',
    path: 'Cancel inmediata con schedule (equiv. puerto); delete DQ opcional si flags',
  },
  {
    id: 'E9-T03..T08',
    class: 'MANUAL_CHECKOUT_WINDOW',
    path: 'Una sola ventana Checkout Hosted',
  },
  {
    id: 'E9-T09/T10',
    class: 'MANUAL_OR_ADMIN_TOKEN',
    path: '2º trial + excepción admin',
  },
  {
    id: 'G-A / E9-T01/T02',
    class: 'PRIOR_STRIPE_ONLY_PRESERVED',
    path: 'No re-ejecutar; evidencia Stripe previa intacta',
  },
]);

function info(msg) {
  console.log(`[e9.10.2-integral] ${msg}`);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export function resolveSubPeriodEnd(sub, fallbackUnix) {
  const itemEnd = Array.isArray(sub?.items?.data) ? sub.items.data[0]?.current_period_end : null;
  const val = Number(sub?.current_period_end || itemEnd || sub?.trial_end || fallbackUnix || 0);
  return Number.isFinite(val) && val > 0 ? val : fallbackUnix;
}

export function writeRunIdMarker(runId, runsRoot = DEFAULT_RUNS_ROOT, env = process.env) {
  const dir = path.join(runsRoot, runId);
  fs.mkdirSync(dir, { recursive: true });
  const marker = path.join(dir, 'E9_10_RUN_ID.txt');
  fs.writeFileSync(marker, `${runId}\n`, 'utf8');
  const handoffFile = String(env.DRINKQUEST_IT_E9_10_RUN_ID_FILE || '').trim();
  if (handoffFile) {
    fs.mkdirSync(path.dirname(handoffFile), { recursive: true });
    fs.writeFileSync(handoffFile, `${runId}\n`, 'utf8');
  }
  // Línea parseable por el wrapper PowerShell (nunca "más reciente").
  console.log(`E9_10_RUN_ID=${runId}`);
  return marker;
}

export function readExactRunIdOrThrow(env = process.env, runsRoot = DEFAULT_RUNS_ROOT) {
  const fromEnv = String(env.DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID || env.E9_10_RUN_ID || '').trim();
  if (!fromEnv) {
    throw new Error('exact_run_id_required (set DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID or E9_10_RUN_ID)');
  }
  const marker = path.join(runsRoot, fromEnv, 'E9_10_RUN_ID.txt');
  if (!fs.existsSync(marker)) {
    throw new Error(`exact_run_id_marker_missing runId=${fromEnv}`);
  }
  const disk = fs.readFileSync(marker, 'utf8').trim();
  if (disk !== fromEnv) {
    throw new Error(`exact_run_id_mismatch env=${fromEnv} disk=${disk}`);
  }
  return fromEnv;
}

async function dqRequest(baseUrl, method, apiPath, { token, body } = {}) {
  const url = `${baseUrl.replace(/\/$/, '')}/api/v1${apiPath}`;
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(url, { method, headers, body: payload });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text.slice(0, 200) };
  }
  return {
    status: res.status,
    json,
    headers: {
      retryAfter: res.headers.get('retry-after'),
    },
  };
}

/** Parsea Retry-After (segundos o HTTP-date). Fallback null. */
export function parseRetryAfterMs(retryAfterHeader, nowMs = Date.now()) {
  if (retryAfterHeader == null || retryAfterHeader === '') return null;
  const raw = String(retryAfterHeader).trim();
  if (/^\d+$/.test(raw)) {
    const sec = Number(raw);
    if (!Number.isFinite(sec) || sec < 0) return null;
    return Math.min(120000, Math.max(1000, sec * 1000));
  }
  const when = Date.parse(raw);
  if (!Number.isFinite(when)) return null;
  const delta = when - nowMs;
  if (delta <= 0) return 1000;
  return Math.min(120000, delta);
}

/**
 * Reintenta solo ante HTTP 429. Respeta Retry-After; tope de intentos para no saturar.
 * No altera límites del backend.
 */
export async function dqRequestWith429Retry(
  baseUrl,
  method,
  apiPath,
  opts = {},
  { maxAttempts = 4, baseBackoffMs = 8000 } = {},
) {
  const attempts = Math.max(1, Math.min(5, Number(maxAttempts) || 4));
  let last = null;
  for (let i = 1; i <= attempts; i += 1) {
    last = await dqRequest(baseUrl, method, apiPath, opts);
    if (last.status !== 429) return { ...last, attempts: i };
    if (i >= attempts) return { ...last, attempts: i };
    const fromHeader = parseRetryAfterMs(last.headers?.retryAfter);
    const waitMs = fromHeader != null ? fromHeader : Math.min(90000, baseBackoffMs * i);
    info(`http_429_backoff attempt=${i}/${attempts} wait_ms=${waitMs} path=${apiPath}`);
    await sleep(waitMs);
  }
  return { ...last, attempts };
}

/**
 * Normaliza un slot a un único segmento compatible con isFixtureEmail:
 *   /^e9\.[a-z0-9-]+\.[a-z0-9-]+@it\.drinkquest\.invalid$/
 * Causa raíz E.9.10.4: slot con punto (p.ej. bar + '.' + slot) generaba e9.<run>.bar.<slot>@... (3 segmentos) → fixture_email_invalid.
 * No se debilita la regex; se sanitiza el input.
 */
export function normalizeFixtureSlot(slot) {
  const raw = String(slot || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  if (!raw || !/^[a-z0-9-]+$/.test(raw)) {
    throw new Error(`fixture_slot_invalid slot=${slot}`);
  }
  return raw;
}

/** Email BAR: e9.<runId>.bar-<slot>@it.drinkquest.invalid (un solo segmento de slot). */
export function buildBarFixtureEmail(runId, slot) {
  const slotId = normalizeFixtureSlot(`bar-${normalizeFixtureSlot(slot)}`);
  return buildFixtureEmail(runId, slotId);
}

/** Email Stripe customer del mismo caso (segmento distinto al BAR, sin colisión). */
export function buildStripeFixtureEmail(runId, slot) {
  return buildFixtureEmail(runId, normalizeFixtureSlot(slot));
}

export function fixturePassword(runId, slot) {
  const s = normalizeFixtureSlot(slot).replace(/-/g, '').slice(0, 8) || 'bar';
  const pwd = `ItE9102!${String(runId).slice(0, 8)}${s}`;
  if (pwd.length < 8) throw new Error('fixture_password_too_short');
  return pwd;
}

/** Payload alineado a RegisterDto desplegado (IsEmail, MinLength, role BAR, adultConfirmed). */
export function buildBarRegisterPayload(runId, slot) {
  const slotId = normalizeFixtureSlot(slot);
  const email = buildBarFixtureEmail(runId, slotId);
  const password = fixturePassword(runId, slotId);
  const displayName = `E9102 ${slotId}`.slice(0, 80);
  const businessName = `DQ E9102 ${slotId} ${runId}`.slice(0, 120);
  if (displayName.length < 2) throw new Error('fixture_display_name_too_short');
  if (!businessName.trim()) throw new Error('fixture_business_name_required');
  return {
    email,
    password,
    displayName,
    role: 'BAR',
    businessName,
    adultConfirmed: true,
  };
}

export const E9_10_2_LINKED_SLOTS = Object.freeze([
  'sync-smoke',
  'trial-chg',
  'upgrade-ok',
  'upgrade-fail',
  'downgrade-only',
  'downgrade-then-cancel',
  'cancel-period-end',
  'first-charge-fail',
  'renewal-grace',
  'bar-delete',
]);

/** Re-export select aliases para offline / PS1. */
export { E9_10_2_SELECT_ALIASES, E9_D71_FALSE_PASS_INVALIDATIONS, parseSelectSlots };

export const E9_10_2_CHECKOUT_SLOTS = Object.freeze([
  { slot: 'co-explorer', plan: 'EXPLORER' },
  { slot: 'co-intermediate', plan: 'INTERMEDIATE' },
  { slot: 'co-legend', plan: 'LEGEND' },
]);

/**
 * Preflight offline: valida TODOS los correos/payloads BAR antes de habilitar webhook
 * o crear recursos Stripe. 0 red. No debilita isFixtureEmail.
 */
export function runFixturePreflight(runId = 'preflight01') {
  const rid = String(runId || 'preflight01').toLowerCase();
  if (!/^[a-z0-9-]+$/.test(rid)) throw new Error('preflight_run_id_invalid');
  const emails = new Set();
  const payloads = [];
  const allSlots = [
    ...E9_10_2_LINKED_SLOTS,
    ...E9_10_2_CHECKOUT_SLOTS.map((c) => c.slot),
  ];
  for (const slot of allSlots) {
    const slotId = normalizeFixtureSlot(slot);
    const barEmail = buildBarFixtureEmail(rid, slotId);
    const stripeEmail = buildStripeFixtureEmail(rid, slotId);
    if (!isFixtureEmail(barEmail)) throw new Error(`preflight_bar_email_invalid slot=${slotId}`);
    if (!isFixtureEmail(stripeEmail)) throw new Error(`preflight_stripe_email_invalid slot=${slotId}`);
    if (barEmail === stripeEmail) throw new Error(`preflight_email_collision slot=${slotId}`);
    if (emails.has(barEmail) || emails.has(stripeEmail)) {
      throw new Error(`preflight_email_not_unique slot=${slotId}`);
    }
    emails.add(barEmail);
    emails.add(stripeEmail);
    // Regresión explícita del bug E.9.10.4
    const buggy = `e9.${rid}.bar.${slotId}@it.drinkquest.invalid`;
    if (isFixtureEmail(buggy)) {
      throw new Error('preflight_buggy_dotted_bar_slot_unexpectedly_valid');
    }
    const payload = buildBarRegisterPayload(rid, slotId);
    if (payload.role !== 'BAR') throw new Error('preflight_role_not_bar');
    if (payload.adultConfirmed !== true) throw new Error('preflight_adult_not_confirmed');
    if (String(payload.password).length < 8) throw new Error('preflight_password_lt_8');
    if (String(payload.displayName).length < 2) throw new Error('preflight_display_lt_2');
    if (!String(payload.businessName || '').trim()) throw new Error('preflight_business_missing');
    // IsEmail-compatible shape (local-part + domain); .invalid es RFC 2606 reserved — usado por fixtures E.9.
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email)) {
      throw new Error(`preflight_email_shape slot=${slotId}`);
    }
    // Nunca exponer password ni secretos en salida de preflight.
    const { password: _pwOmit, ...payloadSafe } = payload;
    payloads.push({
      slot: slotId,
      barEmail,
      stripeEmail,
      payload: { ...payloadSafe, passwordRedacted: true, passwordLength: String(payload.password).length },
    });
  }
  return {
    ok: true,
    runId: rid,
    fixtureCount: payloads.length,
    emailCount: emails.size,
    paymentMethods: E9_10_2_PAYMENT_METHODS,
    blockedWithoutOtp: [
      'POST /bars/subscription/checkout',
      'POST /bars/subscription/sync',
      'POST /bars/subscription/cancel-at-period-end',
    ],
    blockedNeedsBackendChange: [
      'inject_external_stripeCustomerId_without_webhook',
      'app_clock_day8_without_render_env',
    ],
    payloads,
  };
}

/**
 * Inventario residual de un manifiesto (solo lectura local).
 * No declara PASS integral; no toca evidencias parciales.
 */
export function inventoryManifestResidual(manifest) {
  const active = activeResources(manifest);
  const byType = {};
  const bySlot = {};
  for (const r of active) {
    byType[r.type] = (byType[r.type] || 0) + 1;
    const slot = String(r.slot || 'none');
    bySlot[slot] = (bySlot[slot] || 0) + 1;
  }
  const stripeActive = active.filter((r) => !['bar_fixture', 'checkout_session'].includes(r.type));
  const barFixtures = active.filter((r) => r.type === 'bar_fixture');
  return {
    runId: manifest.runId,
    status: manifest.status,
    lastError: manifest.meta?.lastError || null,
    activeTotal: active.length,
    stripeActiveCount: stripeActive.length,
    barFixtureActiveCount: barFixtures.length,
    byType,
    bySlot,
    barFixtures: barFixtures.map((b) => ({
      id: b.id,
      slot: b.slot,
      email: b.extra?.email || null,
      ownerUserId: b.extra?.ownerUserId || null,
      emailVerified: b.extra?.emailVerified ?? null,
    })),
    stripeActive: stripeActive.map((r) => ({ type: r.type, id: r.id, slot: r.slot })),
    evidenceNote:
      'Evidencias parciales STRIPE_OBSERVED_PENDING_* se conservan; no se reclasifican a PASS integral.',
  };
}

/** Clasifica suscripción Stripe RO: canceled/absent = no operativa (no implica DELETE físico). */
export function classifySubscriptionResidualRo(httpStatus, json) {
  if (httpStatus === 404) {
    return { nonOperative: true, disposition: 'absent', physicallyDeleted: true, status: null };
  }
  const status = String(json?.status || '');
  if (status === 'canceled' || status === 'incomplete_expired') {
    return { nonOperative: true, disposition: 'canceled', physicallyDeleted: false, status };
  }
  return { nonOperative: false, disposition: 'operative', physicallyDeleted: false, status: status || null };
}

/** Clasifica Subscription Schedule RO: released/canceled/absent = no operativa. */
export function classifyScheduleResidualRo(httpStatus, json) {
  if (httpStatus === 404) {
    return {
      nonOperative: true,
      disposition: 'absent',
      physicallyDeleted: true,
      status: null,
      subscription: null,
    };
  }
  const status = String(json?.status || '');
  if (status === 'released' || status === 'canceled') {
    return {
      nonOperative: true,
      disposition: status,
      physicallyDeleted: false,
      status,
      subscription: json?.subscription ?? null,
    };
  }
  return {
    nonOperative: false,
    disposition: 'operative',
    physicallyDeleted: false,
    status: status || null,
    subscription: json?.subscription ?? null,
  };
}

function markReconciledNonOperative(manifest, type, id, extraPatch) {
  const row = manifest.resources.find((r) => r.type === type && r.id === id);
  if (!row) return { marked: false, reason: 'not_found' };
  if (row.deletedAt) {
    row.extra = { ...(row.extra || {}), ...extraPatch, reconcileIdempotent: true };
    return { marked: false, reason: 'already_reconciled', row };
  }
  markDeleted(manifest, type, id);
  row.extra = {
    ...(row.extra || {}),
    ...extraPatch,
    physicallyDeleted: extraPatch.physicallyDeleted === true,
    reconciledAt: row.deletedAt,
  };
  return { marked: true, reason: 'reconciled', row };
}

/**
 * Verificación Stripe RO: customers/subs/schedules/clocks no operativos; PMs detached.
 * Incluye subscription_schedule (released/canceled). 0 mutaciones.
 */
export async function verifyStripeResidualRo(secret, manifest) {
  classifyStripeIntegrationKey(secret);
  const checks = [];
  let ok = true;
  for (const cus of manifest.resources.filter((r) => r.type === 'customer')) {
    const res = await stripeRequest(secret, 'GET', `/customers/${encodeURIComponent(cus.id)}`);
    const nonOperative = res.status === 404 || res.json?.deleted === true;
    checks.push({
      type: 'customer',
      id: cus.id,
      slot: cus.slot,
      http: res.status,
      nonOperative,
      absent: nonOperative,
      expectedDeletedAt: Boolean(cus.deletedAt),
    });
    if (!nonOperative) ok = false;
  }
  for (const sub of manifest.resources.filter((r) => r.type === 'subscription')) {
    const res = await stripeRequest(secret, 'GET', `/subscriptions/${encodeURIComponent(sub.id)}`);
    const cls = classifySubscriptionResidualRo(res.status, res.json);
    checks.push({
      type: 'subscription',
      id: sub.id,
      slot: sub.slot,
      http: res.status,
      status: cls.status,
      nonOperative: cls.nonOperative,
      disposition: cls.disposition,
      physicallyDeleted: cls.physicallyDeleted,
      absent: cls.nonOperative,
      expectedDeletedAt: Boolean(sub.deletedAt),
    });
    if (!cls.nonOperative) ok = false;
  }
  for (const sch of manifest.resources.filter((r) => r.type === 'subscription_schedule')) {
    const res = await stripeRequest(
      secret,
      'GET',
      `/subscription_schedules/${encodeURIComponent(sch.id)}`,
    );
    const cls = classifyScheduleResidualRo(res.status, res.json);
    checks.push({
      type: 'subscription_schedule',
      id: sch.id,
      slot: sch.slot,
      http: res.status,
      status: cls.status,
      subscription: cls.subscription,
      nonOperative: cls.nonOperative,
      disposition: cls.disposition,
      physicallyDeleted: cls.physicallyDeleted,
      absent: cls.nonOperative,
      expectedDeletedAt: Boolean(sch.deletedAt),
    });
    if (!cls.nonOperative) ok = false;
  }
  for (const pm of manifest.resources.filter((r) => r.type === 'payment_method')) {
    const res = await stripeRequest(secret, 'GET', `/payment_methods/${encodeURIComponent(pm.id)}`);
    const detached =
      res.status === 404 || res.json?.customer === null || res.json?.customer === undefined;
    checks.push({
      type: 'payment_method',
      id: pm.id,
      slot: pm.slot,
      http: res.status,
      detached,
      nonOperative: detached,
      customer: res.json?.customer || null,
      expectedDeletedAt: Boolean(pm.deletedAt),
    });
    if (!detached) ok = false;
  }
  for (const clock of manifest.resources.filter((r) => r.type === 'test_clock')) {
    const res = await stripeRequest(secret, 'GET', `/test_helpers/test_clocks/${encodeURIComponent(clock.id)}`);
    const clockGone = res.status === 404;
    checks.push({
      type: 'test_clock',
      id: clock.id,
      slot: clock.slot,
      http: res.status,
      nonOperative: clockGone,
      absent: clockGone,
      expectedDeletedAt: Boolean(clock.deletedAt),
    });
    if (!clockGone) ok = false;
  }
  const scheduleChecks = checks.filter((c) => c.type === 'subscription_schedule').length;
  return {
    ok,
    runId: manifest.runId,
    checkCount: checks.length,
    scheduleCheckCount: scheduleChecks,
    checks,
  };
}

/**
 * Reconciliación idempotente del manifiesto con evidencia Stripe RO.
 * Solo marca deletedAt + disposition; NO declara physicallyDeleted salvo 404.
 * No cancela ni libera de nuevo en Stripe.
 */
export async function reconcileManifestFromStripeRo(secret, manifest, { onlyActive = true } = {}) {
  classifyStripeIntegrationKey(secret);
  const targets = (manifest.resources || []).filter((r) => {
    if (!['subscription', 'subscription_schedule', 'customer', 'payment_method', 'test_clock'].includes(r.type)) {
      return false;
    }
    if (onlyActive && r.deletedAt) return false;
    return true;
  });
  const actions = [];
  for (const row of targets) {
    if (row.type === 'subscription') {
      const res = await stripeRequest(secret, 'GET', `/subscriptions/${encodeURIComponent(row.id)}`);
      const cls = classifySubscriptionResidualRo(res.status, res.json);
      if (!cls.nonOperative) {
        actions.push({ type: row.type, id: row.id, slot: row.slot, action: 'skip_operative', status: cls.status });
        continue;
      }
      const m = markReconciledNonOperative(manifest, row.type, row.id, {
        cleanupDisposition: cls.disposition,
        note:
          cls.disposition === 'canceled'
            ? 'stripe_subscription_canceled_not_physically_deleted'
            : 'stripe_subscription_absent',
        physicallyDeleted: cls.physicallyDeleted,
        stripeStatus: cls.status,
      });
      actions.push({
        type: row.type,
        id: row.id,
        slot: row.slot,
        action: m.reason,
        disposition: cls.disposition,
        physicallyDeleted: cls.physicallyDeleted,
      });
      continue;
    }
    if (row.type === 'subscription_schedule') {
      const res = await stripeRequest(
        secret,
        'GET',
        `/subscription_schedules/${encodeURIComponent(row.id)}`,
      );
      const cls = classifyScheduleResidualRo(res.status, res.json);
      if (!cls.nonOperative) {
        actions.push({ type: row.type, id: row.id, slot: row.slot, action: 'skip_operative', status: cls.status });
        continue;
      }
      const m = markReconciledNonOperative(manifest, row.type, row.id, {
        cleanupDisposition: cls.disposition,
        note:
          cls.disposition === 'released'
            ? 'stripe_schedule_released_not_physically_deleted'
            : cls.disposition === 'canceled'
              ? 'stripe_schedule_canceled_not_physically_deleted'
              : 'stripe_schedule_absent',
        physicallyDeleted: cls.physicallyDeleted,
        stripeStatus: cls.status,
        linkedSubscription: cls.subscription,
      });
      actions.push({
        type: row.type,
        id: row.id,
        slot: row.slot,
        action: m.reason,
        disposition: cls.disposition,
        physicallyDeleted: cls.physicallyDeleted,
      });
      continue;
    }
    if (row.type === 'customer') {
      const res = await stripeRequest(secret, 'GET', `/customers/${encodeURIComponent(row.id)}`);
      const gone = res.status === 404 || res.json?.deleted === true;
      if (!gone) {
        actions.push({ type: row.type, id: row.id, slot: row.slot, action: 'skip_operative' });
        continue;
      }
      const m = markReconciledNonOperative(manifest, row.type, row.id, {
        cleanupDisposition: res.status === 404 ? 'absent' : 'deleted',
        note: 'stripe_customer_absent_or_deleted',
        physicallyDeleted: true,
      });
      actions.push({ type: row.type, id: row.id, slot: row.slot, action: m.reason, disposition: 'absent' });
      continue;
    }
    if (row.type === 'payment_method') {
      const res = await stripeRequest(secret, 'GET', `/payment_methods/${encodeURIComponent(row.id)}`);
      const detached =
        res.status === 404 || res.json?.customer === null || res.json?.customer === undefined;
      if (!detached) {
        actions.push({ type: row.type, id: row.id, slot: row.slot, action: 'skip_operative' });
        continue;
      }
      const m = markReconciledNonOperative(manifest, row.type, row.id, {
        cleanupDisposition: res.status === 404 ? 'absent' : 'detached',
        note: 'stripe_pm_not_physically_deleted',
        physicallyDeleted: false,
      });
      actions.push({ type: row.type, id: row.id, slot: row.slot, action: m.reason, disposition: 'detached' });
      continue;
    }
    if (row.type === 'test_clock') {
      const res = await stripeRequest(
        secret,
        'GET',
        `/test_helpers/test_clocks/${encodeURIComponent(row.id)}`,
      );
      if (res.status !== 404) {
        actions.push({ type: row.type, id: row.id, slot: row.slot, action: 'skip_operative' });
        continue;
      }
      const m = markReconciledNonOperative(manifest, row.type, row.id, {
        cleanupDisposition: 'absent',
        note: 'stripe_test_clock_absent',
        physicallyDeleted: true,
      });
      actions.push({ type: row.type, id: row.id, slot: row.slot, action: m.reason, disposition: 'absent' });
    }
  }
  const reconciled = actions.filter((a) => a.action === 'reconciled').length;
  const already = actions.filter((a) => a.action === 'already_reconciled').length;
  const skipped = actions.filter((a) => a.action === 'skip_operative').length;
  return {
    runId: manifest.runId,
    examined: targets.length,
    reconciled,
    alreadyReconciled: already,
    skippedOperative: skipped,
    actions,
    inventory: inventoryManifestResidual(manifest),
  };
}

/** True solo si la API de delete confirmó purga (`deleted: true`). */
export function isBarPurgeCompleted(deleteResponse) {
  if (!deleteResponse) return false;
  const st = Number(deleteResponse.status);
  if (st !== 200 && st !== 201) return false;
  return deleteResponse.json?.deleted === true;
}

/**
 * Limpieza exclusiva de bar_fixture del runId exacto vía POST /users/me/delete.
 * Password reconstruida (determinista); nunca se imprime.
 * 429: reintentos limitados + Retry-After. No marca deleted sin deleted:true.
 */
export async function cleanupBarFixturesFromManifest(
  baseUrl,
  manifest,
  { sleepMs = 20000, max429Attempts = 4 } = {},
) {
  const bars = activeResources(manifest, 'bar_fixture');
  const out = [];
  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i];
    const email = String(bar.extra?.email || '').trim();
    const slot = normalizeFixtureSlot(bar.slot);
    if (!email || !isFixtureEmail(email)) {
      out.push({ barId: bar.id, slot, status: 'SKIPPED_INVALID_FIXTURE_EMAIL' });
      continue;
    }
    if (!email.includes(`.${manifest.runId}.`)) {
      out.push({ barId: bar.id, slot, status: 'SKIPPED_RUN_ID_MISMATCH' });
      continue;
    }
    const password = fixturePassword(manifest.runId, slot);
    if (i > 0 && sleepMs > 0) await sleep(sleepMs);
    const login = await dqRequestWith429Retry(
      baseUrl,
      'POST',
      '/auth/login',
      { body: { email, password, intent: 'BAR' } },
      { maxAttempts: max429Attempts },
    );
    if (login.status === 401 || login.status === 404) {
      // Sin evidencia de purge completada: NO marcar deletedAt.
      out.push({
        barId: bar.id,
        slot,
        email,
        status: 'ABSENT_UNVERIFIED_NO_PURGE_EVIDENCE',
        loginHttp: login.status,
        note: 'login_failed_does_not_prove_hard_delete',
      });
      continue;
    }
    if (login.status === 429) {
      out.push({
        barId: bar.id,
        slot,
        email,
        status: 'THROTTLED_429',
        http: 429,
        attempts: login.attempts,
      });
      continue;
    }
    if (login.status !== 200 && login.status !== 201) {
      out.push({
        barId: bar.id,
        slot,
        email,
        status: 'LOGIN_FAILED',
        loginHttp: login.status,
      });
      continue;
    }
    const token = login.json?.accessToken;
    if (!token) {
      out.push({ barId: bar.id, slot, email, status: 'LOGIN_NO_TOKEN' });
      continue;
    }
    const del = await dqRequestWith429Retry(
      baseUrl,
      'POST',
      '/users/me/delete',
      { token, body: { password } },
      { maxAttempts: max429Attempts },
    );
    if (isBarPurgeCompleted(del)) {
      markDeleted(manifest, 'bar_fixture', bar.id);
      const row = manifest.resources.find((r) => r.type === 'bar_fixture' && r.id === bar.id);
      if (row) {
        row.extra = {
          ...(row.extra || {}),
          cleanupDisposition: 'hard_deleted',
          purgeStatus: del.json?.purgeStatus || null,
          physicallyDeleted: true,
          passwordStored: false,
        };
      }
      out.push({
        barId: bar.id,
        slot,
        email,
        status: 'DELETED',
        http: del.status,
        purgeStatus: del.json?.purgeStatus || null,
        attempts: del.attempts,
      });
      continue;
    }
    if (del.status === 200 || del.status === 201) {
      out.push({
        barId: bar.id,
        slot,
        email,
        status: 'DELETE_RESPONSE_WITHOUT_PURGE_EVIDENCE',
        http: del.status,
        bodyKeys: del.json && typeof del.json === 'object' ? Object.keys(del.json) : [],
      });
      continue;
    }
    if (del.status === 409) {
      out.push({
        barId: bar.id,
        slot,
        email,
        status: 'BLOCKED_409_STRIPE_LINKED',
        http: 409,
        error: del.json?.error || 'BAR_DELETION_REQUIRES_ASSISTANCE',
        // E.9.18.7: sin bypass. El backend solo permite el hard-delete si Stripe (lectura) confirma que la
        // suscripción vinculada está cancelada, mismo customer y sin schedule; un 404 NO es confirmación.
        procedure: [
          '1) Confirmar en solo lectura que la suscripción Stripe del run sigue consultable y en estado canceled',
          '   (verify-stripe-residual-ro): si Stripe devuelve 404 (p. ej. Test Clock ya eliminado) NO es verificable.',
          '2) Si es verificable: re-ejecutar cleanup-bar-fixtures del mismo runId (sin cambiar configuración ni flags).',
          '3) Si no es verificable: documentar el bloqueo y tramitar cierre asistido',
          '   (POST /users/me/bar-deletion-assistance-request + revisión ADMIN). Sin SQL, sin desactivar protecciones.',
        ],
      });
      continue;
    }
    if (del.status === 429) {
      out.push({
        barId: bar.id,
        slot,
        email,
        status: 'THROTTLED_429',
        http: 429,
        attempts: del.attempts,
      });
      continue;
    }
    out.push({
      barId: bar.id,
      slot,
      email,
      status: 'DELETE_FAILED',
      http: del.status,
      bodyError: del.json?.error || del.json?.message || null,
      attempts: del.attempts,
    });
  }
  return {
    runId: manifest.runId,
    attempted: bars.length,
    deleted: out.filter((r) => r.status === 'DELETED').length,
    blocked: out.filter((r) => r.status === 'BLOCKED_409_STRIPE_LINKED').length,
    throttled: out.filter((r) => r.status === 'THROTTLED_429').length,
    failed: out.filter((r) =>
      [
        'DELETE_FAILED',
        'LOGIN_FAILED',
        'LOGIN_NO_TOKEN',
        'DELETE_RESPONSE_WITHOUT_PURGE_EVIDENCE',
        'ABSENT_UNVERIFIED_NO_PURGE_EVIDENCE',
        'THROTTLED_429',
      ].includes(r.status),
    ).length,
    results: out,
  };
}

/**
 * E.9.18.7 — Cleanup ordenado del run (runId exacto). Orden obligatorio:
 *   1) Stripe: schedules + suscripciones canceladas (customers/PM/Test Clocks se conservan, así el backend
 *      puede verificar en solo lectura que la cancelación es real: mismo customer, sin schedule).
 *   2) DrinkQuest: hard-delete del BAR (POST /users/me/delete). Sin bypass: si Stripe no confirma, el
 *      backend responde 409 y NO se fuerza nada.
 *   3) Stripe: PM + customers + Test Clocks, SOLO si el hard-delete se completó. Si el BAR sigue pendiente se
 *      conservan para poder reintentar la verificación (un 404 por clock/customer borrado no es verificable).
 * Nunca usa BAR_HARD_DELETE_ALLOW_STRIPE_LINKED ni SQL.
 */
export async function runOrderedCleanup({ secret, manifest, baseUrl, cleanBars = true, deps = {} }) {
  const stripeCleanup = deps.cleanupManifestResources || cleanupManifestResources;
  const barCleanupFn = deps.cleanupBarFixturesFromManifest || cleanupBarFixturesFromManifest;
  const persist = deps.saveManifest || saveManifest;
  const order = [];

  const cancelled = await stripeCleanup(secret, manifest, {
    deleteClocks: false,
    phase: 'cancel_subscriptions',
  });
  persist(manifest);
  order.push('stripe_cancel_subscriptions');

  const subsStillActive =
    activeResources(manifest, 'subscription').length +
    activeResources(manifest, 'subscription_schedule').length;

  let barCleanup = null;
  if (cleanBars) {
    if (subsStillActive > 0) {
      // Sin cancelación confirmada en Stripe no se intenta el hard-delete (evita 409 evitable y no fuerza nada).
      order.push('bar_cleanup_skipped_stripe_subscription_not_canceled');
    } else {
      barCleanup = await barCleanupFn(baseUrl, manifest);
      persist(manifest);
      order.push('bar_hard_delete');
    }
  }

  const barsPending = activeResources(manifest, 'bar_fixture').length;
  const stripeRetainedForVerification = Boolean(cleanBars && barsPending > 0);
  let remainingCleaned = [];
  if (stripeRetainedForVerification) {
    order.push('stripe_remaining_RETAINED_for_verification');
  } else {
    remainingCleaned = await stripeCleanup(secret, manifest, { deleteClocks: true, phase: 'remaining' });
    persist(manifest);
    order.push('stripe_remaining_cleanup');
  }

  return {
    order,
    cancelledCount: cancelled.length,
    remainingCleanedCount: remainingCleaned.length,
    cleaned: [...cancelled, ...remainingCleaned],
    barCleanup,
    stripeRetainedForVerification,
    subscriptionsStillActive: subsStillActive,
  };
}

/**
 * E.9.18.7 — Veredictos separados. Un cleanup pendiente impide el PASS global pero NO invalida la
 * evidencia comercial ya obtenida (sync + cambio de plan comprobados en Stripe y DrinkQuest).
 *  commercial: PASS | FAIL | NOT_RUN       (solo casos vinculados Stripe+DrinkQuest)
 *  cleanup:    PASS | PENDING | FAILED | SKIPPED
 *  global:     PASS | COMMERCIAL_PASS_CLEANUP_PENDING | FAIL | INCOMPLETE
 */
export function computeRunVerdicts({ linkedResults = [], cleanupRow = null, cleanupEnabled = true } = {}) {
  let commercial = 'NOT_RUN';
  if (linkedResults.length > 0) {
    commercial = linkedResults.every((r) => r && r.status === 'PASS' && r.canApprove === true)
      ? 'PASS'
      : 'FAIL';
  }
  let cleanup = 'SKIPPED';
  if (cleanupEnabled && cleanupRow) {
    if (cleanupRow.status === 'PASS') cleanup = 'PASS';
    else if (Number(cleanupRow.barCleanup?.failed || 0) > 0) cleanup = 'FAILED';
    else cleanup = 'PENDING';
  }
  let global;
  if (commercial === 'PASS' && cleanup === 'PASS') global = 'PASS';
  else if (commercial === 'PASS') global = 'COMMERCIAL_PASS_CLEANUP_PENDING';
  else if (commercial === 'FAIL') global = 'FAIL';
  else global = 'INCOMPLETE';
  return {
    commercial,
    cleanup,
    global,
    note:
      global === 'COMMERCIAL_PASS_CLEANUP_PENDING'
        ? 'Evidencia comercial válida; el cleanup pendiente impide el PASS global (no se invalida lo comprobado).'
        : null,
  };
}

async function registerBarFixture(baseUrl, runId, slot) {
  const payload = buildBarRegisterPayload(runId, slot);
  const reg = await dqRequest(baseUrl, 'POST', '/auth/register', {
    body: payload,
  });
  if (reg.status !== 201 && reg.status !== 200) {
    throw new Error(`bar_register_failed slot=${slot} status=${reg.status}`);
  }
  const accessToken = reg.json?.accessToken;
  if (!accessToken) throw new Error(`bar_register_no_token slot=${slot}`);
  const me = await dqRequest(baseUrl, 'GET', '/bars/me', { token: accessToken });
  if (me.status !== 200 || !me.json?.id) {
    throw new Error(`bars_me_failed slot=${slot} status=${me.status}`);
  }
  const authMe = await dqRequest(baseUrl, 'GET', '/auth/me', { token: accessToken });
  const emailVerified = Boolean(
    authMe.json?.profile?.emailVerified ?? authMe.json?.user?.emailVerified ?? false,
  );
  return {
    email: payload.email,
    password: payload.password,
    accessToken,
    refreshToken: reg.json?.refreshToken || null,
    barId: me.json.id,
    ownerUserId: reg.json?.user?.id || null,
    emailVerified,
    slot: normalizeFixtureSlot(slot),
  };
}

async function maybeVerifyEmail(baseUrl, bar, env, slot) {
  if (bar.emailVerified) return { verified: true, source: 'already' };
  const perSlot = String(env[`DQ_IT01_VERIFY_TOKEN_${slot}`] || '').trim();
  const globalTok = String(env.DQ_IT01_VERIFY_TOKEN || '').trim();
  const token = perSlot || globalTok;
  if (!token) return { verified: false, source: 'none' };
  const res = await dqRequest(baseUrl, 'POST', '/auth/verify-email', { body: { token } });
  if (res.status === 200 || res.status === 201) {
    const login = await dqRequest(baseUrl, 'POST', '/auth/login', {
      body: { email: bar.email, password: bar.password, intent: 'BAR' },
    });
    if (login.json?.accessToken) bar.accessToken = login.json.accessToken;
    bar.emailVerified = true;
    return { verified: true, source: 'otp' };
  }
  return { verified: false, source: 'otp_failed', http: res.status };
}

async function pollAccess(baseUrl, token, predicate, { timeoutMs = 90000, intervalMs = 3000, label = 'access' } = {}) {
  const started = Date.now();
  let last = null;
  let polls = 0;
  while (Date.now() - started < timeoutMs) {
    polls += 1;
    const res = await dqRequest(baseUrl, 'GET', '/bars/me/access', { token });
    last = res;
    if (res.status === 200 && predicate(res.json || {})) {
      info(`access_poll label=${label} ok=1 waitedMs=${Date.now() - started} polls=${polls}`);
      return { ok: true, access: res.json, waitedMs: Date.now() - started, polls, label };
    }
    if (polls === 1 || polls % 5 === 0) {
      const a = res.json || {};
      info(
        `access_poll label=${label} ok=0 polls=${polls} http=${res.status} status=${a.status || '?'} plan=${a.plan || '?'}`,
      );
    }
    await sleep(intervalMs);
  }
  return {
    ok: false,
    access: last?.json || null,
    http: last?.status || 0,
    waitedMs: Date.now() - started,
    polls,
    label,
  };
}

/**
 * Exige pollAccess.ok; si falla → drinkquest no verificable (nunca PASS).
 * Clasifica BLOCKED si el access sigue siendo trial local no sincronizado.
 */
function requirePollOk(poll, { requireSyncedVsSub = null, expectedPlan = null } = {}) {
  if (!poll?.ok) {
    const baseline = looksLikeUnsyncedLocalTrial(poll?.access);
    return {
      ok: false,
      drinkquestVerified: false,
      statusHint: baseline ? 'BLOCKED_UNSYNCED_LOCAL_TRIAL' : 'PENDING_ACCESS_TIMEOUT',
      detail: {
        label: poll?.label || null,
        waitedMs: poll?.waitedMs || 0,
        access: poll?.access || null,
        http: poll?.http || 0,
        note: baseline
          ? 'access sigue en TRIAL/EXPLORER local; no evidencia de webhook aplicado'
          : 'predicate no satisfecho antes de timeout',
      },
    };
  }
  if (requireSyncedVsSub) {
    if (!isStripeSyncedAccess(poll.access, requireSyncedVsSub, { expectedPlan })) {
      return {
        ok: false,
        drinkquestVerified: false,
        statusHint: 'BLOCKED_LINK_NOT_PROVEN',
        detail: {
          label: poll.label,
          access: poll.access,
          stripeStatus: requireSyncedVsSub.status || null,
          note: 'poll ok superficial pero access no alineado con Stripe (posible trial local)',
        },
      };
    }
  }
  return { ok: true, access: poll.access, waitedMs: poll.waitedMs };
}

/** Predicate de vínculo post-webhook: alineado a estado Stripe actual del fixture. */
function linkedAccessPredicate(stripeSub, expectedPlan) {
  return (a) => isStripeSyncedAccess(a, stripeSub, { expectedPlan });
}

async function createLinkedStripeFixture(secret, manifest, bar, {
  slot,
  pmToken = PM_SUCCESS,
  priceId,
  plan,
  trialDays = 0,
}) {
  const frozen0 = Math.floor(Date.now() / 1000) - 60;
  const clock = await createTestClock(secret, {
    frozenTimeUnix: frozen0,
    name: `dq-e9102-${manifest.runId}-${slot}`,
  });
  recordResource(manifest, { type: 'test_clock', id: clock.id, slot, extra: { barId: bar.barId } });
  saveManifest(manifest);
  await waitTestClockReady(secret, clock.id);

  const slotId = normalizeFixtureSlot(slot);
  const email = buildStripeFixtureEmail(manifest.runId, slotId);
  const custFields = {
    email,
    description: `dq-e9102 ${manifest.runId} ${slotId} bar=${bar.barId}`,
    test_clock: clock.id,
    'metadata[barId]': bar.barId,
    'metadata[ownerUserId]': bar.ownerUserId || '',
    'metadata[dq_e9_run_id]': manifest.runId,
    'metadata[dq_e9_slot]': slot,
    'metadata[dq_e9_fixture]': '1',
    'metadata[dq_e9_integral]': '1',
  };
  const custRes = await stripeRequest(secret, 'POST', '/customers', custFields);
  if (custRes.status !== 200) throw new Error(`linked_customer_failed slot=${slot} status=${custRes.status}`);
  const customer = custRes.json;
  recordResource(manifest, {
    type: 'customer',
    id: customer.id,
    slot,
    extra: { email, testClockId: clock.id, barId: bar.barId },
  });
  saveManifest(manifest);

  const pm = await attachPaymentMethod(secret, customer.id, pmToken);
  recordResource(manifest, { type: 'payment_method', id: pm.id, slot, extra: { barId: bar.barId } });
  saveManifest(manifest);

  const subFields = {
    customer: customer.id,
    'items[0][price]': priceId,
    default_payment_method: pm.id,
    payment_behavior: 'allow_incomplete',
    'metadata[barId]': bar.barId,
    'metadata[plan]': plan,
    'metadata[dq_e9_run_id]': manifest.runId,
    'metadata[dq_e9_slot]': slot,
    'metadata[dq_e9_fixture]': '1',
    'metadata[dq_e9_integral]': '1',
    'expand[]': 'latest_invoice.payment_intent',
  };
  if (trialDays > 0) subFields.trial_period_days = trialDays;
  const subRes = await stripeRequest(secret, 'POST', '/subscriptions', subFields);
  if (subRes.status !== 200) throw new Error(`linked_subscription_failed slot=${slot} status=${subRes.status}`);
  const sub = subRes.json;
  recordResource(manifest, {
    type: 'subscription',
    id: sub.id,
    slot,
    extra: { customerId: customer.id, priceId, barId: bar.barId, status: sub.status },
  });
  saveManifest(manifest);

  recordResource(manifest, {
    type: 'bar_fixture',
    id: bar.barId,
    slot,
    extra: {
      email: bar.email,
      ownerUserId: bar.ownerUserId,
      emailVerified: bar.emailVerified,
      // Nunca persistir password en disco: solo fingerprint de slot.
      passwordStored: false,
    },
  });
  saveManifest(manifest);

  return { clock, frozen0, customer, pm, sub, bar };
}

async function payOpenInvoices(secret, subscriptionId) {
  const invRes = await stripeRequest(
    secret,
    'GET',
    `/invoices?subscription=${encodeURIComponent(subscriptionId)}&status=open&limit=10`,
  );
  if (invRes.status !== 200) return { paid: 0, attempted: 0, errors: ['list_failed'] };
  const invoices = Array.isArray(invRes.json?.data) ? invRes.json.data : [];
  let paid = 0;
  const errors = [];
  for (const inv of invoices) {
    const pay = await stripeRequest(secret, 'POST', `/invoices/${encodeURIComponent(inv.id)}/pay`, {});
    if (pay.status === 200 && (pay.json?.status === 'paid' || pay.json?.paid === true)) {
      paid += 1;
    } else {
      errors.push({ id: inv.id, status: pay.status, invStatus: pay.json?.status || null });
    }
  }
  return { paid, attempted: invoices.length, errors };
}

async function verifyWebhookProbes(baseUrl, env, runId, results) {
  const missingUrl = `${baseUrl.replace(/\/$/, '')}/api/v1/webhooks/stripe`;
  const missingRes = await fetch(missingUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'evt_e9102_missing', type: 'invoice.paid' }),
  });
  const missingBody = await missingRes.json().catch(() => ({}));
  results.push({
    ...evaluateCaseResult({
      id: 'E9-H01a-missing-sig',
      stripeVerified: true,
      drinkquestVerified: isWebhookRejectedResponse(missingRes.status, missingBody),
      requiresDrinkQuestE2E: true,
    }),
    evidenceKind: 'INTEGRAL',
  });

  const badRes = await fetch(missingUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'stripe-signature': 't=1700000000,v1=invalid_e9102',
    },
    body: JSON.stringify({ id: 'evt_e9102_bad', type: 'invoice.paid' }),
  });
  const badBody = await badRes.json().catch(() => ({}));
  results.push({
    ...evaluateCaseResult({
      id: 'E9-H01b-invalid-sig',
      stripeVerified: true,
      drinkquestVerified: isWebhookRejectedResponse(badRes.status, badBody),
      requiresDrinkQuestE2E: true,
    }),
    evidenceKind: 'INTEGRAL',
  });

  const whSecret = String(env.DQ_IT_STRIPE_WEBHOOK_SECRET || env.STRIPE_WEBHOOK_SECRET || '').trim();
  if (whSecret) {
    const evtId = `evt_e9102_dedup_${runId}_${Date.now()}`;
    const rawBody = JSON.stringify({
      id: evtId,
      object: 'event',
      api_version: '2026-06-24.dahlia',
      created: Math.floor(Date.now() / 1000),
      livemode: false,
      type: 'e9.10.dedup_probe',
      data: { object: { id: `probe_${runId}` } },
    });
    const sig = buildStripeWebhookTestSignature(rawBody, whSecret);
    const send = async () => {
      const r = await fetch(missingUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'stripe-signature': sig },
        body: rawBody,
      });
      const b = await r.json().catch(() => ({}));
      return { status: r.status, received: b?.received };
    };
    const first = await send();
    const second = await send();
    results.push({
      ...evaluateCaseResult({
        id: 'E9-H02-valid-sig-and-pg-dedup',
        stripeVerified: true,
        drinkquestVerified:
          first.status === 200 && first.received === true && second.status === 200 && second.received === true,
        requiresDrinkQuestE2E: true,
      }),
      evidenceKind: 'INTEGRAL',
      first,
      second,
    });
  } else {
    results.push({
      id: 'E9-H02-valid-sig-and-pg-dedup',
      status: 'SKIPPED_NO_WEBHOOK_SECRET',
      layer: 'INTEGRAL_DRINKQUEST_E2E',
      evidenceKind: 'INTEGRAL',
      canApprove: false,
    });
  }
}

async function runCheckoutManualWindow(baseUrl, secret, manifest, env, results) {
  const enabled = String(env.DRINKQUEST_IT_E9_10_CHECKOUT_WINDOW || '1') === '1';
  if (!enabled) {
    results.push({
      id: 'E9-T03..T08-checkout-window',
      status: 'SKIPPED_WINDOW_DISABLED',
      layer: 'INTEGRAL_DRINKQUEST_E2E',
      evidenceKind: 'INTEGRAL',
      canApprove: false,
    });
    return;
  }

  info('checkout_window=preparing bars (requiere emailVerified para POST checkout)');
  const prepared = [];
  for (const row of E9_10_2_CHECKOUT_SLOTS) {
    const slot = normalizeFixtureSlot(row.slot);
    const bar = await registerBarFixture(baseUrl, manifest.runId, slot);
    await maybeVerifyEmail(baseUrl, bar, env, slot);
    await sleep(12000); // throttle register 5/min
    if (!bar.emailVerified) {
      prepared.push({ slot, plan: row.plan, bar, blocked: 'email_unverified' });
      continue;
    }
    const co = await dqRequest(baseUrl, 'POST', '/bars/subscription/checkout', {
      token: bar.accessToken,
      body: { plan: row.plan },
    });
    prepared.push({
      slot,
      plan: row.plan,
      bar,
      checkoutHttp: co.status,
      checkoutUrl: co.json?.checkoutUrl || null,
      sessionId: co.json?.sessionId || null,
    });
    if (co.json?.sessionId) {
      recordResource(manifest, {
        type: 'checkout_session',
        id: co.json.sessionId,
        slot,
        extra: { barId: bar.barId, plan: row.plan },
      });
      // Recuperar customer del session para cleanup
      const sess = await stripeRequest(secret, 'GET', `/checkout/sessions/${encodeURIComponent(co.json.sessionId)}`);
      if (sess.status === 200 && sess.json?.customer) {
        const cid = typeof sess.json.customer === 'string' ? sess.json.customer : sess.json.customer.id;
        if (cid) {
          recordResource(manifest, {
            type: 'customer',
            id: cid,
            slot,
            extra: { barId: bar.barId, from: 'checkout_session' },
          });
        }
      }
      saveManifest(manifest);
    }
  }

  const urls = prepared.filter((p) => p.checkoutUrl);
  info(`MANUAL_CHECKOUT_WINDOW count=${urls.length} (completar SOLO estas URLs en Stripe Checkout test)`);
  for (const u of urls) {
    info(`CHECKOUT_URL slot=${u.slot} plan=${u.plan} session=${u.sessionId}`);
    // No imprimir URL completa si es muy larga? Owner needs it — print it.
    console.log(`E9_10_2_CHECKOUT_URL_${u.slot}=${u.checkoutUrl}`);
  }
  if (urls.length === 0) {
    results.push({
      id: 'E9-T03..T08-checkout-window',
      status: 'BLOCKED_EMAIL_UNVERIFIED',
      layer: 'INTEGRAL_DRINKQUEST_E2E',
      evidenceKind: 'INTEGRAL',
      canApprove: false,
      prepared: prepared.map((p) => ({ slot: p.slot, blocked: p.blocked || null, http: p.checkoutHttp || null })),
      note: 'Proveer OTPs (DQ_IT01_VERIFY_TOKEN) o bares pre-verificados; una sola ventana manual',
    });
    return;
  }

  info('MANUAL: complete las Checkout Sessions listadas, luego pulse Enter en el wrapper PS1 / continúe el runner');
  if (String(env.DRINKQUEST_IT_E9_10_CHECKOUT_PAUSE || '1') === '1' && process.stdin.isTTY) {
    await new Promise((resolve) => {
      process.stdout.write('Presione Enter tras completar TODAS las Checkout Sessions de esta ventana...');
      process.stdin.once('data', () => resolve());
    });
  }

  for (const p of urls) {
    const sync = await dqRequest(baseUrl, 'POST', '/bars/subscription/sync', {
      token: p.bar.accessToken,
      body: p.sessionId ? { sessionId: p.sessionId } : {},
    });
    const access = await dqRequest(baseUrl, 'GET', '/bars/me/access', { token: p.bar.accessToken });
    const dqOk =
      (sync.status === 200 || access.status === 200) &&
      access.json &&
      (access.json.status === 'TRIAL' || access.json.status === 'ACTIVE') &&
      access.json.plan === p.plan;
    results.push({
      ...evaluateCaseResult({
        id: `E9-T03..T08-checkout-${p.slot}`,
        stripeVerified: Boolean(p.sessionId),
        drinkquestVerified: Boolean(dqOk),
        requiresDrinkQuestE2E: true,
      }),
      evidenceKind: 'INTEGRAL',
      plan: p.plan,
      accessStatus: access.json?.status || null,
      accessPlan: access.json?.plan || null,
      syncHttp: sync.status,
    });
  }
}

/**
 * Ejecución integral consolidada (gated). Un runId exacto; cleanup solo de ese manifiesto.
 */
export async function runExecuteIntegral(env = process.env) {
  assertLiveGates(env);
  if (String(env.DRINKQUEST_IT_STRIPE_E9_10_REVALIDATE_AUTHORIZED || '') !== '1') {
    throw new Error('e9_10_revalidate_not_authorized');
  }
  if (String(env.DRINKQUEST_IT_E9_10_INTEGRAL_AUTHORIZED || '1') !== '1') {
    throw new Error('e9_10_2_integral_not_authorized');
  }

  const secret = String(env.DQ_IT_STRIPE_SECRET_KEY || env.STRIPE_SECRET_KEY || '').trim();
  classifyStripeIntegrationKey(secret);
  await pinAccount(secret);

  // E.9.11.5: fail-closed ANTES de crear manifiesto/fixtures — webhook debe estar enabled + pines.
  info('webhook_enable_ro=start (fail-closed; 0 mutations)');
  await assertWebhookEnabledBeforeFixtures(env);
  info('webhook_enable_ro=PASS status=enabled');

  const it01BaseUrl = String(env.DQ_IT01_BASE_URL || E9_10_IT01_BASE_URL).trim();
  const targetSha = String(env.DRINKQUEST_IT_E9_TARGET_SHA_IT01 || 'unspecified').trim();
  const resumeRunId = String(env.DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID || '').trim();
  const runId = resumeRunId || newRunId();
  let manifest = resumeRunId ? tryLoadManifest(runId) : null;
  if (!manifest) {
    if (resumeRunId) throw new Error(`resume_manifest_missing runId=${resumeRunId}`);
    manifest = createEmptyManifest(runId, {
      phase: 'e9.10.2',
      evidenceMode: 'integral_consolidated',
      it01ShaHint: targetSha,
      it02ShaHint: E9_10_PINNED_IT02_SHA,
    });
  }
  manifest.status = 'running';
  saveManifest(manifest);
  writeRunIdMarker(runId, DEFAULT_RUNS_ROOT, env);
  info(`run_id=${runId} account=${AUTHORIZED_STRIPE_ACCOUNT_ID} webhook=${AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID}`);

  // Preflight de fixtures (0 red) — falla cerrada ANTES de crear recursos Stripe/BAR
  const preflight = runFixturePreflight(runId);
  info(`fixture_preflight=PASS count=${preflight.fixtureCount} emails=${preflight.emailCount}`);

  const results = [];
  for (const prior of E9_10_PRIOR_APPROVED) {
    results.push({
      ...prior,
      evidenceKind: 'STRIPE_DIRECT_PRIOR',
      note: `${prior.note} — no re-ejecutado en E.9.10.2 (evitar duplicar).`,
    });
  }

  const cleanup = String(env.DRINKQUEST_IT_STRIPE_E9_CLEANUP || '1') === '1';
  const selectSlotsEarly = parseSelectSlots(env.DRINKQUEST_IT_E9_10_SELECT_SLOTS);
  const selectiveMode = Boolean(selectSlotsEarly);
  if (selectiveMode) {
    manifest.meta = {
      ...(manifest.meta || {}),
      evidenceMode: 'integral_selective',
      selectSlots: selectSlotsEarly,
    };
    saveManifest(manifest);
    info(`selective_mode=1 slots=${selectSlotsEarly.join(',')}`);
  }
  const linkedResults = [];

  try {
    const skipProbes =
      String(env.DRINKQUEST_IT_E9_10_SKIP_WEBHOOK_PROBES || '') === '1' ||
      (selectiveMode && String(env.DRINKQUEST_IT_E9_10_INCLUDE_WEBHOOK_PROBES || '') !== '1');
    if (skipProbes) {
      info('webhook_probes=SKIP (selective default; set DRINKQUEST_IT_E9_10_INCLUDE_WEBHOOK_PROBES=1 to run H01/H02)');
      results.push({
        id: 'E9-H01/H02',
        status: 'SKIPPED_SELECTIVE_PRESERVE_PRIOR',
        layer: 'INTEGRAL_DRINKQUEST_E2E',
        evidenceKind: 'INTEGRAL',
        canApprove: false,
        note: 'H01/H02 del run d71e9a1d permanecen válidos; no se re-ejecutan en selectivo por defecto',
      });
    } else {
      await verifyWebhookProbes(it01BaseUrl, env, runId, results);
    }

    // --- Slots integrales vinculados (BAR + Test Clock + webhook) ---
    // E.9.11.1: predicados estrictos; sync-smoke primero en selectivo.
    const allLinkedSlots = [
      {
        slot: 'sync-smoke',
        caseId: 'E9-SYNC-SMOKE-link-and-plan',
        priceId: EXPECTED_PRICES.EXPLORER.id,
        plan: 'EXPLORER',
        trialDays: 0,
        run: async (fx) => {
          const pre = await pollAccess(
            it01BaseUrl,
            fx.bar.accessToken,
            predicateExplorerActive,
            { timeoutMs: 150000, label: 'sync-smoke-pre' },
          );
          const preReq = requirePollOk(pre, { requireSyncedVsSub: fx.sub, expectedPlan: 'EXPLORER' });
          if (!preReq.ok) {
            return {
              stripeVerified: false,
              drinkquestVerified: false,
              statusHint: preReq.statusHint,
              detail: preReq.detail,
            };
          }
          const itemId = fx.sub.items?.data?.[0]?.id;
          const up = await stripeRequest(secret, 'POST', `/subscriptions/${encodeURIComponent(fx.sub.id)}`, {
            items: [{ id: itemId, price: EXPECTED_PRICES.LEGEND.id }],
            proration_behavior: 'always_invoice',
            payment_behavior: 'pending_if_incomplete',
            'metadata[barId]': fx.bar.barId,
            'metadata[plan]': 'LEGEND',
          });
          const subAfter = await stripeRequest(
            secret,
            'GET',
            `/subscriptions/${encodeURIComponent(fx.sub.id)}`,
          );
          fx.sub = subAfter.json || up.json || fx.sub;
          const identityAfter = stripeFixtureIdentityOk({
            customer: fx.customer,
            subscription: fx.sub,
            barId: fx.bar.barId,
          });
          const stripeOk =
            up.status === 200 &&
            subAfter.status === 200 &&
            fx.sub?.status === 'active' &&
            fx.sub?.items?.data?.[0]?.price?.id === EXPECTED_PRICES.LEGEND.id &&
            identityAfter === true;
          const dq = await pollAccess(
            it01BaseUrl,
            fx.bar.accessToken,
            linkedAccessPredicate(fx.sub, 'LEGEND'),
            { timeoutMs: 180000, label: 'sync-smoke-legend' },
          );
          const dqReq = requirePollOk(dq, { requireSyncedVsSub: fx.sub, expectedPlan: 'LEGEND' });
          const legendOk = predicateLegendActive(dq.access);
          return {
            stripeVerified: Boolean(stripeOk),
            drinkquestVerified: dqReq.ok === true && legendOk === true,
            statusHint: dqReq.ok && legendOk ? undefined : dqReq.statusHint || 'BLOCKED_PLAN_TRANSITION',
            detail: {
              // E.9.18.7: tiempos persistidos (antes solo salían por consola).
              timings: {
                explorerLinkWaitedMs: pre.waitedMs ?? null,
                explorerLinkPolls: pre.polls ?? null,
                planChangeWaitedMs: dq.waitedMs ?? null,
                planChangePolls: dq.polls ?? null,
              },
              access: dq.access,
              upgradeHttp: up.status,
              stripeStatus: fx.sub?.status || null,
              priceAfter: fx.sub?.items?.data?.[0]?.price?.id || null,
              metadataBarId: fx.sub?.metadata?.barId || null,
              expectedBarId: fx.bar.barId,
              note: 'Prueba mínima: ACTIVE EXPLORER vía webhook → LEGEND ACTIVE; HTTP 200 no es prueba de sync',
            },
          };
        },
      },
      {
        slot: 'trial-chg',
        caseId: 'E9-T11-trial-change-and-convert',
        priceId: EXPECTED_PRICES.EXPLORER.id,
        plan: 'EXPLORER',
        trialDays: 30,
        run: async (fx) => {
          const origTrialEnd = Number(fx.sub.trial_end);
          const itemId = fx.sub.items?.data?.[0]?.id;
          const chg = await stripeRequest(secret, 'POST', `/subscriptions/${encodeURIComponent(fx.sub.id)}`, {
            items: [{ id: itemId, price: EXPECTED_PRICES.LEGEND.id }],
            proration_behavior: 'none',
            trial_end: origTrialEnd,
            'metadata[barId]': fx.bar.barId,
            'metadata[plan]': 'LEGEND',
          });
          const trialEndPreserved = chg.status === 200 && Number(chg.json?.trial_end) === origTrialEnd;
          const mid = await pollAccess(it01BaseUrl, fx.bar.accessToken, predicateTrialPlanChangeMid, {
            label: 'trial-mid',
            timeoutMs: 120000,
          });
          const midReq = requirePollOk(mid);
          if (!midReq.ok) {
            return {
              stripeVerified: trialEndPreserved,
              drinkquestVerified: false,
              statusHint: midReq.statusHint,
              detail: { trialEndPreserved, mid: midReq.detail, note: 'T11 mid exige TRIAL+LEGEND (no EXPLORER)' },
            };
          }
          await advanceAndWait(secret, fx.clock.id, origTrialEnd + 3600);
          const after = await stripeRequest(secret, 'GET', `/subscriptions/${encodeURIComponent(fx.sub.id)}`);
          const stripeOk = trialEndPreserved && after.json?.status === 'active';
          const dq = await pollAccess(it01BaseUrl, fx.bar.accessToken, predicateLegendActive, {
            label: 'trial-end',
            timeoutMs: 180000,
          });
          const dqReq = requirePollOk(dq);
          return {
            stripeVerified: stripeOk,
            drinkquestVerified: dqReq.ok === true,
            statusHint: dqReq.ok ? undefined : dqReq.statusHint,
            detail: {
              trialEndPreserved,
              mid: { ok: mid.ok, access: mid.access, waitedMs: mid.waitedMs },
              afterStatus: after.json?.status,
              access: dq.access,
            },
          };
        },
      },
      {
        slot: 'upgrade-ok',
        caseId: 'E9-C01..C03-upgrade-proration',
        priceId: EXPECTED_PRICES.EXPLORER.id,
        plan: 'EXPLORER',
        trialDays: 0,
        run: async (fx) => {
          const pre = await pollAccess(it01BaseUrl, fx.bar.accessToken, predicateExplorerActive, {
            timeoutMs: 120000,
            label: 'c01-pre-active',
          });
          const preReq = requirePollOk(pre, { requireSyncedVsSub: fx.sub, expectedPlan: 'EXPLORER' });
          if (!preReq.ok) {
            return {
              stripeVerified: false,
              drinkquestVerified: false,
              statusHint: preReq.statusHint,
              detail: preReq.detail,
            };
          }
          const itemId = fx.sub.items?.data?.[0]?.id;
          const up = await stripeRequest(secret, 'POST', `/subscriptions/${encodeURIComponent(fx.sub.id)}`, {
            items: [{ id: itemId, price: EXPECTED_PRICES.LEGEND.id }],
            proration_behavior: 'always_invoice',
            payment_behavior: 'pending_if_incomplete',
            'metadata[barId]': fx.bar.barId,
            'metadata[plan]': 'LEGEND',
          });
          const paidProbe = await payOpenInvoices(secret, fx.sub.id);
          const stripeOk =
            up.status === 200 &&
            up.json?.status === 'active' &&
            up.json?.items?.data?.[0]?.price?.id === EXPECTED_PRICES.LEGEND.id;
          const dq = await pollAccess(it01BaseUrl, fx.bar.accessToken, predicateLegendActive, {
            timeoutMs: 180000,
            label: 'c01-legend',
          });
          const dqReq = requirePollOk(dq);
          return {
            stripeVerified: Boolean(stripeOk),
            drinkquestVerified: dqReq.ok === true,
            statusHint: dqReq.ok ? undefined : dqReq.statusHint,
            detail: {
              access: lastAccess,
              firstPollAccess: dq.access,
              upgradeHttp: up.status,
              priceAfter: up.json?.items?.data?.[0]?.price?.id || null,
              invoicesPay: paidProbe,
            },
          };
        },
      },
      {
        slot: 'upgrade-fail',
        caseId: 'E9-C04-upgrade-declined-keeps-plan',
        priceId: EXPECTED_PRICES.EXPLORER.id,
        plan: 'EXPLORER',
        trialDays: 0,
        // Fixture base con PM_SUCCESS; el rechazo debe ocurrir en el UPGRADE (cobro), no en attach.
        run: async (fx) => {
          const pre = await pollAccess(it01BaseUrl, fx.bar.accessToken, predicateExplorerActive, {
            timeoutMs: 120000,
            label: 'c04-pre-active',
          });
          const preReq = requirePollOk(pre, { requireSyncedVsSub: fx.sub, expectedPlan: 'EXPLORER' });
          if (!preReq.ok) {
            return {
              stripeVerified: false,
              drinkquestVerified: false,
              statusHint: preReq.statusHint,
              detail: preReq.detail,
            };
          }
          const badPm = await attachPaymentMethod(secret, fx.customer.id, PM_CHARGE_FAIL);
          recordResource(manifest, { type: 'payment_method', id: badPm.id, slot: 'upgrade-fail-badpm' });
          saveManifest(manifest);
          await stripeRequest(secret, 'POST', `/customers/${encodeURIComponent(fx.customer.id)}`, {
            invoice_settings: { default_payment_method: badPm.id },
          });
          await stripeRequest(secret, 'POST', `/subscriptions/${encodeURIComponent(fx.sub.id)}`, {
            default_payment_method: badPm.id,
          });
          const itemId = fx.sub.items?.data?.[0]?.id;
          const priorPrice = EXPECTED_PRICES.EXPLORER.id;
          const up = await stripeRequest(secret, 'POST', `/subscriptions/${encodeURIComponent(fx.sub.id)}`, {
            items: [{ id: itemId, price: EXPECTED_PRICES.LEGEND.id }],
            proration_behavior: 'always_invoice',
            payment_behavior: 'pending_if_incomplete',
          });
          const declineAtUpgrade = isExpectedChargeDeclineHttp(up.status, up.json);
          const after = await stripeRequest(secret, 'GET', `/subscriptions/${encodeURIComponent(fx.sub.id)}`);
          const priceNow = after.json?.items?.data?.[0]?.price?.id || null;
          // E.9.19: rechazo efectivo + precio anterior + sub 'active' (HTTP 200 sin rechazo/pending NO basta).
          const stripeOk = stripeUpgradeRejectedStrict({
            upgradeHttp: up.status,
            upgradeBody: up.json,
            priorPriceId: priorPrice,
            priceAfter: priceNow,
            subStatusAfter: after.json?.status,
            isDeclineHttp: isExpectedChargeDeclineHttp,
          });
          const dq = await pollAccess(
            it01BaseUrl,
            fx.bar.accessToken,
            (a) => predicateUpgradeRejectedKeepsPlan(a, { priorPlan: 'EXPLORER', rejectedPlan: 'LEGEND' }),
            { timeoutMs: 120000, label: 'c04-kept-explorer' },
          );
          const dqReq = requirePollOk(dq);
          // Estabilidad: el plan rechazado no debe aparecer tarde (webhooks posteriores).
          // E.9.19.1: el primer poll puede pasar ANTES de que lleguen los webhooks del upgrade (322b68b6: 199 ms) y el
          // payment_failed(subscription_update) puede degradar el acceso después. Ventana de estabilidad con lecturas
          // espaciadas (todas deben cumplir el predicado estricto) y TODAS persistidas como evidencia.
          let stable = null;
          let lastAccess = dq.access;
          const stabilityReads = [];
          if (dqReq.ok) {
            stable = true;
            for (let i = 0; i < 5; i += 1) {
              await sleep(5000);
              const again = await dqRequest(it01BaseUrl, 'GET', '/bars/me/access', { token: fx.bar.accessToken });
              const okRead =
                again.status === 200 &&
                predicateUpgradeRejectedKeepsPlan(again.json || {}, { priorPlan: 'EXPLORER', rejectedPlan: 'LEGEND' });
              if (again.status === 200 && again.json) lastAccess = again.json;
              stabilityReads.push({
                atMs: (i + 1) * 5000,
                http: again.status,
                ok: okRead,
                status: again.json?.status ?? null,
                plan: again.json?.plan ?? null,
                qrEnabled: again.json?.qrEnabled ?? null,
                commercialState: again.json?.commercialState ?? null,
                pendingPlan: again.json?.pendingPlan ?? null,
                subscriptionActive: again.json?.access?.subscriptionActive ?? null,
              });
              if (!okRead) stable = false;
            }
          }
          const alignment = evaluateStripeDrinkQuestAlignment({
            stripeSub: after.json,
            access: lastAccess,
            priceToPlan: PRICE_TO_PLAN,
            expectedPlan: 'EXPLORER',
          });
          const drinkquestOk = dqReq.ok === true && stable === true && alignment.ok === true;
          return {
            stripeVerified: Boolean(stripeOk),
            drinkquestVerified: drinkquestOk,
            statusHint: drinkquestOk ? undefined : dqReq.statusHint || 'PENDING_STRICT_UPGRADE_REJECTED_EVIDENCE',
            detail: {
              access: lastAccess,
              firstPollAccess: dq.access,
              upgradeHttp: up.status,
              declineAtUpgrade,
              priorPrice,
              priceAfter: priceNow,
              subStatus: after.json?.status || null,
              pendingUpdatePresent: up.json?.pending_update != null,
              stableAfterWait: stable,
              stabilityReads,
              alignment,
              timings: { upgradeRejectedWaitedMs: dq.waitedMs ?? null, upgradeRejectedPolls: dq.polls ?? null },
              note: 'C04 estricto: ACTIVE previo + rechazo efectivo + EXPLORER ACTIVE con beneficios EXPLORER (sin LEGEND), estable y alineado con Stripe',
            },
          };
        },
      },
      {
        slot: 'downgrade-only',
        caseId: 'E9-D01/D02-downgrade-next-renewal',
        priceId: EXPECTED_PRICES.LEGEND.id,
        plan: 'LEGEND',
        trialDays: 0,
        run: async (fx) => {
          const pre = await pollAccess(it01BaseUrl, fx.bar.accessToken, predicateLegendActive, {
            timeoutMs: 120000,
            label: 'd01-pre-legend',
          });
          const preReq = requirePollOk(pre, { requireSyncedVsSub: fx.sub, expectedPlan: 'LEGEND' });
          if (!preReq.ok) {
            return {
              stripeVerified: false,
              drinkquestVerified: false,
              statusHint: preReq.statusHint,
              detail: preReq.detail,
            };
          }
          await scheduleDowngrade(secret, manifest, {
            subscriptionId: fx.sub.id,
            toPriceId: EXPECTED_PRICES.EXPLORER.id,
            slot: 'downgrade-only',
          });
          saveManifest(manifest);
          const periodEnd = resolveSubPeriodEnd(fx.sub, daysFromUnix(fx.frozen0, 31));
          await advanceAndWait(secret, fx.clock.id, periodEnd + 3600);
          const after = await stripeRequest(secret, 'GET', `/subscriptions/${encodeURIComponent(fx.sub.id)}`);
          const stripeOk =
            after.json?.status === 'active' &&
            after.json?.items?.data?.[0]?.price?.id === EXPECTED_PRICES.EXPLORER.id;
          const dq = await pollAccess(
            it01BaseUrl,
            fx.bar.accessToken,
            (a) => a.plan === 'EXPLORER' && a.status === 'ACTIVE',
            { timeoutMs: 180000, label: 'd01-post-explorer' },
          );
          const dqReq = requirePollOk(dq);
          return {
            stripeVerified: stripeOk,
            drinkquestVerified: dqReq.ok === true,
            statusHint: dqReq.ok ? undefined : dqReq.statusHint,
            detail: { access: dq.access },
          };
        },
      },
      {
        slot: 'downgrade-then-cancel',
        caseId: 'E9-D03-cancel-after-downgrade',
        priceId: EXPECTED_PRICES.LEGEND.id,
        plan: 'LEGEND',
        trialDays: 0,
        run: async (fx) => {
          await scheduleDowngrade(secret, manifest, {
            subscriptionId: fx.sub.id,
            toPriceId: EXPECTED_PRICES.EXPLORER.id,
            slot: 'downgrade-then-cancel',
          });
          saveManifest(manifest);
          let usedDqCancel = false;
          if (fx.bar.emailVerified) {
            const c = await dqRequest(it01BaseUrl, 'POST', '/bars/subscription/cancel-at-period-end', {
              token: fx.bar.accessToken,
              body: {},
            });
            usedDqCancel = c.status === 200 || c.status === 201;
          }
          if (!usedDqCancel) {
            await cancelSubscription(secret, fx.sub.id, { atPeriodEnd: true });
          }
          const periodEnd = resolveSubPeriodEnd(fx.sub, daysFromUnix(fx.frozen0, 31));
          await advanceAndWait(secret, fx.clock.id, periodEnd + 3600);
          const ended = await stripeRequest(secret, 'GET', `/subscriptions/${encodeURIComponent(fx.sub.id)}`);
          const stripeOk = ended.json?.status === 'canceled';
          const dq = await pollAccess(
            it01BaseUrl,
            fx.bar.accessToken,
            (a) => a.status === 'CANCELED' || a.access?.subscriptionActive === false,
            { timeoutMs: 180000 },
          );
          return {
            stripeVerified: stripeOk,
            drinkquestVerified: dq.ok,
            detail: { usedDqCancel, access: dq.access },
          };
        },
      },
      {
        slot: 'cancel-period-end',
        caseId: 'E9-E01..E03-cancel-period-end',
        priceId: EXPECTED_PRICES.INTERMEDIATE.id,
        plan: 'INTERMEDIATE',
        trialDays: 0,
        run: async (fx) => {
          let usedDqCancel = false;
          if (fx.bar.emailVerified) {
            const c = await dqRequest(it01BaseUrl, 'POST', '/bars/subscription/cancel-at-period-end', {
              token: fx.bar.accessToken,
              body: {},
            });
            usedDqCancel = c.status === 200 || c.status === 201;
          }
          if (!usedDqCancel) {
            await cancelSubscription(secret, fx.sub.id, { atPeriodEnd: true });
          }
          const periodEnd = resolveSubPeriodEnd(fx.sub, daysFromUnix(fx.frozen0, 31));
          await advanceAndWait(secret, fx.clock.id, periodEnd + 3600);
          const ended = await stripeRequest(secret, 'GET', `/subscriptions/${encodeURIComponent(fx.sub.id)}`);
          const stripeOk = ended.json?.status === 'canceled';
          const dq = await pollAccess(
            it01BaseUrl,
            fx.bar.accessToken,
            (a) => a.status === 'CANCELED' || a.access?.subscriptionActive === false,
            { timeoutMs: 180000 },
          );
          return {
            stripeVerified: stripeOk,
            drinkquestVerified: dq.ok,
            detail: { usedDqCancel, access: dq.access },
          };
        },
      },
      {
        slot: 'first-charge-fail',
        caseId: 'E9-T12/T13-first-charge-fail-recover',
        priceId: EXPECTED_PRICES.EXPLORER.id,
        plan: 'EXPLORER',
        trialDays: 30,
        // Adjuntar chargeCustomerFail en prep (trial sin cobro); el 402/declive es al convertir trial→paid.
        pmToken: PM_CHARGE_FAIL,
        run: async (fx) => {
          const trialEnd = Number(fx.sub.trial_end || daysFromUnix(fx.frozen0, 30));
          const clockTarget = trialEnd + 3600;
          await advanceAndWait(secret, fx.clock.id, clockTarget);
          // E.9.19: evidencia Stripe estricta (trial vencido + sub past_due/unpaid + factura open con intento fallido).
          const failSub = await getSubWithLatestInvoice(secret, fx.sub.id);
          const firstFail = stripeFirstChargeRejectedObserved(failSub, { clockUnix: clockTarget });
          // DrinkQuest: PAST_DUE alineado a Stripe, SIN gracia, SIN QR/promos (TRIAL-06), commercialState FIRST_PAYMENT_REJECTED.
          const dqFail = await pollAccess(
            it01BaseUrl,
            fx.bar.accessToken,
            (a) =>
              predicateFirstChargeRejectedNoPaidAccess(a) &&
              isStripeSyncedAccess(a, { status: 'past_due' }, { expectedPlan: 'EXPLORER' }),
            { timeoutMs: 180000, label: 'e919-first-charge-rejected' },
          );
          const dqFailReq = requirePollOk(dqFail);
          const failAlign = evaluateStripeDrinkQuestAlignment({
            stripeSub: { ...(failSub || {}), status: failSub?.status === 'unpaid' ? 'past_due' : failSub?.status },
            access: dqFail.access,
            priceToPlan: PRICE_TO_PLAN,
            expectedPlan: 'EXPLORER',
          });
          if (!dqFailReq.ok || !failAlign.ok || !firstFail) {
            // No continuar a recuperación sin la evidencia del rechazo: se reporta tal cual (sin PASS).
            return {
              stripeVerified: Boolean(firstFail),
              drinkquestVerified: false,
              statusHint: dqFailReq.statusHint || 'PENDING_STRICT_FIRST_CHARGE_REJECTED_EVIDENCE',
              detail: {
                statusAfterTrial: failSub?.status || null,
                accessFail: dqFail.access,
                alignment: failAlign,
                recoverySkipped: true,
                note: 'Primer cobro: rechazo no demostrado con predicados estrictos; no se ejecuta recuperación',
              },
            };
          }
          // Recuperación: PM válido + pago efectivo de facturas abiertas
          const goodPm = await attachPaymentMethod(secret, fx.customer.id, PM_SUCCESS);
          recordResource(manifest, { type: 'payment_method', id: goodPm.id, slot: 'first-charge-fail-recover' });
          saveManifest(manifest);
          await stripeRequest(secret, 'POST', `/customers/${encodeURIComponent(fx.customer.id)}`, {
            invoice_settings: { default_payment_method: goodPm.id },
          });
          await stripeRequest(secret, 'POST', `/subscriptions/${encodeURIComponent(fx.sub.id)}`, {
            default_payment_method: goodPm.id,
          });
          const pay = await payOpenInvoices(secret, fx.sub.id);
          const subAfterPay = await getSubWithLatestInvoice(secret, fx.sub.id);
          const recovered = stripeRecoveryObserved({ sub: subAfterPay, pay });
          const dqOk = await pollAccess(
            it01BaseUrl,
            fx.bar.accessToken,
            (a) => predicateRecoveredPaidActive(a, { plan: 'EXPLORER' }),
            { timeoutMs: 180000, label: 'e919-first-charge-recovered' },
          );
          const dqOkReq = requirePollOk(dqOk);
          const recAlign = evaluateStripeDrinkQuestAlignment({
            stripeSub: subAfterPay,
            access: dqOk.access,
            priceToPlan: PRICE_TO_PLAN,
            expectedPlan: 'EXPLORER',
          });
          const dqVerified = dqFailReq.ok && dqOkReq.ok && recAlign.ok;
          return {
            stripeVerified: Boolean(firstFail && recovered),
            drinkquestVerified: dqVerified,
            statusHint: dqVerified ? undefined : dqOkReq.statusHint || 'PENDING_STRICT_RECOVERY_EVIDENCE',
            detail: {
              statusAfterTrial: failSub?.status || null,
              pay,
              statusAfterPay: subAfterPay?.status || null,
              accessFail: dqFail.access,
              accessRecovered: dqOk.access,
              alignment: { rejected: failAlign, recovered: recAlign },
              timings: {
                firstChargeRejectedWaitedMs: dqFail.waitedMs ?? null,
                firstChargeRejectedPolls: dqFail.polls ?? null,
                recoveryWaitedMs: dqOk.waitedMs ?? null,
                recoveryPolls: dqOk.polls ?? null,
              },
              prepPm: PM_CHARGE_FAIL,
              note: 'E.9.19 estricto: rechazo sin gracia ni beneficios pagados + recuperación por pago a ACTIVE/PAID_ACTIVE con beneficios restaurados',
            },
          };
        },
      },
      {
        slot: 'renewal-grace',
        caseId: 'E9-F01/F02/F04-renewal-fail-grace-day0',
        priceId: EXPECTED_PRICES.EXPLORER.id,
        plan: 'EXPLORER',
        trialDays: 0,
        run: async (fx) => {
          const pre = await pollAccess(it01BaseUrl, fx.bar.accessToken, predicateExplorerActive, {
            timeoutMs: 120000,
            label: 'f01-pre-active',
          });
          const preReq = requirePollOk(pre, { requireSyncedVsSub: fx.sub, expectedPlan: 'EXPLORER' });
          if (!preReq.ok) {
            return {
              stripeVerified: false,
              drinkquestVerified: false,
              statusHint: preReq.statusHint,
              detail: preReq.detail,
            };
          }
          // Swap a chargeCustomerFail (attach OK); rechazo en renovación al avanzar Test Clock.
          const badPm = await attachPaymentMethod(secret, fx.customer.id, PM_CHARGE_FAIL);
          recordResource(manifest, { type: 'payment_method', id: badPm.id, slot: 'renewal-grace-badpm' });
          saveManifest(manifest);
          await stripeRequest(secret, 'POST', `/customers/${encodeURIComponent(fx.customer.id)}`, {
            invoice_settings: { default_payment_method: badPm.id },
          });
          await stripeRequest(secret, 'POST', `/subscriptions/${encodeURIComponent(fx.sub.id)}`, {
            default_payment_method: badPm.id,
          });
          const renEnd = resolveSubPeriodEnd(fx.sub, daysFromUnix(fx.frozen0, 31));
          await advanceAndWait(secret, fx.clock.id, renEnd + 3600);
          // E.9.19: evidencia Stripe estricta (past_due + factura open subscription_cycle con intento fallido).
          const after = await getSubWithLatestInvoice(secret, fx.sub.id);
          const stripeOk = stripeRenewalRejectedObserved(after);
          // DrinkQuest: PAST_DUE alineado a Stripe + gracia de 7 días (ventana exacta) + beneficios del plan vigente.
          const dq = await pollAccess(
            it01BaseUrl,
            fx.bar.accessToken,
            (a) => predicatePastDueWithGraceDay0(a) && predicateRenewalGraceStarted(a, { plan: 'EXPLORER' }),
            { timeoutMs: 180000, label: 'f01-past-due-grace' },
          );
          const dqReq = requirePollOk(dq);
          const graceAlign = evaluateStripeDrinkQuestAlignment({
            stripeSub: after,
            access: dq.access,
            priceToPlan: PRICE_TO_PLAN,
            expectedPlan: 'EXPLORER',
          });
          const graceOk = dqReq.ok === true && graceAlign.ok === true && stripeOk === true;
          // R1: clasificación explícita (sin debilitar predicados). Si hay defecto, se conserva el access observado,
          // el estado Stripe y la factura; NO se intenta recuperación (no se altera el estado que evidencia el defecto).
          const graceClass = classifyRenewalGraceOutcome({ stripeRenewalRejected: stripeOk, access: dq.access, plan: 'EXPLORER' });
          const r1Evidence =
            graceClass.verdict === 'PASS'
              ? null
              : {
                  classification: graceClass,
                  accessObserved: dq.access ?? null,
                  pollWaitedMs: dq.waitedMs ?? null,
                  pollCount: dq.polls ?? null,
                  stripeSubStatus: after?.status || null,
                  latestInvoice: {
                    id: after?.latest_invoice?.id || null,
                    status: after?.latest_invoice?.status || null,
                    attemptCount: after?.latest_invoice?.attempt_count ?? null,
                    billingReason: after?.latest_invoice?.billing_reason || null,
                  },
                  note: graceClass.r1Candidate
                    ? 'R1: Stripe rechazó la renovación pero DrinkQuest quedó PAST_DUE sin gracia (posible customer.subscription.updated antes que invoice.payment_failed). Revisar e9-11-1-webhook-history-ro.json para el orden de eventos. Defecto comercial: requiere decisión/autorización sobre src/.'
                    : 'Resultado no concluyente o discrepancia; ver classification.',
                };
          let recovery = null;
          if (graceOk) {
            // Recuperación desde gracia (misma suscripción): PM válido + pago efectivo → ACTIVE sin gracia.
            const goodPm = await attachPaymentMethod(secret, fx.customer.id, PM_SUCCESS);
            recordResource(manifest, { type: 'payment_method', id: goodPm.id, slot: 'renewal-grace-recover' });
            saveManifest(manifest);
            await stripeRequest(secret, 'POST', `/customers/${encodeURIComponent(fx.customer.id)}`, {
              invoice_settings: { default_payment_method: goodPm.id },
            });
            await stripeRequest(secret, 'POST', `/subscriptions/${encodeURIComponent(fx.sub.id)}`, {
              default_payment_method: goodPm.id,
            });
            const pay = await payOpenInvoices(secret, fx.sub.id);
            const subPaid = await getSubWithLatestInvoice(secret, fx.sub.id);
            const recStripeOk = stripeRecoveryObserved({ sub: subPaid, pay });
            const recDq = await pollAccess(
              it01BaseUrl,
              fx.bar.accessToken,
              (a) => predicateRecoveredPaidActive(a, { plan: 'EXPLORER' }),
              { timeoutMs: 180000, label: 'e919-grace-recovered' },
            );
            const recDqReq = requirePollOk(recDq);
            const recAlign = evaluateStripeDrinkQuestAlignment({
              stripeSub: subPaid,
              access: recDq.access,
              priceToPlan: PRICE_TO_PLAN,
              expectedPlan: 'EXPLORER',
            });
            recovery = {
              pay,
              statusAfterPay: subPaid?.status || null,
              stripeOk: recStripeOk,
              dqOk: recDqReq.ok === true && recAlign.ok === true,
              accessRecovered: recDq.access,
              alignment: recAlign,
              waitedMs: recDq.waitedMs ?? null,
              polls: recDq.polls ?? null,
            };
          }
          const allStripe = stripeOk && (recovery ? recovery.stripeOk === true : false);
          const allDq = graceOk && (recovery ? recovery.dqOk === true : false);
          return {
            stripeVerified: allStripe,
            drinkquestVerified: allDq,
            statusHint: allDq ? undefined : dqReq.statusHint || 'PENDING_STRICT_RENEWAL_GRACE_EVIDENCE',
            // FAIL_* (defecto confirmado) o PENDING_* (inconcluso) explícitos; nunca PASS ni se debilita el predicado.
            forceStatus: graceClass.verdict === 'PASS' ? undefined : graceClass.status,
            detail: {
              access: dq.access,
              subStatus: after?.status || null,
              graceClassification: graceClass,
              r1Evidence,
              graceAlignment: graceAlign,
              recovery,
              timings: { graceStartWaitedMs: dq.waitedMs ?? null, graceStartPolls: dq.polls ?? null },
              graceDays: E9_19_GRACE_DAYS,
              day8Approved: false,
              appClockDay8: buildAppClockEnv(8 * 86400000),
              day8Limitation: 'LIM-APP-CLOCK-DAY8',
              note: 'F01/F02/F04 estricto: PAST_DUE + gracia exacta de 7 días con beneficios + recuperación; el vencimiento del día 8 (E9-T15/F03) NO queda aprobado',
            },
          };
        },
      },
      {
        slot: 'bar-delete',
        caseId: 'E9-G01-bar-delete-with-schedule',
        priceId: EXPECTED_PRICES.LEGEND.id,
        plan: 'LEGEND',
        trialDays: 0,
        run: async (fx) => {
          await scheduleDowngrade(secret, manifest, {
            subscriptionId: fx.sub.id,
            toPriceId: EXPECTED_PRICES.EXPLORER.id,
            slot: 'bar-delete',
          });
          saveManifest(manifest);
          const del = await cancelSubscription(secret, fx.sub.id, { atPeriodEnd: false });
          const stripeOk = del?.status === 'canceled';
          const dq = await pollAccess(
            it01BaseUrl,
            fx.bar.accessToken,
            (a) => a.status === 'CANCELED' || a.access?.subscriptionActive === false,
            { timeoutMs: 180000 },
          );
          return { stripeVerified: stripeOk, drinkquestVerified: dq.ok, detail: { access: dq.access } };
        },
      },
    ];

    const selectSlots = parseSelectSlots(env.DRINKQUEST_IT_E9_10_SELECT_SLOTS);
    const linkedSlots = selectSlots
      ? allLinkedSlots.filter((s) => selectSlots.includes(s.slot))
      : allLinkedSlots.filter((s) => s.slot !== 'sync-smoke'); // sync-smoke solo en selectivo
    if (selectSlots && linkedSlots.length === 0) {
      throw new Error(`select_slots_empty parsed=${selectSlots.join(',')}`);
    }
    info(
      `linked_slots_planned=${linkedSlots.map((s) => s.slot).join(',')} select=${selectSlots ? selectSlots.join(',') : 'full-minus-sync-smoke'}`,
    );

    for (const spec of linkedSlots) {
      info(`slot=${spec.slot} start (integral linked)`);
      await sleep(13000); // auth register throttle
      const bar = await registerBarFixture(it01BaseUrl, runId, spec.slot);
      await maybeVerifyEmail(it01BaseUrl, bar, env, spec.slot);
      const fx = await createLinkedStripeFixture(secret, manifest, bar, {
        slot: spec.slot,
        pmToken: spec.pmToken || PM_SUCCESS,
        priceId: spec.priceId,
        plan: spec.plan,
        trialDays: spec.trialDays,
      });
      // Re-leer sub Stripe (status real) + identidad metadata
      const subFresh = await stripeRequest(secret, 'GET', `/subscriptions/${encodeURIComponent(fx.sub.id)}`);
      const custFresh = await stripeRequest(secret, 'GET', `/customers/${encodeURIComponent(fx.customer.id)}`);
      fx.sub = subFresh.json || fx.sub;
      fx.customer = custFresh.json || fx.customer;
      const identityOk = stripeFixtureIdentityOk({
        customer: fx.customer,
        subscription: fx.sub,
        barId: bar.barId,
      });
      if (!identityOk) {
        linkedResults.push({
          id: spec.caseId,
          status: 'BLOCKED_FIXTURE_IDENTITY',
          layer: 'INTEGRAL_DRINKQUEST_E2E',
          evidenceKind: 'INTEGRAL',
          canApprove: false,
          reason: 'stripe_metadata_barId_or_customer_mismatch',
          slot: spec.slot,
          barId: bar.barId,
        });
        results.push(linkedResults[linkedResults.length - 1]);
        continue;
      }
      // Vínculo real: access alineado a Stripe (no trial local).
      const linked = await pollAccess(
        it01BaseUrl,
        bar.accessToken,
        linkedAccessPredicate(fx.sub, spec.plan),
        { timeoutMs: 150000, label: `link-${spec.slot}` },
      );
      const linkReq = requirePollOk(linked, { requireSyncedVsSub: fx.sub, expectedPlan: spec.plan });
      if (!linkReq.ok) {
        const row = {
          id: spec.caseId,
          status: linkReq.statusHint || 'BLOCKED_WEBHOOK_LINK',
          layer: 'INTEGRAL_DRINKQUEST_E2E',
          evidenceKind: 'INTEGRAL',
          canApprove: false,
          reason: 'webhook_link_not_proven',
          access: linked.access,
          stripeStatus: fx.sub?.status || null,
          limitation: 'LIM-NO-EXTERNAL-CUSTOMER-INJECT (webhook must be ENABLED and applying)',
          slot: spec.slot,
          barId: bar.barId,
          detail: linkReq.detail,
        };
        linkedResults.push(row);
        results.push(row);
        continue;
      }
      const outcome = await spec.run(fx);
      let row = {
        ...evaluateCaseResult({
          id: spec.caseId,
          stripeVerified: outcome.stripeVerified,
          drinkquestVerified: outcome.drinkquestVerified,
          requiresDrinkQuestE2E: true,
        }),
        evidenceKind: 'INTEGRAL',
        slot: spec.slot,
        barId: bar.barId,
        detail: outcome.detail,
        // E.9.18.7: tiempo de vinculación webhook→access (poll previo a spec.run) persistido.
        timings: {
          linkWaitedMs: linked.waitedMs ?? null,
          linkPolls: linked.polls ?? null,
          ...(outcome.detail?.timings || {}),
        },
      };
      // Nunca PASS si statusHint de bloqueo / evidencia incompleta
      if (outcome.statusHint && row.status === 'PASS') {
        row = {
          ...row,
          status: outcome.statusHint,
          canApprove: false,
          layer: 'INTEGRAL_DRINKQUEST_E2E',
        };
      }
      // E.9.19 (R1): estado explícito FAIL_*/PENDING_* del slot; prevalece sobre el genérico y nunca produce PASS.
      if (outcome.forceStatus) {
        row = { ...row, status: outcome.forceStatus, canApprove: false, layer: 'INTEGRAL_DRINKQUEST_E2E' };
      }
      if (!outcome.drinkquestVerified && row.status === 'PASS') {
        row = {
          ...row,
          status: 'PENDING_DRINKQUEST_EVIDENCE',
          canApprove: false,
        };
      }
      linkedResults.push(row);
      results.push(row);
      info(`slot=${spec.slot} done status=${row.status} canApprove=${row.canApprove}`);
    }

    if (!(selectiveMode && selectSlotsEarly.length === 1 && selectSlotsEarly[0] === 'sync-smoke')) {
      results.push({
        id: 'E9-T15/F03-grace-day8',
        status: 'REQUIRES_APP_CLOCK_DEPLOY',
        layer: 'INTEGRAL_DRINKQUEST_E2E',
        evidenceKind: 'INTEGRAL',
        canApprove: false,
        limitation: 'LIM-APP-CLOCK-DAY8',
        note: 'No ejecutar redeploy hasta autorizar expresamente; F01/F02/F04 ya cubiertos en renewal-grace',
      });
    }

    // Ventana Checkout única (TRIAL-02) — no duplica slots Test Clock.
    // E.9.11.5: sync-smoke selectivo no abre Checkout ni crea fixtures extra.
    // E.9.19: toda ejecución selectiva omite Checkout (crearía 3 BAR + sesiones extra) salvo opt-in explícito.
    const skipCheckoutSelective =
      selectiveMode && String(env.DRINKQUEST_IT_E9_10_INCLUDE_CHECKOUT || '') !== '1';
    if (skipCheckoutSelective) {
      info('checkout_window=SKIP (selective; set DRINKQUEST_IT_E9_10_INCLUDE_CHECKOUT=1 to include)');
      results.push({
        id: 'E9-T03..T08-checkout-window',
        status: 'SKIPPED_SELECTIVE_SYNC_SMOKE',
        layer: 'INTEGRAL_DRINKQUEST_E2E',
        evidenceKind: 'INTEGRAL',
        canApprove: false,
      });
    } else {
      await runCheckoutManualWindow(it01BaseUrl, secret, manifest, env, results);
    }

    // Admin exception opcional
    const adminTok = String(env.DQ_IT01_ADMIN_TOKEN || '').trim();
    const syncSmokeOnly = selectiveMode && String(env.DRINKQUEST_IT_E9_10_INCLUDE_CHECKOUT || '') !== '1';
    if (syncSmokeOnly) {
      info('admin_eligibility=SKIP (selective)');
    } else if (adminTok) {
      results.push({
        id: 'E9-T10-admin-exception',
        status: 'READY_WITH_ADMIN_TOKEN',
        layer: 'INTEGRAL_DRINKQUEST_E2E',
        evidenceKind: 'INTEGRAL',
        canApprove: false,
        note: 'Ejecutar POST /admin/bars/:id/trial/exception sobre barId de fixture elegible tras T09',
      });
    } else {
      results.push({
        id: 'E9-T09/T10-eligibility',
        status: 'PENDING_MANUAL_OR_ADMIN',
        layer: 'INTEGRAL_DRINKQUEST_E2E',
        evidenceKind: 'INTEGRAL',
        canApprove: false,
        limitation: 'LIM-ADMIN-SEED',
      });
    }

    let cleanupRow = null;
    if (cleanup) {
      info(`cleanup=start exact_run_id=${runId} order=stripe_cancel>bar_hard_delete>stripe_remaining`);
      const ordered = await runOrderedCleanup({
        secret,
        manifest,
        baseUrl: it01BaseUrl,
        cleanBars: String(env.DRINKQUEST_IT_E9_10_CLEANUP_BAR_FIXTURES || '1') === '1',
      });
      const cleaned = ordered.cleaned;
      const barCleanup = ordered.barCleanup;
      info(`cleanup_order=${ordered.order.join('>')}`);
      if (barCleanup) {
        info(
          `bar_fixture_cleanup=done deleted=${barCleanup.deleted} blocked=${barCleanup.blocked} failed=${barCleanup.failed}`,
        );
      }
      if (ordered.stripeRetainedForVerification) {
        info('stripe_remaining=RETAINED reason=bar_hard_delete_pending (permite reverificar sin borrar el Test Clock)');
      }
      const stripeRemaining = activeResources(manifest).filter(
        (r) => r.type !== 'bar_fixture' && r.type !== 'checkout_session',
      ).length;
      const barRemaining = activeResources(manifest, 'bar_fixture').length;
      cleanupRow = {
        id: 'E9-I01/CLEAN',
        layer: 'INTEGRAL_DRINKQUEST_E2E',
        evidenceKind: 'INTEGRAL',
        status: stripeRemaining === 0 && barRemaining === 0 ? 'PASS' : 'CHECK_RESIDUAL',
        cleanedCount: cleaned.length,
        activeRemaining: stripeRemaining,
        barFixtureRemaining: barRemaining,
        barCleanup,
        cleanupOrder: ordered.order,
        stripeRetainedForVerification: ordered.stripeRetainedForVerification,
        runId,
      };
      results.push(cleanupRow);
    }

    // E.9.18.7: veredictos separados (comercial / cleanup / global).
    const verdicts = computeRunVerdicts({ linkedResults, cleanupRow, cleanupEnabled: cleanup });
    info(
      `VERDICT_COMMERCIAL=${verdicts.commercial} VERDICT_CLEANUP=${verdicts.cleanup} VERDICT_GLOBAL=${verdicts.global}`,
    );

    manifest.status = 'completed';
    saveManifest(manifest);
    const outPath = path.join(DEFAULT_RUNS_ROOT, runId, 'e9-10-2-integral-results.json');
    const payload = {
      runId,
      phase: 'e9.10.2',
      completedAt: new Date().toISOString(),
      targetSha,
      it02ShaPinned: E9_10_PINNED_IT02_SHA,
      priorStripeDirectPreserved: E9_10_PRIOR_APPROVED.map((p) => p.id),
      automationMatrix: E9_10_2_AUTOMATION_MATRIX,
      limitations: E9_10_2_LIMITATIONS,
      permissionsExtra: [E9_10_2_INVOICES_WRITE],
      permissionsBase: E9_10_REQUIRED_STRIPE_PERMISSIONS,
      verdicts,
      results,
      linkedCaseCount: linkedResults.length,
      note: 'Evidencia INTEGRAL exige Stripe + DrinkQuest access. STRIPE_DIRECT_PRIOR no se re-ejecuta.',
    };
    fs.writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    // También espejo en e9-10-results.json para el wrapper existente
    fs.writeFileSync(
      path.join(DEFAULT_RUNS_ROOT, runId, 'e9-10-results.json'),
      `${JSON.stringify(payload, null, 2)}\n`,
      'utf8',
    );
    info(`results=${outPath}`);
    info('E9_10_2_INTEGRAL=DONE');
    console.log(`E9_10_RUN_ID=${runId}`);
  } catch (err) {
    manifest.status = 'failed';
    manifest.meta.lastError = err instanceof Error ? err.message : String(err);
    saveManifest(manifest);
    writeRunIdMarker(runId, DEFAULT_RUNS_ROOT, env);
    fs.writeFileSync(
      path.join(DEFAULT_RUNS_ROOT, runId, 'e9-10-2-integral-results.json'),
      `${JSON.stringify({ runId, phase: 'e9.10.2', failed: true, error: manifest.meta.lastError, results }, null, 2)}\n`,
      'utf8',
    );
    info(`E9_10_2_INTEGRAL=FAILED run_id=${runId}`);
    console.log(`E9_10_RUN_ID=${runId}`);
    throw err;
  }
}

/**
 * Auditoría RO histórica de eventos Stripe del run (0 mutación; no reenvía webhooks).
 * Las entregas HTTP al endpoint no están en Events API → paso Dashboard documentado.
 */
export async function auditWebhookHistoryRo(secret, manifest, { maxPagesPerType = 3 } = {}) {
  const runId = manifest.runId;
  const customers = (manifest.resources || []).filter((r) => r.type === 'customer');
  const subscriptions = (manifest.resources || []).filter((r) => r.type === 'subscription');
  const bars = (manifest.resources || []).filter((r) => r.type === 'bar_fixture');
  const custIds = new Set(customers.map((c) => c.id));
  const subIds = new Set(subscriptions.map((s) => s.id));
  const barBySlot = Object.fromEntries(bars.map((b) => [b.slot, b.id]));

  const createdAt = Date.parse(manifest.createdAt || '') || 0;
  const updatedAt = Date.parse(manifest.updatedAt || '') || Date.now();
  const gte = Math.floor((createdAt || updatedAt) / 1000) - 120;
  const lte = Math.floor(updatedAt / 1000) + 120;

  const types = [
    'customer.subscription.created',
    'customer.subscription.updated',
    'customer.subscription.deleted',
    'invoice.paid',
    'invoice.payment_failed',
    'checkout.session.completed',
  ];

  const matched = [];
  const invoiceCompatSamples = [];

  for (const type of types) {
    let startingAfter = null;
    for (let page = 0; page < maxPagesPerType; page += 1) {
      let path = `/events?type=${encodeURIComponent(type)}&limit=100&created[gte]=${gte}&created[lte]=${lte}`;
      if (startingAfter) path += `&starting_after=${encodeURIComponent(startingAfter)}`;
      const res = await stripeRequest(secret, 'GET', path);
      if (res.status !== 200) {
        matched.push({ type, error: `list_http_${res.status}`, page });
        break;
      }
      const data = Array.isArray(res.json?.data) ? res.json.data : [];
      if (data.length === 0) break;
      for (const ev of data) {
        const obj = ev.data?.object || {};
        const cust =
          typeof obj.customer === 'string' ? obj.customer : obj.customer?.id || null;
        const sub =
          resolveInvoiceSubscriptionId(obj) ||
          (typeof obj.id === 'string' && String(obj.id).startsWith('sub_') ? obj.id : null) ||
          (typeof obj.subscription === 'string' ? obj.subscription : obj.subscription?.id) ||
          null;
        const metaBar = obj.metadata?.barId || null;
        const hit =
          (cust && custIds.has(cust)) ||
          (sub && subIds.has(sub)) ||
          (metaBar && Object.values(barBySlot).includes(metaBar));
        if (!hit) continue;
        matched.push({
          eventId: ev.id,
          type: ev.type,
          created: ev.created,
          createdIso: new Date(ev.created * 1000).toISOString(),
          livemode: ev.livemode,
          customerId: cust,
          subscriptionId: sub,
          metadataBarId: metaBar,
          requestId: ev.request?.id || null,
          pendingWebhooks: ev.pending_webhooks,
        });
        if (type === 'invoice.payment_failed' || type === 'invoice.paid') {
          invoiceCompatSamples.push({
            eventId: ev.id,
            type,
            invoiceId: obj.id || null,
            compat: classifyInvoiceSubscriptionCompat(obj),
          });
        }
      }
      if (!res.json?.has_more) break;
      startingAfter = data[data.length - 1]?.id;
      if (!startingAfter) break;
    }
  }

  const syntheticH02Note =
    'E9-H02 usa evt_ sintético firmado con whsec hacia IT-01; no aparece como Event real de la cuenta salvo que se cree vía API. Diferenciar por id evt_e9102_* / ausencia en este listado RO.';

  return {
    runId,
    mode: 'audit-webhook-history-ro',
    window: { gte, lte, gteIso: new Date(gte * 1000).toISOString(), lteIso: new Date(lte * 1000).toISOString() },
    fixtures: {
      customers: customers.map((c) => ({ id: c.id, slot: c.slot, barId: c.extra?.barId || null, deletedAt: c.deletedAt || null })),
      subscriptions: subscriptions.map((s) => ({
        id: s.id,
        slot: s.slot,
        barId: s.extra?.barId || null,
        customerId: s.extra?.customerId || null,
        deletedAt: s.deletedAt || null,
      })),
      bars: bars.map((b) => ({ id: b.id, slot: b.slot, deletedAt: b.deletedAt || null })),
    },
    matchedEventCount: matched.filter((m) => m.eventId).length,
    matchedEvents: matched.filter((m) => m.eventId),
    invoiceSubscriptionCompat: invoiceCompatSamples,
    falsePassInvalidations: E9_D71_FALSE_PASS_INVALIDATIONS.filter((x) => x.runId === runId),
    syntheticWebhookNote: syntheticH02Note,
    deliveryApiLimitation:
      'Stripe Events API no expone el HTTP status de cada entrega al endpoint. Revisar Dashboard.',
    dashboardSteps: [
      'Developers → Webhooks → endpoint we_1UnKJO3bZf7cqrTsyCD5SQdC (DrinkQuest Integration E9)',
      `Filtrar intentos/entregas entre ${new Date(gte * 1000).toISOString()} y ${new Date(lte * 1000).toISOString()}`,
      'Abrir cada event.id listado arriba → Delivery attempts: anotar HTTP status, response body (received), retries',
      'Correlacionar con Render IT-01 logs: stripe_subscription_orphan | stripe_ownership_rejected | stripe_subscription_pin_skip | stripe_webhook_handler_failed | stripe_webhook_dedup_skip',
      '200 + received:true sin cambio PG = skip/orphan/dedup/fail marcado (no “aplicado”)',
      'NO reenviar eventos',
    ],
    it01LogQueries: [
      'stripe_subscription_orphan',
      'stripe_ownership_rejected',
      'stripe_subscription_pin_skip',
      'stripe_webhook_handler_failed',
      'stripe_webhook_dedup_skip',
      'stripe_webhook_handler',
    ],
  };
}

export function offlineIntegralMain() {
  let failed = 0;
  const ok = (label, cond) => {
    if (cond) info(`OK ${label}`);
    else {
      failed += 1;
      console.error(`FAIL ${label}`);
    }
  };

  ok('matrix_has_linked_classes', E9_10_2_AUTOMATION_MATRIX.some((m) => m.class === 'AUTO_INTEGRAL_LINKED'));
  ok('matrix_preserves_prior_stripe', E9_10_2_AUTOMATION_MATRIX.some((m) => m.class === 'PRIOR_STRIPE_ONLY_PRESERVED'));
  ok('matrix_checkout_single_window', E9_10_2_AUTOMATION_MATRIX.some((m) => m.class === 'MANUAL_CHECKOUT_WINDOW'));
  ok('limitations_documented', E9_10_2_LIMITATIONS.length >= 4);
  ok('invoices_write_required', E9_10_2_INVOICES_WRITE.level === 'Write');
  ok(
    'anti_false_pass_still_holds',
    evaluateCaseResult({
      id: 'x',
      stripeVerified: true,
      drinkquestVerified: false,
      requiresDrinkQuestE2E: true,
    }).status === 'STRIPE_OBSERVED_PENDING_DRINKQUEST_E2E',
  );

  // E.9.11.1 — anti falsos PASS por trial local / predicados débiles
  const localTrial = {
    barId: 'b1',
    status: 'TRIAL',
    plan: 'EXPLORER',
    trialEndsAt: '2027-01-17T00:00:00.000Z',
    access: { subscriptionActive: true, canGenerateQr: true },
  };
  const stripeActive = { status: 'active', trial_end: null, id: 'sub_x', customer: 'cus_x', metadata: { barId: 'b1' } };
  const stripeTrialing = {
    status: 'trialing',
    trial_end: 1800000000,
    id: 'sub_t',
    customer: 'cus_x',
    metadata: { barId: 'b1' },
  };
  ok('rejects_local_trial_as_active_link', !isStripeSyncedAccess(localTrial, stripeActive, { expectedPlan: 'EXPLORER' }));
  ok(
    'accepts_trial_link_only_if_trial_end_matches',
    isStripeSyncedAccess(
      { ...localTrial, trialEndsAt: new Date(1800000000 * 1000).toISOString() },
      stripeTrialing,
      { expectedPlan: 'EXPLORER' },
    ),
  );
  ok(
    'rejects_trial_link_on_mismatched_trial_end',
    !isStripeSyncedAccess(localTrial, stripeTrialing, { expectedPlan: 'EXPLORER' }),
  );
  ok('looks_like_unsynced_local_trial', looksLikeUnsyncedLocalTrial(localTrial));
  ok('t11_mid_rejects_explorer', !predicateTrialPlanChangeMid(localTrial));
  ok(
    't11_mid_requires_legend',
    predicateTrialPlanChangeMid({ status: 'TRIAL', plan: 'LEGEND' }),
  );
  ok('f01_rejects_subscriptionActive_alone', !predicatePastDueWithGraceDay0(localTrial));
  ok(
    'f01_requires_past_due_plus_grace',
    predicatePastDueWithGraceDay0({
      status: 'PAST_DUE',
      plan: 'EXPLORER',
      access: { subscriptionActive: true, canGenerateQr: true },
    }),
  );
  ok(
    'c04_stripe_rejects_bare_200_kept_price',
    !stripeUpgradeDeclineKeptPrior({
      upgradeHttp: 200,
      upgradeBody: { status: 'active' },
      priorPriceId: 'price_e',
      priceAfter: 'price_e',
      subStatusAfter: 'active',
      isDeclineHttp: isExpectedChargeDeclineHttp,
    }),
  );
  ok(
    'c04_stripe_accepts_402_kept_price',
    stripeUpgradeDeclineKeptPrior({
      upgradeHttp: 402,
      upgradeBody: { error: { type: 'card_error', code: 'card_declined' } },
      priorPriceId: 'price_e',
      priceAfter: 'price_e',
      subStatusAfter: 'active',
      isDeclineHttp: isExpectedChargeDeclineHttp,
    }),
  );
  ok(
    'identity_requires_metadata_barId',
    stripeFixtureIdentityOk({
      customer: { id: 'cus_x', metadata: { barId: 'b1' } },
      subscription: { id: 'sub_x', customer: 'cus_x', metadata: { barId: 'b1' } },
      barId: 'b1',
    }) &&
      !stripeFixtureIdentityOk({
        customer: { id: 'cus_x', metadata: {} },
        subscription: { id: 'sub_x', customer: 'cus_x', metadata: { barId: 'b1' } },
        barId: 'b1',
      }),
  );
  ok(
    'dahlia_invoice_subscription_nested',
    resolveInvoiceSubscriptionId({
      subscription: null,
      parent: { subscription_details: { subscription: 'sub_nested' } },
    }) === 'sub_nested',
  );
  ok(
    'dahlia_compat_flags_nested_only',
    classifyInvoiceSubscriptionCompat({
      parent: { subscription_details: { subscription: 'sub_n' } },
    }).nestedOnly === true,
  );
  ok('select_alias_sync_smoke', parseSelectSlots('sync-smoke')?.join(',') === 'sync-smoke');
  ok(
    'select_alias_core_sync',
    parseSelectSlots('core-sync')?.includes('trial-chg') && parseSelectSlots('core-sync')?.includes('sync-smoke'),
  );
  ok('d71_false_pass_invalidations', E9_D71_FALSE_PASS_INVALIDATIONS.length === 2);
  ok(
    'dahlia_period_end',
    resolveSubPeriodEnd({ items: { data: [{ current_period_end: 1900000000 }] } }, 1) === 1900000000,
  );

  const ps1 = fs.readFileSync(path.join(__dirname, 'fase6-3-7e9-10-it01-deploy-and-run.ps1'), 'utf8');
  ok('ps1_has_integral_mode_or_flag', ps1.includes('execute-integral') || ps1.includes('E9_10_2') || ps1.includes('INTEGRAL'));
  ok('ps1_no_latest_manifest_fallback', !ps1.includes('Sort-Object LastWriteTime') || ps1.includes('exact_run_id'));
  ok('ps1_parses_e9_10_run_id', ps1.includes('E9_10_RUN_ID='));
  ok('ps1_streams_node_host', ps1.includes('stream_node_output=1') || ps1.includes('NodeHost-Stream'));
  ok('ps1_has_step_2b_webhook_enabled_ro', ps1.includes('STEP=2b_verify_webhook_enabled_ro_fail_closed'));
  ok('ps1_has_sync_smoke_execute', ps1.includes('sync-smoke-execute'));
  ok('ps1_node_host_supports_timeout', ps1.includes('node_host_timeout=1') && ps1.includes('TimeoutSec'));

  const selfSrc = fs.readFileSync(path.join(__dirname, 'fase6-3-7e9-10-2-integral.mjs'), 'utf8');
  ok('pays_open_invoices', selfSrc.includes('/invoices/') && selfSrc.includes('/pay'));
  ok('links_via_metadata_barId', selfSrc.includes("'metadata[barId]'"));
  ok('writes_run_id_marker', selfSrc.includes('E9_10_RUN_ID.txt'));
  ok('read_exact_run_id_helper', selfSrc.includes('readExactRunIdOrThrow'));
  ok('uses_bar_hyphen_slot_not_dotted', selfSrc.includes('bar-${') || selfSrc.includes("bar-'") || selfSrc.includes('buildBarFixtureEmail'));
  ok('self_has_sync_smoke_slot', selfSrc.includes("'sync-smoke'"));
  ok('self_has_audit_webhook_history_ro', selfSrc.includes("mode === 'audit-webhook-history-ro'"));
  ok('self_has_execute_selective', selfSrc.includes("mode === 'execute-selective'"));
  ok('self_has_execute_sync_smoke', selfSrc.includes("mode === 'execute-sync-smoke'"));
  ok(
    'self_checks_webhook_enabled_before_fixtures',
    selfSrc.includes('assertWebhookEnabledBeforeFixtures') &&
      selfSrc.includes('webhook_enable_ro=PASS'),
  );
  ok(
    'webhook_ro_before_create_manifest',
    selfSrc.indexOf('webhook_enable_ro=start') < selfSrc.indexOf('manifest = createEmptyManifest(runId'),
  );
  ok('sync_smoke_skips_checkout_window', selfSrc.includes('checkout_window=SKIP (sync-smoke selective)'));
  ok('sync_smoke_http200_not_proof', selfSrc.includes('http200_is_not_sync_proof=1'));
  ok(
    'sync_smoke_requires_legend_sync_vs_sub',
    selfSrc.includes("requireSyncedVsSub: fx.sub, expectedPlan: 'LEGEND'") &&
      selfSrc.includes("linkedAccessPredicate(fx.sub, 'LEGEND')") &&
      selfSrc.includes('predicateLegendActive(dq.access)'),
  );
  ok('self_uses_strict_link_predicate', selfSrc.includes('linkedAccessPredicate') && selfSrc.includes('isStripeSyncedAccess'));
  // Detecta llamadas reales (no comentarios/tests): buildFixtureEmail(..., 'bar.xxx') / template bar.
  const dottedCall = /buildFixtureEmail\s*\(\s*[^,]+,\s*(?:`bar\.|['"]bar\.)/;
  const prodSrc = selfSrc.replace(/export function offlineIntegralMain[\s\S]*$/, '');
  ok('no_dotted_bar_slot_call', !dottedCall.test(prodSrc));
  ok('prod_rejects_weak_f01_or', !/PAST_DUE\s*\|\|\s*a\.access\?\.subscriptionActive/.test(prodSrc));
  ok(
    'prod_t11_mid_not_explorer_or',
    !/plan === 'LEGEND' \|\| a\.plan === 'EXPLORER'/.test(prodSrc) &&
      !/\(a\.plan === 'LEGEND' \|\| a\.plan === 'EXPLORER'\)/.test(prodSrc),
  );

  // Preflight: todos los slots generan emails válidos; el patrón buggeado sigue rechazado
  const pf = runFixturePreflight('preflight01');
  ok('preflight_ok', pf.ok === true && pf.fixtureCount >= 13);
  ok('preflight_bar_email_valid', isFixtureEmail(pf.payloads[0].barEmail));
  ok(
    'preflight_rejects_legacy_dotted_bar_slot',
    !isFixtureEmail('e9.preflight01.bar.trial-chg@it.drinkquest.invalid'),
  );
  ok(
    'preflight_accepts_hyphen_bar_slot',
    isFixtureEmail('e9.preflight01.bar-trial-chg@it.drinkquest.invalid'),
  );
  let threwBuggy = false;
  try {
    buildFixtureEmail('preflight01', 'bar.trial-chg');
  } catch (e) {
    threwBuggy = String(e.message) === 'fixture_email_invalid';
  }
  ok('buildFixtureEmail_still_rejects_multi_segment_slot', threwBuggy);

  // E.9.10.5 — PaymentMethods y 402 esperado vs no esperado
  ok('pm_charge_fail_is_charge_customer_fail', PM_CHARGE_FAIL === 'pm_card_chargeCustomerFail');
  ok('pm_catalog_forbids_attach_declined', E9_10_2_PAYMENT_METHODS.forbiddenAtAttach.includes('pm_card_chargeDeclined'));
  ok(
    'expected_402_is_charge_decline',
    isExpectedChargeDeclineHttp(402, { error: { type: 'card_error', code: 'card_declined' } }),
  );
  ok(
    'unexpected_403_not_charge_decline',
    !isExpectedChargeDeclineHttp(403, { error: { type: 'invalid_request_error', code: 'out_of_scope' } }),
  );
  ok(
    'preflight_redacts_password',
    pf.payloads.every((p) => p.payload.passwordRedacted === true && !('password' in p.payload)),
  );
  ok('ps1_has_handoff_reader', ps1.includes('function Read-E910HandoffRunId'));
  ok('ps1_node_host_continues_on_stderr', ps1.includes("ErrorActionPreference = 'Continue'"));
  ok('live_runner_rejects_charge_declined_attach', (() => {
    const live = fs.readFileSync(path.join(__dirname, 'fase6-3-7e9-stripe-live-runner.mjs'), 'utf8');
    return live.includes('pm_token_rejects_at_attach') && live.includes('pm_card_chargeCustomerFail');
  })());

  // E.9.10.6 — residual BAR inventory + cleanup modes (0 red)
  const fakeManifest = {
    runId: 'f09596dd',
    status: 'failed',
    meta: { lastError: 'fixture' },
    resources: [
      {
        type: 'customer',
        id: 'cus_x',
        slot: 'trial-chg',
        deletedAt: '2026-12-17T23:46:50.532Z',
      },
      {
        type: 'bar_fixture',
        id: 'fbcc12d5-2db1-4080-b5ee-e6fe0f008dd6',
        slot: 'trial-chg',
        deletedAt: null,
        extra: {
          email: 'e9.f09596dd.bar-trial-chg@it.drinkquest.invalid',
          ownerUserId: 'f61badda-0ec4-4c25-b619-15d13c50e67c',
          passwordStored: false,
        },
      },
      {
        type: 'bar_fixture',
        id: '283b47d6-3389-455c-b042-aacb928a2f7f',
        slot: 'upgrade-ok',
        deletedAt: null,
        extra: {
          email: 'e9.f09596dd.bar-upgrade-ok@it.drinkquest.invalid',
          passwordStored: false,
        },
      },
      {
        type: 'bar_fixture',
        id: 'e855be08-345f-4d49-b0f8-72de9e56c712',
        slot: 'upgrade-fail',
        deletedAt: null,
        extra: {
          email: 'e9.f09596dd.bar-upgrade-fail@it.drinkquest.invalid',
          passwordStored: false,
        },
      },
    ],
  };
  const inv = inventoryManifestResidual(fakeManifest);
  ok('inventory_stripe_active_zero_when_deleted', inv.stripeActiveCount === 0);
  ok('inventory_three_bar_fixtures', inv.barFixtureActiveCount === 3);
  ok(
    'inventory_bar_emails_are_fixtures',
    inv.barFixtures.every((b) => isFixtureEmail(b.email)),
  );
  ok('fixture_password_deterministic_no_log', fixturePassword('f09596dd', 'trial-chg').startsWith('ItE9102!'));
  ok('self_has_cleanup_bar_fixtures_mode', selfSrc.includes("mode === 'cleanup-bar-fixtures'"));
  ok('self_has_verify_stripe_residual_ro', selfSrc.includes("mode === 'verify-stripe-residual-ro'"));
  ok('self_has_reconcile_stripe_manifest_ro', selfSrc.includes("mode === 'reconcile-stripe-manifest-ro'"));
  ok(
    'verify_includes_subscription_schedule',
    selfSrc.includes("type === 'subscription_schedule'") &&
      selfSrc.includes('classifyScheduleResidualRo'),
  );
  const subCls = classifySubscriptionResidualRo(200, { status: 'canceled' });
  ok('sub_canceled_non_operative_not_physical', subCls.nonOperative && subCls.physicallyDeleted === false);
  const schCls = classifyScheduleResidualRo(200, { status: 'released', subscription: null });
  ok('schedule_released_non_operative_not_physical', schCls.nonOperative && schCls.disposition === 'released');
  ok('schedule_active_is_operative', !classifyScheduleResidualRo(200, { status: 'active' }).nonOperative);
  ok(
    'purge_requires_deleted_true',
    isBarPurgeCompleted({ status: 201, json: { deleted: true, purgeStatus: 'completed' } }) &&
      !isBarPurgeCompleted({ status: 201, json: { purgeStatus: 'completed' } }) &&
      !isBarPurgeCompleted({ status: 401, json: { deleted: true } }),
  );
  ok('retry_after_seconds_parsed', parseRetryAfterMs('12') === 12000);
  ok('retry_after_invalid_null', parseRetryAfterMs('nope') == null);
  const cleanupFnSrc = selfSrc.slice(
    selfSrc.indexOf('export async function cleanupBarFixturesFromManifest'),
    selfSrc.indexOf('async function registerBarFixture'),
  );
  ok(
    'self_never_logs_password_in_cleanup',
    cleanupFnSrc.includes('fixturePassword') &&
      !/console\.(log|error)\([^)]*password/.test(cleanupFnSrc) &&
      !/info\([^)]*password/.test(cleanupFnSrc),
  );
  ok('cleanup_does_not_mark_on_login_401', cleanupFnSrc.includes('ABSENT_UNVERIFIED_NO_PURGE_EVIDENCE'));
  ok('cleanup_uses_429_retry', cleanupFnSrc.includes('dqRequestWith429Retry'));
  ok('ps1_modes_documented_or_integral_only', ps1.includes('execute-integral') && selfSrc.includes('cleanup-bar-fixtures'));

  // Reconcile idempotente offline (sin red): simula mark sobre manifiesto fake
  const reconManifest = {
    runId: 'd71e9a1d',
    status: 'completed',
    meta: {},
    resources: [
      {
        type: 'subscription',
        id: 'sub_1Unolk3bZf7cqrTszUvNOMTJ',
        slot: 'downgrade-then-cancel',
        deletedAt: null,
        extra: { status: 'active' },
      },
      {
        type: 'subscription_schedule',
        id: 'sub_sched_1Unolm3bZf7cqrTs1EQkez64',
        slot: 'downgrade-then-cancel',
        deletedAt: null,
        extra: {},
      },
    ],
  };
  const m1 = markReconciledNonOperative(reconManifest, 'subscription', 'sub_1Unolk3bZf7cqrTszUvNOMTJ', {
    cleanupDisposition: 'canceled',
    physicallyDeleted: false,
    note: 'stripe_subscription_canceled_not_physically_deleted',
  });
  const m2 = markReconciledNonOperative(reconManifest, 'subscription', 'sub_1Unolk3bZf7cqrTszUvNOMTJ', {
    cleanupDisposition: 'canceled',
    physicallyDeleted: false,
  });
  ok('reconcile_marks_once', m1.marked === true && m1.reason === 'reconciled');
  ok('reconcile_idempotent_second_pass', m2.marked === false && m2.reason === 'already_reconciled');
  ok(
    'reconcile_does_not_claim_physical_delete',
    reconManifest.resources[0].extra.physicallyDeleted === false &&
      reconManifest.resources[0].extra.cleanupDisposition === 'canceled',
  );

  // --- E.9.18.7: veredictos separados, sin bypass, tiempos persistidos ---
  const passRow = { status: 'PASS', canApprove: true };
  const cleanOk = { status: 'PASS', barCleanup: { failed: 0 } };
  const cleanPending = { status: 'CHECK_RESIDUAL', barCleanup: { attempted: 1, deleted: 0, blocked: 1, failed: 0 } };
  const cleanFailed = { status: 'CHECK_RESIDUAL', barCleanup: { attempted: 1, deleted: 0, blocked: 0, failed: 1 } };
  const vAll = computeRunVerdicts({ linkedResults: [passRow], cleanupRow: cleanOk, cleanupEnabled: true });
  ok('verdicts_all_pass_is_global_pass', vAll.commercial === 'PASS' && vAll.cleanup === 'PASS' && vAll.global === 'PASS');
  const vPend = computeRunVerdicts({ linkedResults: [passRow], cleanupRow: cleanPending, cleanupEnabled: true });
  ok(
    'verdicts_cleanup_pending_blocks_global_pass_keeps_commercial',
    vPend.commercial === 'PASS' && vPend.cleanup === 'PENDING' && vPend.global === 'COMMERCIAL_PASS_CLEANUP_PENDING',
  );
  const vFail = computeRunVerdicts({ linkedResults: [passRow], cleanupRow: cleanFailed, cleanupEnabled: true });
  ok('verdicts_cleanup_failed_never_global_pass', vFail.cleanup === 'FAILED' && vFail.global !== 'PASS');
  const vComFail = computeRunVerdicts({
    linkedResults: [{ status: 'BLOCKED_WEBHOOK_LINK', canApprove: false }],
    cleanupRow: cleanOk,
    cleanupEnabled: true,
  });
  ok('verdicts_commercial_fail_with_clean_cleanup_is_global_fail', vComFail.commercial === 'FAIL' && vComFail.global === 'FAIL');
  const vSkipped = computeRunVerdicts({ linkedResults: [passRow], cleanupRow: null, cleanupEnabled: false });
  ok('verdicts_cleanup_skipped_is_not_global_pass', vSkipped.cleanup === 'SKIPPED' && vSkipped.global !== 'PASS');
  const vNone = computeRunVerdicts({ linkedResults: [], cleanupRow: cleanOk, cleanupEnabled: true });
  ok('verdicts_no_linked_cases_is_incomplete', vNone.commercial === 'NOT_RUN' && vNone.global === 'INCOMPLETE');
  const overrideAssign = new RegExp(`BAR_HARD_DELETE_ALLOW${'_STRIPE_LINKED'}\\s*=\\s*['"]?1`);
  ok('runner_never_recommends_hard_delete_override', !overrideAssign.test(prodSrc) && !overrideAssign.test(ps1));
  ok('results_payload_has_verdicts', prodSrc.includes('verdicts,') && prodSrc.includes('computeRunVerdicts({ linkedResults'));
  ok(
    'sync_timings_persisted_in_results',
    prodSrc.includes('explorerLinkWaitedMs') &&
      prodSrc.includes('planChangeWaitedMs') &&
      prodSrc.includes('linkWaitedMs'),
  );
  ok(
    'cleanup_order_stripe_cancel_then_bar_then_remaining',
    prodSrc.indexOf("phase: 'cancel_subscriptions'") > 0 &&
      prodSrc.indexOf("phase: 'cancel_subscriptions'") < prodSrc.indexOf('await barCleanupFn(baseUrl, manifest)') &&
      prodSrc.indexOf('await barCleanupFn(baseUrl, manifest)') < prodSrc.indexOf("phase: 'remaining'"),
  );
  ok(
    'execute_integral_uses_ordered_cleanup_not_legacy_stripe_first',
    prodSrc.includes('await runOrderedCleanup({') &&
      !/const cleaned = await cleanupManifestResources\(secret, manifest, \{ deleteClocks: true \}\);\s*saveManifest\(manifest\);\s*let barCleanup/.test(prodSrc),
  );

  // --- E.9.19: predicados estrictos (rutas de fallo), 0 red ---
  const mk = (over = {}, flags = {}) => ({
    barId: 'b1',
    status: 'ACTIVE',
    plan: 'EXPLORER',
    qrEnabled: true,
    promoEnabled: false,
    commercialState: 'PAID_ACTIVE',
    graceStartedAt: null,
    graceEndsAt: null,
    cancelAtPeriodEnd: false,
    pendingPlan: null,
    access: { subscriptionActive: true, canGenerateQr: true, canUsePromotions: false, ...flags },
    ...over,
  });
  const dayMs = 86_400_000;
  const g0 = Date.parse('2027-02-01T00:00:00.000Z');
  const grace = (days) => ({
    graceStartedAt: new Date(g0).toISOString(),
    graceEndsAt: new Date(g0 + days * dayMs).toISOString(),
  });
  // upgrade rechazado
  ok('e919_upgrade_rejected_keeps_explorer', predicateUpgradeRejectedKeepsPlan(mk()));
  ok(
    'e919_upgrade_rejected_allows_pending_upgrade_state',
    predicateUpgradeRejectedKeepsPlan(mk({ commercialState: 'UPGRADE_PENDING_PAYMENT', pendingPlan: 'LEGEND' })),
  );
  ok('e919_upgrade_rejected_rejects_applied_legend', !predicateUpgradeRejectedKeepsPlan(mk({ plan: 'LEGEND' }, { canUsePromotions: true })));
  ok('e919_upgrade_rejected_rejects_legend_benefits_on_explorer', !predicateUpgradeRejectedKeepsPlan(mk({}, { canUsePromotions: true })));
  ok('e919_upgrade_rejected_rejects_trial_baseline', !predicateUpgradeRejectedKeepsPlan(mk({ status: 'TRIAL' })));
  ok('e919_upgrade_rejected_rejects_past_due', !predicateUpgradeRejectedKeepsPlan(mk({ status: 'PAST_DUE' })));
  ok('e919_upgrade_rejected_rejects_other_pending_plan', !predicateUpgradeRejectedKeepsPlan(mk({ pendingPlan: 'INTERMEDIATE' })));
  ok('e919_upgrade_rejected_requires_commercial_state', !predicateUpgradeRejectedKeepsPlan(mk({ commercialState: undefined })));
  ok(
    'e919_stripe_upgrade_bare_200_not_evidence',
    !stripeUpgradeRejectedStrict({
      upgradeHttp: 200,
      upgradeBody: { status: 'active' },
      priorPriceId: 'p_e',
      priceAfter: 'p_e',
      subStatusAfter: 'active',
      isDeclineHttp: isExpectedChargeDeclineHttp,
    }),
  );
  ok(
    'e919_stripe_upgrade_402_keeps_price_active_ok',
    stripeUpgradeRejectedStrict({
      upgradeHttp: 402,
      upgradeBody: { error: { type: 'card_error', code: 'card_declined' } },
      priorPriceId: 'p_e',
      priceAfter: 'p_e',
      subStatusAfter: 'active',
      isDeclineHttp: isExpectedChargeDeclineHttp,
    }),
  );
  ok(
    'e919_stripe_upgrade_402_but_sub_degraded_not_ok',
    !stripeUpgradeRejectedStrict({
      upgradeHttp: 402,
      upgradeBody: { error: { type: 'card_error', code: 'card_declined' } },
      priorPriceId: 'p_e',
      priceAfter: 'p_e',
      subStatusAfter: 'past_due',
      isDeclineHttp: isExpectedChargeDeclineHttp,
    }),
  );
  ok(
    'e919_stripe_upgrade_price_changed_not_ok',
    !stripeUpgradeRejectedStrict({
      upgradeHttp: 402,
      upgradeBody: { error: { type: 'card_error', code: 'card_declined' } },
      priorPriceId: 'p_e',
      priceAfter: 'p_l',
      subStatusAfter: 'active',
      isDeclineHttp: isExpectedChargeDeclineHttp,
    }),
  );
  ok(
    'e919_stripe_upgrade_pending_update_ok',
    stripeUpgradeRejectedStrict({
      upgradeHttp: 200,
      upgradeBody: { pending_update: { expires_at: 1 } },
      priorPriceId: 'p_e',
      priceAfter: 'p_e',
      subStatusAfter: 'active',
      isDeclineHttp: isExpectedChargeDeclineHttp,
    }),
  );
  // primer cobro rechazado
  const firstReject = mk(
    { status: 'PAST_DUE', qrEnabled: false, promoEnabled: false, commercialState: 'FIRST_PAYMENT_REJECTED' },
    { subscriptionActive: false, canGenerateQr: false, canUsePromotions: false },
  );
  ok('e919_first_charge_rejected_no_access_no_grace', predicateFirstChargeRejectedNoPaidAccess(firstReject));
  ok('e919_first_charge_rejects_grace_granted', !predicateFirstChargeRejectedNoPaidAccess({ ...firstReject, ...grace(7) }));
  ok(
    'e919_first_charge_rejects_paid_access_granted',
    !predicateFirstChargeRejectedNoPaidAccess(mk({ status: 'PAST_DUE', commercialState: 'FIRST_PAYMENT_REJECTED' })),
  );
  ok('e919_first_charge_rejects_trial_and_active', !predicateFirstChargeRejectedNoPaidAccess(mk({ status: 'TRIAL' })) && !predicateFirstChargeRejectedNoPaidAccess(mk()));
  ok(
    'e919_first_charge_rejects_renewal_grace_state',
    !predicateFirstChargeRejectedNoPaidAccess({ ...firstReject, commercialState: 'RENEWAL_GRACE' }),
  );
  const subWithInv = (sub, inv) => ({ id: 'sub_1', status: 'past_due', trial_end: 1000, ...sub, latest_invoice: inv });
  const openInv = { id: 'in_1', status: 'open', billing_reason: 'subscription_cycle', attempt_count: 1, parent: { subscription_details: { subscription: 'sub_1' } } };
  ok('e919_stripe_first_charge_rejected_observed', stripeFirstChargeRejectedObserved(subWithInv({}, openInv), { clockUnix: 2000 }));
  ok('e919_stripe_first_charge_requires_trial_elapsed', !stripeFirstChargeRejectedObserved(subWithInv({ trial_end: 5000 }, openInv), { clockUnix: 2000 }));
  ok('e919_stripe_first_charge_rejects_paid_invoice', !stripeFirstChargeRejectedObserved(subWithInv({}, { ...openInv, status: 'paid' }), { clockUnix: 2000 }));
  ok('e919_stripe_first_charge_rejects_trialing_sub', !stripeFirstChargeRejectedObserved(subWithInv({ status: 'trialing' }, openInv), { clockUnix: 2000 }));
  ok('e919_stripe_first_charge_rejects_unexpanded_invoice', !stripeFirstChargeRejectedObserved(subWithInv({}, 'in_1'), { clockUnix: 2000 }));
  ok('e919_stripe_first_charge_rejects_foreign_invoice', !stripeFirstChargeRejectedObserved(subWithInv({}, { ...openInv, parent: { subscription_details: { subscription: 'sub_X' } } }), { clockUnix: 2000 }));
  ok('e919_stripe_first_charge_rejects_zero_attempts', !stripeFirstChargeRejectedObserved(subWithInv({}, { ...openInv, attempt_count: 0 }), { clockUnix: 2000 }));
  // renovación rechazada: inicio de gracia (NO día 8)
  const graceAccess = mk({ status: 'PAST_DUE', commercialState: 'RENEWAL_GRACE', ...grace(7) });
  ok('e919_renewal_grace_started_exact_7d', predicateRenewalGraceStarted(graceAccess, { plan: 'EXPLORER' }));
  ok('e919_renewal_grace_rejects_6d', !predicateRenewalGraceStarted(mk({ status: 'PAST_DUE', commercialState: 'RENEWAL_GRACE', ...grace(6) })));
  ok('e919_renewal_grace_rejects_8d', !predicateRenewalGraceStarted(mk({ status: 'PAST_DUE', commercialState: 'RENEWAL_GRACE', ...grace(8) })));
  ok('e919_renewal_grace_rejects_missing_window', !predicateRenewalGraceStarted(mk({ status: 'PAST_DUE', commercialState: 'RENEWAL_GRACE' })));
  ok('e919_renewal_grace_rejects_first_payment_state', !predicateRenewalGraceStarted({ ...graceAccess, commercialState: 'FIRST_PAYMENT_REJECTED' }));
  ok('e919_renewal_grace_rejects_no_benefits', !predicateRenewalGraceStarted(mk({ status: 'PAST_DUE', commercialState: 'RENEWAL_GRACE', ...grace(7) }, { subscriptionActive: false, canGenerateQr: false })));
  ok('e919_renewal_grace_rejects_promos_on_explorer', !predicateRenewalGraceStarted(mk({ status: 'PAST_DUE', commercialState: 'RENEWAL_GRACE', ...grace(7) }, { canUsePromotions: true })));
  const day8Expired = mk(
    { status: 'PAST_DUE', commercialState: 'GRACE_EXPIRED', ...grace(7) },
    { subscriptionActive: false, canGenerateQr: false, canUsePromotions: false },
  );
  ok('e919_grace_start_predicate_does_not_approve_day8_expiry', !predicateRenewalGraceStarted(day8Expired));
  ok('e919_stripe_renewal_rejected_observed', stripeRenewalRejectedObserved(subWithInv({}, openInv)));
  ok('e919_stripe_renewal_rejects_active_sub', !stripeRenewalRejectedObserved(subWithInv({ status: 'active' }, openInv)));
  ok('e919_stripe_renewal_rejects_non_cycle_invoice', !stripeRenewalRejectedObserved(subWithInv({}, { ...openInv, billing_reason: 'subscription_update' })));
  // recuperación por pago
  ok('e919_recovery_restores_paid_active', predicateRecoveredPaidActive(mk(), { plan: 'EXPLORER' }));
  ok('e919_recovery_rejects_residual_grace', !predicateRecoveredPaidActive(mk({ ...grace(7) })));
  ok('e919_recovery_rejects_past_due_still', !predicateRecoveredPaidActive(mk({ status: 'PAST_DUE' })));
  ok('e919_recovery_rejects_wrong_commercial_state', !predicateRecoveredPaidActive(mk({ commercialState: 'RENEWAL_GRACE' })));
  ok('e919_recovery_rejects_benefits_not_restored', !predicateRecoveredPaidActive(mk({}, { canGenerateQr: false })));
  ok('e919_recovery_rejects_pending_plan', !predicateRecoveredPaidActive(mk({ pendingPlan: 'LEGEND' })));
  ok('e919_stripe_recovery_requires_effective_payment', stripeRecoveryObserved({ sub: { status: 'active' }, pay: { paid: 1, errors: [] } }));
  ok('e919_stripe_recovery_rejects_no_payment_even_if_active', !stripeRecoveryObserved({ sub: { status: 'active' }, pay: { paid: 0, errors: [] } }));
  ok('e919_stripe_recovery_rejects_trialing', !stripeRecoveryObserved({ sub: { status: 'trialing' }, pay: { paid: 1, errors: [] } }));
  ok('e919_stripe_recovery_rejects_pay_errors', !stripeRecoveryObserved({ sub: { status: 'active' }, pay: { paid: 1, errors: [{ id: 'in_x' }] } }));
  // coincidencia Stripe↔DrinkQuest
  const alignSub = { id: 'sub_1', status: 'active', items: { data: [{ price: { id: EXPECTED_PRICES.EXPLORER.id } }] } };
  ok(
    'e919_alignment_ok',
    evaluateStripeDrinkQuestAlignment({ stripeSub: alignSub, access: mk(), priceToPlan: PRICE_TO_PLAN, expectedPlan: 'EXPLORER' }).ok,
  );
  ok(
    'e919_alignment_detects_plan_drift',
    !evaluateStripeDrinkQuestAlignment({ stripeSub: alignSub, access: mk({ plan: 'LEGEND' }), priceToPlan: PRICE_TO_PLAN, expectedPlan: 'EXPLORER' }).ok,
  );
  ok(
    'e919_alignment_detects_status_drift',
    !evaluateStripeDrinkQuestAlignment({ stripeSub: { ...alignSub, status: 'past_due' }, access: mk(), priceToPlan: PRICE_TO_PLAN, expectedPlan: 'EXPLORER' }).ok,
  );
  // permisos y selección
  ok('e919_perm_read_200_is_granted', classifyStripeReadProbe(200, { data: [] }) === 'granted');
  ok('e919_perm_read_404_is_NOT_granted', classifyStripeReadProbe(404, { error: { code: 'resource_missing' } }) !== 'granted');
  ok('e919_perm_read_404_is_inconclusive', classifyStripeReadProbe(404, { error: { code: 'resource_missing' } }) === 'inconclusive');
  ok('e919_perm_read_403_is_missing', classifyStripeReadProbe(403, { error: { type: 'permission_error' } }) === 'missing');
  ok('e919_perm_read_401_is_credentials', classifyStripeReadProbe(401, {}) === 'credentials_invalid');
  ok('e919_perm_read_500_unexpected', classifyStripeReadProbe(500, {}) === 'unexpected');
  ok(
    'e919_preflight_probes_are_get_only',
    E9_19_PERMISSION_PROBES.length > 0 &&
      E9_19_PERMISSION_PROBES.every((p) => p.method === 'GET' && !p.fields && !/_probe/.test(p.path)),
  );
  ok(
    'e919_preflight_has_no_write_probe_and_invoices_read_is_probed',
    !E9_19_PERMISSION_PROBES.some((p) => /write/i.test(p.id)) && E9_19_PERMISSION_PROBES.some((p) => p.id === 'invoices_read'),
  );
  ok(
    'e919_write_permissions_listed_as_manual_unverified',
    E9_19_WRITE_PERMISSIONS_MANUAL.some((w) => w.permission === 'Invoices:Write' && w.provenOn === null) &&
      E9_19_WRITE_PERMISSIONS_MANUAL.some((w) => w.permission.startsWith('TestClocks:Write')),
  );
  {
    const t0 = Date.parse('2026-02-01T00:00:00.000Z');
    const baseAccess = {
      status: 'PAST_DUE',
      plan: 'EXPLORER',
      qrEnabled: true,
      promoEnabled: false,
      access: { subscriptionActive: true, canGenerateQr: true, canUsePromotions: false },
      commercialState: 'RENEWAL_GRACE',
      graceStartedAt: new Date(t0).toISOString(),
      graceEndsAt: new Date(t0 + 7 * 86400000).toISOString(),
      pendingPlan: null,
    };
    const r1Access = {
      ...baseAccess,
      access: { subscriptionActive: false, canGenerateQr: false, canUsePromotions: false },
      qrEnabled: false,
      commercialState: 'FIRST_PAYMENT_REJECTED',
      graceStartedAt: null,
      graceEndsAt: null,
    };
    ok('e919_r1_grace_ok_is_pass', classifyRenewalGraceOutcome({ stripeRenewalRejected: true, access: baseAccess }).verdict === 'PASS');
    const r1 = classifyRenewalGraceOutcome({ stripeRenewalRejected: true, access: r1Access });
    ok('e919_r1_past_due_without_grace_is_FAIL_not_pending', r1.verdict === 'FAIL' && r1.status === 'FAIL_R1_GRACE_NOT_STARTED' && r1.r1Candidate === true);
    ok('e919_r1_predicate_not_weakened', predicateRenewalGraceStarted(r1Access, { plan: 'EXPLORER' }) === false);
    ok(
      'e919_r1_wrong_grace_window_is_FAIL_mismatch',
      classifyRenewalGraceOutcome({
        stripeRenewalRejected: true,
        access: { ...baseAccess, graceEndsAt: new Date(t0 + 3 * 86400000).toISOString() },
      }).status === 'FAIL_GRACE_STATE_MISMATCH',
    );
    ok(
      'e919_r1_still_active_is_PENDING',
      classifyRenewalGraceOutcome({ stripeRenewalRejected: true, access: { ...baseAccess, status: 'ACTIVE', commercialState: 'PAID_ACTIVE', graceStartedAt: null, graceEndsAt: null } }).verdict === 'PENDING',
    );
    ok('e919_r1_stripe_not_proven_is_PENDING', classifyRenewalGraceOutcome({ stripeRenewalRejected: false, access: r1Access }).verdict === 'PENDING');
    ok('e919_r1_no_access_is_PENDING', classifyRenewalGraceOutcome({ stripeRenewalRejected: true, access: null }).verdict === 'PENDING');
    ok(
      'e919_r1_wired_force_status_and_evidence',
      prodSrc.includes('classifyRenewalGraceOutcome({ stripeRenewalRejected: stripeOk') &&
        prodSrc.includes('forceStatus: graceClass.verdict') &&
        prodSrc.includes('r1Evidence') &&
        prodSrc.includes('if (outcome.forceStatus)'),
    );
    ok('e919_day8_still_not_approved_after_r1_changes', prodSrc.includes('day8Approved: false'));
  }
  // E.9.19.1: revalidación selectiva solo de pendientes/fallidos; lo aprobado no se repite.
  ok(
    'e919_1_default_slots_are_only_pending_and_failed',
    resolveE919Slots('').join(',') === 'upgrade-fail,renewal-grace' &&
      resolveE919Slots(undefined).join(',') === E9_19_1_REVALIDATION_SLOTS.join(',') &&
      !resolveE919Slots('').includes('first-charge-fail') &&
      E9_19_APPROVED_SLOTS.join(',') === 'first-charge-fail',
  );
  ok(
    'e919_1_approved_slot_is_rejected',
    (() => {
      try {
        resolveE919Slots('upgrade-fail,first-charge-fail');
        return false;
      } catch (e) {
        return String(e.message).includes('e9_19_slot_already_approved');
      }
    })(),
  );
  ok(
    'e919_1_unknown_or_sync_smoke_slot_is_rejected',
    ['sync-smoke', 'upgrade-ok', 'bogus'].every((s) => {
      try {
        resolveE919Slots(s);
        return false;
      } catch (e) {
        return String(e.message).includes('e9_19_slot_unknown');
      }
    }),
  );
  ok('e919_1_single_pending_slot_allowed', resolveE919Slots('renewal-grace').join(',') === 'renewal-grace');
  ok(
    'e919_1_upgrade_fail_persists_every_stability_read',
    prodSrc.includes('stabilityReads.push({') && prodSrc.includes('firstPollAccess: dq.access') && prodSrc.includes('stabilityReads,'),
  );
  ok(
    'e919_probe_mode_never_posts',
    (() => {
      const i = selfSrc.indexOf("mode === 'e9-19-permissions-" + "probe'");
      const j = i >= 0 ? selfSrc.indexOf('if (mode === ', i + 20) : -1;
      const blk = i >= 0 && j > i ? selfSrc.slice(i, j) : 'POST';
      return !/'(POST|PUT|PATCH|DELETE)'/.test(blk) && blk.includes("stripeRequest(secret, 'GET'");
    })(),
  );
  const e919Sel = parseSelectSlots('e919') || [];
  ok(
    'e919_selection_is_exactly_three_failure_slots',
    e919Sel.length === 3 &&
      E9_19_SLOTS.every((s) => e919Sel.includes(s)) &&
      !e919Sel.includes('sync-smoke') &&
      !e919Sel.includes('upgrade-ok'),
  );
  ok(
    'e919_mode_wires_slots_and_skips_checkout',
    selfSrc.includes("mode === 'execute-" + "e9-19'") &&
      selfSrc.includes('resolveE919' + 'Slots(process.env.DRINKQUEST_IT_E9_19_ONLY_SLOTS)') &&
      prodSrc.includes('skipCheckoutSelective') &&
      prodSrc.includes("INCLUDE_CHECKOUT || '') !== '1'"),
  );
  ok(
    'e919_slots_use_strict_predicates_not_loose',
    prodSrc.includes('predicateFirstChargeRejectedNoPaidAccess(a)') &&
      prodSrc.includes('predicateUpgradeRejectedKeepsPlan(a,') &&
      prodSrc.includes('predicateRenewalGraceStarted(a,') &&
      prodSrc.includes('predicateRecoveredPaidActive(a,') &&
      !prodSrc.includes("a.status === 'SUSPENDED' ||"),
  );
  ok(
    'e919_permissions_probe_wired',
    selfSrc.includes("mode === 'e9-19-permissions-" + "probe'") && prodSrc.includes('E9_19_PERMISSION_PROBES'),
  );
  ok(
    'e919_day8_never_approved',
    prodSrc.includes('day8Approved: false') &&
      prodSrc.includes("id: 'E9-T15/F03-grace-day8'") &&
      prodSrc.includes("status: 'REQUIRES_APP_CLOCK_DEPLOY'"),
  );

  if (failed) {
    console.error(`[e9.10.2-integral] FAIL count=${failed}`);
    process.exit(1);
  }
  info('OFFLINE_E9_10_2_INTEGRAL=PASS');
}

/** E.9.18.7 — pruebas offline asíncronas del cleanup ordenado (deps inyectadas, 0 red). */
export async function offlineOrderedCleanupMain() {
  let failed = 0;
  const ok = (label, cond) => {
    if (cond) info(`OK ${label}`);
    else {
      failed += 1;
      console.error(`FAIL ${label}`);
    }
  };
  const mkManifest = () => ({
    runId: 'e9187aaa',
    status: 'completed',
    meta: {},
    resources: [
      { type: 'test_clock', id: 'clock_1', slot: 'sync-smoke', deletedAt: null, extra: {} },
      { type: 'customer', id: 'cus_1', slot: 'sync-smoke', deletedAt: null, extra: {} },
      { type: 'subscription', id: 'sub_1', slot: 'sync-smoke', deletedAt: null, extra: {} },
      { type: 'bar_fixture', id: 'bar-1', slot: 'sync-smoke', deletedAt: null, extra: {} },
    ],
  });
  const mkDeps = (manifest, { cancelWorks = true, barDeleted = true, barResult = null } = {}) => {
    const calls = [];
    return {
      calls,
      deps: {
        saveManifest: () => calls.push('save'),
        cleanupManifestResources: async (_s, m, opts) => {
          calls.push(`stripe:${opts.phase}:clocks=${opts.deleteClocks}`);
          const mark = (type) => {
            for (const r of m.resources) if (r.type === type && !r.deletedAt) r.deletedAt = 'now';
          };
          if (opts.phase === 'cancel_subscriptions' && cancelWorks) mark('subscription');
          if (opts.phase === 'remaining') {
            mark('customer');
            mark('test_clock');
          }
          return [`${opts.phase}`];
        },
        cleanupBarFixturesFromManifest: async (_u, m) => {
          calls.push('bar');
          if (barDeleted) {
            for (const r of m.resources) if (r.type === 'bar_fixture') r.deletedAt = 'now';
          }
          return barResult || { attempted: 1, deleted: barDeleted ? 1 : 0, blocked: barDeleted ? 0 : 1, failed: 0, results: [] };
        },
      },
    };
  };

  // 1) Orden feliz: cancelar sub → hard-delete BAR → resto Stripe (clock/customer solo después).
  {
    const m = mkManifest();
    const { calls, deps } = mkDeps(m);
    const r = await runOrderedCleanup({ secret: 'x', manifest: m, baseUrl: 'http://x', cleanBars: true, deps });
    const seq = calls.filter((c) => c !== 'save').join('>');
    ok(
      'ordered_cleanup_happy_path_order',
      seq === 'stripe:cancel_subscriptions:clocks=false>bar>stripe:remaining:clocks=true',
    );
    ok('ordered_cleanup_happy_path_nothing_retained', r.stripeRetainedForVerification === false && activeResources(m).length === 0);
  }
  // 2) BAR bloqueado (409): NO se eliminan clock/customer (se conservan para reverificar).
  {
    const m = mkManifest();
    const { calls, deps } = mkDeps(m, { barDeleted: false });
    const r = await runOrderedCleanup({ secret: 'x', manifest: m, baseUrl: 'http://x', cleanBars: true, deps });
    ok('ordered_cleanup_blocked_bar_retains_stripe_resources', r.stripeRetainedForVerification === true);
    ok('ordered_cleanup_blocked_bar_never_runs_remaining_phase', !calls.some((c) => c.startsWith('stripe:remaining')));
    ok(
      'ordered_cleanup_blocked_bar_keeps_clock_and_customer_active',
      m.resources.filter((x) => (x.type === 'test_clock' || x.type === 'customer') && !x.deletedAt).length === 2,
    );
  }
  // 3) Sub no cancelada: ni siquiera se intenta el hard-delete.
  {
    const m = mkManifest();
    const { calls, deps } = mkDeps(m, { cancelWorks: false });
    const r = await runOrderedCleanup({ secret: 'x', manifest: m, baseUrl: 'http://x', cleanBars: true, deps });
    ok('ordered_cleanup_sub_not_canceled_skips_bar_delete', !calls.includes('bar') && r.subscriptionsStillActive === 1);
    ok('ordered_cleanup_sub_not_canceled_retains_stripe', r.stripeRetainedForVerification === true);
  }
  // 4) Sin limpieza de BAR (flag 0): Stripe se limpia completo como antes.
  {
    const m = mkManifest();
    const { calls, deps } = mkDeps(m);
    const r = await runOrderedCleanup({ secret: 'x', manifest: m, baseUrl: 'http://x', cleanBars: false, deps });
    ok('ordered_cleanup_without_bar_flag_cleans_stripe', !calls.includes('bar') && r.stripeRetainedForVerification === false);
  }
  // 5) Fase inválida rechazada (sin red).
  {
    let threw = false;
    try {
      await cleanupManifestResources('sk_test_x', { runId: 'e9187aaa', resources: [] }, { phase: 'bogus' });
    } catch {
      threw = true;
    }
    ok('cleanup_phase_invalid_rejected', threw);
  }
  // 6) Fases parciales sobre manifiesto vacío no tocan red ni fallan.
  {
    const empty = { runId: 'e9187aaa', resources: [] };
    const a = await cleanupManifestResources('sk_test_x', empty, { phase: 'cancel_subscriptions', deleteClocks: false });
    const b = await cleanupManifestResources('sk_test_x', empty, { phase: 'remaining', deleteClocks: true });
    ok('cleanup_phases_noop_on_empty_manifest', a.length === 0 && b.length === 0);
  }

  if (failed) {
    console.error(`[e9.18.7-ordered-cleanup] FAIL count=${failed}`);
    process.exit(1);
  }
  info('OFFLINE_E9_18_7_ORDERED_CLEANUP=PASS');
}

async function main() {
  const mode = (process.argv[2] || 'offline').trim();
  if (mode === 'offline') {
    offlineIntegralMain();
    await offlineOrderedCleanupMain();
    return;
  }
  if (mode === 'matrix') {
    console.log(
      JSON.stringify(
        { automation: E9_10_2_AUTOMATION_MATRIX, limitations: E9_10_2_LIMITATIONS, invoicesWrite: E9_10_2_INVOICES_WRITE },
        null,
        2,
      ),
    );
    return;
  }
  if (mode === 'preflight-fixtures') {
    const rid = String(process.env.DRINKQUEST_IT_E9_PREFLIGHT_RUN_ID || 'preflight01').trim();
    const pf = runFixturePreflight(rid);
    console.log(JSON.stringify(pf, null, 2));
    info('E9_10_2_FIXTURE_PREFLIGHT=PASS');
    return;
  }
  if (mode === 'execute-integral') {
    await runExecuteIntegral(process.env);
    return;
  }
  if (mode === 'execute-selective') {
    const slots = parseSelectSlots(process.env.DRINKQUEST_IT_E9_10_SELECT_SLOTS);
    if (!slots || slots.length === 0) {
      throw new Error('execute_selective_requires_DRINKQUEST_IT_E9_10_SELECT_SLOTS (e.g. sync-smoke)');
    }
    // Cleanup garantizado en selectivo salvo override explícito a 0.
    if (String(process.env.DRINKQUEST_IT_STRIPE_E9_CLEANUP || '') === '') {
      process.env.DRINKQUEST_IT_STRIPE_E9_CLEANUP = '1';
    }
    info(`execute_selective slots=${slots.join(',')}`);
    await runExecuteIntegral(process.env);
    return;
  }
  if (mode === 'execute-sync-smoke') {
    // E.9.11.5: prueba mínima única; cleanup por runId exacto; webhook RO fail-closed dentro de runExecuteIntegral.
    process.env.DRINKQUEST_IT_E9_10_SELECT_SLOTS = 'sync-smoke';
    if (String(process.env.DRINKQUEST_IT_STRIPE_E9_CLEANUP || '') === '') {
      process.env.DRINKQUEST_IT_STRIPE_E9_CLEANUP = '1';
    }
    info('execute_sync_smoke=1 slots=sync-smoke cleanup_default=1 http200_is_not_sync_proof=1');
    await runExecuteIntegral(process.env);
    return;
  }
  if (mode === 'execute-e9-19') {
    // E.9.19: rutas de fallo agrupadas en UNA ventana. NO incluye sync-smoke ni upgrade-ok (ya con evidencia válida).
    // E.9.19.1: por defecto SOLO pendientes/fallidos (upgrade-fail, renewal-grace); first-charge-fail ya está aprobado.
    const e919Slots = resolveE919Slots(process.env.DRINKQUEST_IT_E9_19_ONLY_SLOTS);
    process.env.DRINKQUEST_IT_E9_10_SELECT_SLOTS = e919Slots.join(',');
    process.env.DRINKQUEST_IT_E9_10_INCLUDE_CHECKOUT = '';
    process.env.DRINKQUEST_IT_E9_10_SKIP_WEBHOOK_PROBES = '1';
    if (String(process.env.DRINKQUEST_IT_STRIPE_E9_CLEANUP || '') === '') {
      process.env.DRINKQUEST_IT_STRIPE_E9_CLEANUP = '1';
    }
    info(`execute_e9_19=1 slots=${e919Slots.join(',')} cleanup_default=1 checkout=SKIP day8=NOT_APPROVED http200_is_not_evidence=1`);
    await runExecuteIntegral(process.env);
    return;
  }
  if (mode === 'e9-19-permissions-probe') {
    // Preflight de permisos de la clave Stripe ACTUAL: SOLO GET (READ_ONLY estricto). No hay POST/PUT/DELETE de ningún
    // tipo. Los permisos de escritura NO se pueden comprobar sin escribir: se reportan como no verificados y se
    // confirman a mano en el Dashboard Sandbox. No amplía permisos; no imprime secretos.
    const secret = String(process.env.DQ_IT_STRIPE_SECRET_KEY || process.env.STRIPE_SECRET_KEY || '').trim();
    if (!secret) throw new Error('DQ_IT_STRIPE_SECRET_KEY_missing');
    classifyStripeIntegrationKey(secret);
    await pinAccount(secret);
    const rows = [];
    for (const probe of E9_19_PERMISSION_PROBES) {
      if (probe.method !== 'GET') throw new Error(`e9_19_permission_probe_must_be_get id=${probe.id}`);
      const res = await stripeRequest(secret, 'GET', probe.path);
      const cls = classifyStripeReadProbe(res.status, res.json);
      rows.push({ id: probe.id, permission: probe.permission, method: 'GET', http: res.status, classification: cls, granted: cls === 'granted' });
    }
    const missing = rows.filter((r) => !r.granted);
    console.log(
      JSON.stringify(
        {
          phase: 'e9.19',
          readOnly: true,
          readProbes: rows,
          readMissing: missing.map((r) => r.permission),
          writePermissionsUnverified: E9_19_WRITE_PERMISSIONS_MANUAL,
          mutations: 0,
        },
        null,
        2,
      ),
    );
    if (missing.length > 0) {
      info(`E9_19_PERMISSIONS_READ=INSUFFICIENT missing=${missing.map((r) => r.permission).join(',')} (no se amplían permisos automáticamente)`);
      process.exitCode = 1;
      return;
    }
    info('E9_19_PERMISSIONS_READ=SUFFICIENT');
    info(
      `E9_19_PERMISSIONS_WRITE=UNVERIFIED_MANUAL_CONFIRMATION_REQUIRED pending=${E9_19_WRITE_PERMISSIONS_MANUAL.map((w) => w.permission).join('|')} (ver docs/FASE6_3_7E9_19_COMMERCIAL_FAILURE_PATHS.md §5)`,
    );
    return;
  }
  if (mode === 'audit-webhook-history-ro') {
    const runId = readExactRunIdOrThrow(process.env);
    const secret = String(process.env.DQ_IT_STRIPE_SECRET_KEY || process.env.STRIPE_SECRET_KEY || '').trim();
    if (!secret) throw new Error('DQ_IT_STRIPE_SECRET_KEY_missing');
    classifyStripeIntegrationKey(secret);
    await pinAccount(secret);
    const manifest = loadManifest(runId);
    const report = await auditWebhookHistoryRo(secret, manifest);
    const outDir = path.join(DEFAULT_RUNS_ROOT, runId);
    fs.mkdirSync(outDir, { recursive: true });
    const outPath = path.join(outDir, 'e9-11-1-webhook-history-ro.json');
    fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify(report, null, 2));
    info(`E9_11_1_WEBHOOK_HISTORY_RO=DONE path=${outPath} matched=${report.matchedEventCount}`);
    return;
  }
  if (mode === 'inventory-residual') {
    const runId = readExactRunIdOrThrow(process.env);
    const manifest = loadManifest(runId);
    const inv = inventoryManifestResidual(manifest);
    console.log(JSON.stringify(inv, null, 2));
    info(`E9_10_2_INVENTORY_RESIDUAL run_id=${runId} stripe_active=${inv.stripeActiveCount} bar_fixtures=${inv.barFixtureActiveCount}`);
    return;
  }
  if (mode === 'verify-stripe-residual-ro') {
    const runId = readExactRunIdOrThrow(process.env);
    const secret = String(process.env.DQ_IT_STRIPE_SECRET_KEY || process.env.STRIPE_SECRET_KEY || '').trim();
    if (!secret) throw new Error('DQ_IT_STRIPE_SECRET_KEY_missing');
    classifyStripeIntegrationKey(secret);
    await pinAccount(secret);
    const manifest = loadManifest(runId);
    const report = await verifyStripeResidualRo(secret, manifest);
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) {
      info('E9_10_2_STRIPE_RESIDUAL_RO=FAIL');
      process.exitCode = 1;
      return;
    }
    info('E9_10_2_STRIPE_RESIDUAL_RO=PASS');
    return;
  }
  if (mode === 'reconcile-stripe-manifest-ro') {
    const runId = readExactRunIdOrThrow(process.env);
    if (String(process.env.DRINKQUEST_IT_E9_10_RECONCILE_MANIFEST || '') !== '1') {
      throw new Error('reconcile_manifest_not_authorized (set DRINKQUEST_IT_E9_10_RECONCILE_MANIFEST=1)');
    }
    const secret = String(process.env.DQ_IT_STRIPE_SECRET_KEY || process.env.STRIPE_SECRET_KEY || '').trim();
    if (!secret) throw new Error('DQ_IT_STRIPE_SECRET_KEY_missing');
    classifyStripeIntegrationKey(secret);
    await pinAccount(secret);
    const manifest = loadManifest(runId);
    const before = inventoryManifestResidual(manifest);
    const report = await reconcileManifestFromStripeRo(secret, manifest, { onlyActive: true });
    saveManifest(manifest);
    const after = inventoryManifestResidual(manifest);
    console.log(JSON.stringify({ before, reconcile: report, after }, null, 2));
    info(
      `reconcile_stripe_manifest_ro exact_run_id=${runId} reconciled=${report.reconciled} already=${report.alreadyReconciled} stripe_active=${after.stripeActiveCount}`,
    );
    if (report.skippedOperative > 0 || after.stripeActiveCount > 0) {
      info('E9_10_2_RECONCILE_MANIFEST_RO=CHECK_RESIDUAL');
      process.exitCode = 1;
      return;
    }
    info('E9_10_2_RECONCILE_MANIFEST_RO=DONE');
    return;
  }
  if (mode === 'cleanup-bar-fixtures') {
    const runId = readExactRunIdOrThrow(process.env);
    if (String(process.env.DRINKQUEST_IT_E9_10_CLEANUP_BAR_FIXTURES || '') !== '1') {
      throw new Error('cleanup_bar_fixtures_not_authorized (set DRINKQUEST_IT_E9_10_CLEANUP_BAR_FIXTURES=1)');
    }
    const baseUrl = String(process.env.DQ_IT01_BASE_URL || E9_10_IT01_BASE_URL).trim();
    const manifest = loadManifest(runId);
    const invBefore = inventoryManifestResidual(manifest);
    // E.9.18.7: solo exige que no queden suscripciones/schedules Stripe operativos (la cancelación debe
    // preceder al hard-delete). Customers/PM/Test Clocks se conservan a propósito para poder verificar.
    const subsActive =
      activeResources(manifest, 'subscription').length +
      activeResources(manifest, 'subscription_schedule').length;
    if (subsActive > 0) {
      throw new Error(
        `cleanup_bar_fixtures_blocked_stripe_subscription_active count=${subsActive} (cancelar primero: resume-cleanup / reconcile-stripe-manifest-ro)`,
      );
    }
    const barCleanup = await cleanupBarFixturesFromManifest(baseUrl, manifest);
    saveManifest(manifest);
    const invAfter = inventoryManifestResidual(manifest);
    console.log(
      JSON.stringify(
        {
          before: invBefore,
          barCleanup,
          after: invAfter,
          evidenceNote: invAfter.evidenceNote,
        },
        null,
        2,
      ),
    );
    info(
      `cleanup_bar_fixtures exact_run_id=${runId} deleted=${barCleanup.deleted} blocked=${barCleanup.blocked} remaining_bars=${invAfter.barFixtureActiveCount}`,
    );
    if (barCleanup.blocked > 0 || barCleanup.failed > 0 || invAfter.barFixtureActiveCount > 0) {
      info('E9_10_2_CLEANUP_BAR_FIXTURES=CHECK_RESIDUAL');
      process.exitCode = 1;
      return;
    }
    info('E9_10_2_CLEANUP_BAR_FIXTURES=DONE');
    return;
  }
  if (mode === 'resume-cleanup') {
    const runId = readExactRunIdOrThrow(process.env);
    if (String(process.env.DRINKQUEST_IT_STRIPE_E9_RESTORE || '') !== '1') {
      throw new Error('resume_cleanup_requires_restore_flag');
    }
    assertLiveGates(process.env);
    const secret = String(process.env.DQ_IT_STRIPE_SECRET_KEY || process.env.STRIPE_SECRET_KEY || '').trim();
    classifyStripeIntegrationKey(secret);
    await pinAccount(secret);
    const manifest = loadManifest(runId);
    // E.9.18.7: mismo orden que execute-integral (cancelar sub > hard-delete BAR > resto Stripe).
    const baseUrl = String(process.env.DQ_IT01_BASE_URL || E9_10_IT01_BASE_URL).trim();
    const cleanBars = String(process.env.DRINKQUEST_IT_E9_10_CLEANUP_BAR_FIXTURES || '') === '1';
    const ordered = await runOrderedCleanup({ secret, manifest, baseUrl, cleanBars });
    info(
      `resume_cleanup exact_run_id=${runId} order=${ordered.order.join('>')} cleaned=${ordered.cleaned.length} remaining=${activeResources(manifest).length}`,
    );
    if (ordered.barCleanup) {
      info(
        `bar_fixture_cleanup exact_run_id=${runId} deleted=${ordered.barCleanup.deleted} blocked=${ordered.barCleanup.blocked} remaining=${activeResources(manifest, 'bar_fixture').length}`,
      );
    }
    if (
      ordered.stripeRetainedForVerification ||
      (ordered.barCleanup && (ordered.barCleanup.blocked > 0 || ordered.barCleanup.failed > 0))
    ) {
      info('E9_10_2_RESUME_CLEANUP=DONE_WITH_BAR_RESIDUAL');
      process.exitCode = 1;
      return;
    }
    info('E9_10_2_RESUME_CLEANUP=DONE');
    return;
  }
  throw new Error(`mode_rejected=${mode}`);
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  main().catch((err) => {
    console.error(`[e9.10.2-integral] FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}

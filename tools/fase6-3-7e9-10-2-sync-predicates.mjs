/**
 * E.9.11.1 — Predicados de sincronización Stripe↔DrinkQuest (puro, 0 red).
 * Evita falsos PASS por trial local TRIAL/EXPLORER + subscriptionActive.
 */

/** Unix seconds de trialEndsAt en /bars/me/access; null si ausente/inválido. */
export function accessTrialEndUnix(access) {
  const raw = access?.trialEndsAt;
  if (!raw) return null;
  const ms = Date.parse(String(raw));
  if (!Number.isFinite(ms)) return null;
  return Math.floor(ms / 1000);
}

/**
 * Identidad fixture Stripe: metadata.barId en customer+subscription y customer de la sub.
 * No prueba que DrinkQuest haya persistido IDs; solo que el fixture está bien etiquetado.
 */
export function stripeFixtureIdentityOk({ customer, subscription, barId }) {
  const bid = String(barId || '').trim();
  if (!bid || !customer?.id || !subscription?.id) return false;
  const custBar = String(customer?.metadata?.barId || '').trim();
  const subBar = String(subscription?.metadata?.barId || '').trim();
  if (custBar !== bid || subBar !== bid) return false;
  const subCust =
    typeof subscription.customer === 'string'
      ? subscription.customer
      : subscription.customer?.id;
  return String(subCust || '') === String(customer.id);
}

/**
 * Prueba de vínculo real vía /bars/me/access (sin stripeCustomerId en DTO).
 * - Stripe active → DQ ACTIVE (+ plan si se pide).
 * - Stripe trialing → DQ TRIAL y trialEndsAt al segundo = Stripe trial_end
 *   (el trial local de registro casi nunca coincide al segundo con Test Clock).
 * - Stripe past_due → DQ PAST_DUE.
 * Nunca acepta solo plan EXPLORER / subscriptionActive sobre trial local.
 */
export function isStripeSyncedAccess(access, stripeSub, { expectedPlan } = {}) {
  if (!access?.barId || !stripeSub) return false;
  if (expectedPlan && access.plan !== expectedPlan) return false;

  const stripeStatus = String(stripeSub.status || '').toLowerCase();

  if (stripeStatus === 'active') {
    return access.status === 'ACTIVE';
  }
  if (stripeStatus === 'trialing') {
    const stripeTrialEnd = Number(stripeSub.trial_end);
    if (!Number.isFinite(stripeTrialEnd) || stripeTrialEnd <= 0) return false;
    const localUnix = accessTrialEndUnix(access);
    return access.status === 'TRIAL' && localUnix === stripeTrialEnd;
  }
  if (stripeStatus === 'past_due') {
    return access.status === 'PAST_DUE';
  }
  if (stripeStatus === 'canceled') {
    return access.status === 'CANCELED';
  }
  return false;
}

/** Baseline local típico tras register BAR (enmascara sync). */
export function looksLikeUnsyncedLocalTrial(access) {
  if (!access) return false;
  return (
    access.status === 'TRIAL' &&
    access.plan === 'EXPLORER' &&
    access.access?.subscriptionActive === true
  );
}

/** T11 mid: cambio de plan en trial — solo LEGEND. */
export function predicateTrialPlanChangeMid(access) {
  return access.status === 'TRIAL' && access.plan === 'LEGEND';
}

/** T11 fin / C01 post: LEGEND ACTIVE con beneficios activos. */
export function predicateLegendActive(access) {
  return (
    access.status === 'ACTIVE' &&
    access.plan === 'LEGEND' &&
    access.access?.subscriptionActive === true
  );
}

/** Pre-estado C01/C04/F01 tras sync de sub active EXPLORER. */
export function predicateExplorerActive(access) {
  return access.status === 'ACTIVE' && access.plan === 'EXPLORER';
}

/**
 * C04 post: conserva EXPLORER ACTIVE (vínculo previo), sin LEGEND.
 * Requiere status ACTIVE (no trial local).
 */
export function predicateExplorerKeptAfterFailedUpgrade(access) {
  return (
    access.status === 'ACTIVE' &&
    access.plan === 'EXPLORER' &&
    access.access?.canGenerateQr === true &&
    access.access?.canUsePromotions !== true
  );
}

/**
 * F01: PAST_DUE obligatorio + gracia comercial (subscriptionActive/QR).
 * Prohibido usar subscriptionActive solo / TRIAL baseline.
 */
export function predicatePastDueWithGraceDay0(access) {
  return (
    access.status === 'PAST_DUE' &&
    access.access?.subscriptionActive === true &&
    access.access?.canGenerateQr === true
  );
}

/**
 * Stripe C04: debe haber rechazo efectivo (402/card_error) o incomplete,
 * y el price debe permanecer EXPLORER. HTTP 200 “sin cambio” sin decline ≠ PASS.
 */
export function stripeUpgradeDeclineKeptPrior({
  upgradeHttp,
  upgradeBody,
  priorPriceId,
  priceAfter,
  subStatusAfter,
  isDeclineHttp,
}) {
  const kept = priceAfter === priorPriceId;
  if (!kept) return false;
  if (typeof isDeclineHttp === 'function' && isDeclineHttp(upgradeHttp, upgradeBody)) {
    return true;
  }
  const st = String(subStatusAfter || '').toLowerCase();
  if (st === 'incomplete' || st === 'past_due' || st === 'unpaid') return true;
  // pending_if_incomplete a veces deja active+precio anterior sin 402 legible
  const pending = upgradeBody?.pending_update != null;
  if (Number(upgradeHttp) === 200 && pending && kept) return true;
  return false;
}

// ---------------------------------------------------------------------------
// E.9.19 — predicados estrictos para upgrade rechazado, primer cobro rechazado,
// renovación rechazada (inicio de gracia) y recuperación por pago. Puro, 0 red.
// Un HTTP 200/402 NUNCA basta: se exige el estado Stripe Y el estado/beneficios DrinkQuest.
// ---------------------------------------------------------------------------

export const E9_19_GRACE_DAYS = 7;
const E9_19_DAY_MS = 86_400_000;

function accessFlags(access) {
  return access && typeof access === 'object' && access.access && typeof access.access === 'object'
    ? access.access
    : {};
}

function graceWindowMs(access) {
  const s = Date.parse(String(access?.graceStartedAt ?? ''));
  const e = Date.parse(String(access?.graceEndsAt ?? ''));
  if (!Number.isFinite(s) || !Number.isFinite(e)) return null;
  return e - s;
}

function planAllowsPromotionsForE919(plan) {
  return plan === 'INTERMEDIATE' || plan === 'LEGEND';
}

/**
 * Upgrade rechazado: DrinkQuest conserva el plan anterior ACTIVE con SUS beneficios
 * (nunca los del plan rechazado). commercialState puede ser PAID_ACTIVE o
 * UPGRADE_PENDING_PAYMENT (pending upgrade local), pero el plan efectivo no cambia.
 */
export function predicateUpgradeRejectedKeepsPlan(access, { priorPlan = 'EXPLORER', rejectedPlan = 'LEGEND' } = {}) {
  if (!access || access.status !== 'ACTIVE') return false;
  if (access.plan !== priorPlan || access.plan === rejectedPlan) return false;
  const f = accessFlags(access);
  if (f.subscriptionActive !== true || f.canGenerateQr !== true) return false;
  const promos = planAllowsPromotionsForE919(priorPlan);
  if (f.canUsePromotions !== promos) return false;
  if (access.qrEnabled !== true) return false;
  if (access.promoEnabled === true && !promos) return false;
  if (!['PAID_ACTIVE', 'UPGRADE_PENDING_PAYMENT'].includes(String(access.commercialState || ''))) return false;
  if (access.pendingPlan != null && access.pendingPlan !== rejectedPlan) return false;
  return true;
}

/**
 * Primer cobro rechazado (post-trial): PAST_DUE SIN gracia y SIN beneficios pagados.
 * TRIAL-06: el primer cobro fallido no otorga gracia de 7 días.
 */
export function predicateFirstChargeRejectedNoPaidAccess(access) {
  if (!access || access.status !== 'PAST_DUE') return false;
  const f = accessFlags(access);
  if (f.subscriptionActive !== false || f.canGenerateQr !== false || f.canUsePromotions !== false) return false;
  if (access.qrEnabled === true || access.promoEnabled === true) return false;
  if (access.commercialState !== 'FIRST_PAYMENT_REJECTED') return false;
  if (access.graceStartedAt != null || access.graceEndsAt != null) return false;
  return true;
}

/**
 * Renovación rechazada (suscripción previamente pagada): PAST_DUE + gracia de N días
 * (default 7) con beneficios del plan vigente. Solo prueba el INICIO de la gracia:
 * NO prueba el vencimiento del día 8 (E9-T15/F03).
 */
export function predicateRenewalGraceStarted(access, { plan = 'EXPLORER', graceDays = E9_19_GRACE_DAYS } = {}) {
  if (!access || access.status !== 'PAST_DUE' || access.plan !== plan) return false;
  const f = accessFlags(access);
  if (f.subscriptionActive !== true || f.canGenerateQr !== true) return false;
  if (f.canUsePromotions !== planAllowsPromotionsForE919(plan)) return false;
  if (access.commercialState !== 'RENEWAL_GRACE') return false;
  const win = graceWindowMs(access);
  if (win == null) return false;
  return Math.abs(win - graceDays * E9_19_DAY_MS) <= 1000;
}

/**
 * Clasificación del resultado de `renewal-grace` SIN debilitar `predicateRenewalGraceStarted`.
 * - PASS: Stripe prueba el rechazo de la renovación y DrinkQuest inició la gracia exacta de 7 días con beneficios.
 * - FAIL (defecto comercial confirmado, evidencia conservada):
 *     · `FAIL_R1_GRACE_NOT_STARTED`: Stripe rechazó la renovación y DrinkQuest quedó PAST_DUE SIN gracia (candidato R1:
 *       `customer.subscription.updated(past_due)` procesado antes que `invoice.payment_failed`).
 *     · `FAIL_GRACE_STATE_MISMATCH`: hay gracia pero ventana/beneficios/plan no cumplen la política.
 * - PENDING (inconcluso; no se afirma defecto): Stripe no probó el rechazo, no hay lectura de access, o DrinkQuest sigue
 *   en un estado que aún no es PAST_DUE (p. ej. el webhook no llegó).
 */
export function classifyRenewalGraceOutcome({ stripeRenewalRejected, access, plan = 'EXPLORER', graceDays = E9_19_GRACE_DAYS } = {}) {
  if (stripeRenewalRejected !== true) {
    return { verdict: 'PENDING', status: 'PENDING_STRIPE_RENEWAL_REJECTION_NOT_PROVEN', r1Candidate: false };
  }
  if (!access || typeof access !== 'object') {
    return { verdict: 'PENDING', status: 'PENDING_NO_ACCESS_EVIDENCE', r1Candidate: false };
  }
  if (predicateRenewalGraceStarted(access, { plan, graceDays })) {
    return { verdict: 'PASS', status: 'PASS', r1Candidate: false };
  }
  if (access.status === 'PAST_DUE') {
    if (access.commercialState !== 'RENEWAL_GRACE' && access.graceStartedAt == null && access.graceEndsAt == null) {
      return { verdict: 'FAIL', status: 'FAIL_R1_GRACE_NOT_STARTED', r1Candidate: true };
    }
    return { verdict: 'FAIL', status: 'FAIL_GRACE_STATE_MISMATCH', r1Candidate: false };
  }
  return { verdict: 'PENDING', status: 'PENDING_ACCESS_NOT_PAST_DUE', r1Candidate: false };
}

/** Recuperación por pago: ACTIVE pagado, sin gracia, sin pendientes, beneficios del plan restaurados. */
export function predicateRecoveredPaidActive(access, { plan = 'EXPLORER' } = {}) {
  if (!access || access.status !== 'ACTIVE' || access.plan !== plan) return false;
  const f = accessFlags(access);
  if (f.subscriptionActive !== true || f.canGenerateQr !== true) return false;
  if (f.canUsePromotions !== planAllowsPromotionsForE919(plan)) return false;
  if (access.commercialState !== 'PAID_ACTIVE') return false;
  if (access.graceStartedAt != null || access.graceEndsAt != null) return false;
  if (access.pendingPlan != null || access.cancelAtPeriodEnd === true) return false;
  return true;
}

function invoiceOf(sub) {
  const li = sub?.latest_invoice;
  return li && typeof li === 'object' ? li : null;
}

function invoiceBelongsToSub(invoice, sub) {
  const sid = resolveInvoiceSubscriptionId(invoice);
  return Boolean(sid && sub?.id && sid === sub.id);
}

/**
 * Stripe: primer cobro post-trial rechazado. Exige trial vencido (trial_end <= reloj),
 * sub past_due/unpaid y factura abierta con intento fallido (billing_reason=subscription_cycle).
 */
export function stripeFirstChargeRejectedObserved(sub, { clockUnix = null } = {}) {
  const inv = invoiceOf(sub);
  if (!sub || !inv) return false;
  if (!['past_due', 'unpaid'].includes(String(sub.status || ''))) return false;
  if (clockUnix != null && Number.isFinite(sub.trial_end) && sub.trial_end > clockUnix) return false;
  return (
    invoiceBelongsToSub(inv, sub) &&
    inv.status === 'open' &&
    inv.billing_reason === 'subscription_cycle' &&
    Number(inv.attempt_count) >= 1
  );
}

/** Stripe: renovación rechazada de sub previamente pagada (past_due + factura open subscription_cycle). */
export function stripeRenewalRejectedObserved(sub) {
  const inv = invoiceOf(sub);
  if (!sub || !inv) return false;
  if (sub.status !== 'past_due') return false;
  return (
    invoiceBelongsToSub(inv, sub) &&
    inv.status === 'open' &&
    inv.billing_reason === 'subscription_cycle' &&
    Number(inv.attempt_count) >= 1
  );
}

/** Stripe: recuperación efectiva = pago aceptado (pay.paid>=1, sin errores) y sub ACTIVE (no trialing). */
export function stripeRecoveryObserved({ sub, pay }) {
  if (!sub || sub.status !== 'active') return false;
  if (!pay || !(Number(pay.paid) >= 1)) return false;
  return !Array.isArray(pay.errors) || pay.errors.length === 0;
}

/**
 * Upgrade rechazado en Stripe: precio anterior conservado, sub 'active' (el rechazo no degrada el plan vigente)
 * y rechazo efectivo (402/card_error) o pending_update sin aplicar. HTTP 200 sin rechazo/pending ≠ evidencia.
 */
export function stripeUpgradeRejectedStrict({ upgradeHttp, upgradeBody, priorPriceId, priceAfter, subStatusAfter, isDeclineHttp }) {
  if (priceAfter !== priorPriceId) return false;
  if (String(subStatusAfter || '') !== 'active') return false;
  if (typeof isDeclineHttp === 'function' && isDeclineHttp(upgradeHttp, upgradeBody)) return true;
  return Number(upgradeHttp) === 200 && upgradeBody?.pending_update != null;
}

/**
 * Coincidencia Stripe↔DrinkQuest: estado (vía isStripeSyncedAccess) y plan.
 * priceToPlan: { price_xxx: 'EXPLORER', ... }. Devuelve { ok, mismatches[] } para persistir como evidencia.
 */
export function evaluateStripeDrinkQuestAlignment({ stripeSub, access, priceToPlan, expectedPlan }) {
  const mismatches = [];
  if (!stripeSub || !access) return { ok: false, mismatches: ['missing_input'] };
  if (!isStripeSyncedAccess(access, stripeSub, { expectedPlan })) mismatches.push('status_or_plan_not_synced');
  const priceId = stripeSub.items?.data?.[0]?.price?.id;
  const stripePlan = priceToPlan?.[priceId] ?? null;
  if (stripePlan !== expectedPlan) mismatches.push(`stripe_price_plan=${stripePlan}`);
  if (access.plan !== expectedPlan) mismatches.push(`dq_plan=${access.plan}`);
  return { ok: mismatches.length === 0, mismatches };
}

/**
 * Clasifica el resultado de un probe de permiso de LECTURA (solo GET). 200 = concedido; 403/permission_error = falta.
 * IMPORTANTE: un 404 NO es prueba de permiso (y menos de escritura): se devuelve 'inconclusive'. Los permisos de
 * escritura nunca se infieren de respuestas a POST; se confirman manualmente en el Dashboard Sandbox.
 */
export function classifyStripeReadProbe(status, body) {
  const st = Number(status) || 0;
  const type = String(body?.error?.type || '').toLowerCase();
  const code = String(body?.error?.code || '').toLowerCase();
  const msg = String(body?.error?.message || '').toLowerCase();
  if (st === 401) return 'credentials_invalid';
  if (st === 403 || type === 'permission_error' || code === 'permission_error' || msg.includes('permission')) {
    return 'missing';
  }
  if (st === 200) return 'granted';
  if (st === 404 || code === 'resource_missing') return 'inconclusive';
  return 'unexpected';
}

/** Invalidación explícita de PASS falsos del run d71e9a1d. */
export const E9_D71_FALSE_PASS_INVALIDATIONS = Object.freeze([
  {
    runId: 'd71e9a1d',
    caseId: 'E9-C04-upgrade-declined-keeps-plan',
    priorStatus: 'PASS',
    newStatus: 'INVALIDATED_FALSE_PASS',
    reason:
      'Predicado aceptaba TRIAL/EXPLORER local; declineAtUpgrade=false; sin vínculo ACTIVE demostrado',
  },
  {
    runId: 'd71e9a1d',
    caseId: 'E9-F01/F02/F04-renewal-fail-grace-day0',
    priorStatus: 'PASS',
    newStatus: 'INVALIDATED_FALSE_PASS',
    reason:
      'Predicado PAST_DUE||subscriptionActive: trial local tiene subscriptionActive=true; Stripe past_due no reflejado',
  },
]);

/** Alias de selección (execute-selective). */
export const E9_10_2_SELECT_ALIASES = Object.freeze({
  'sync-smoke': Object.freeze(['sync-smoke']),
  'core-sync': Object.freeze(['sync-smoke', 'trial-chg', 'upgrade-ok', 'upgrade-fail', 'renewal-grace']),
  t11: Object.freeze(['trial-chg']),
  c01: Object.freeze(['upgrade-ok']),
  c04: Object.freeze(['upgrade-fail']),
  f01: Object.freeze(['renewal-grace']),
  // E.9.19: rutas de fallo agrupadas (sin sync-smoke ni upgrade-ok).
  e919: Object.freeze(['upgrade-fail', 'first-charge-fail', 'renewal-grace']),
});

/** Slots E.9.19 en orden de ejecución. */
export const E9_19_SLOTS = Object.freeze(['upgrade-fail', 'first-charge-fail', 'renewal-grace']);

/** E.9.19.1: evidencia YA aprobada (run 322b68b6: PASS canApprove + recuperación). No se repite. */
export const E9_19_APPROVED_SLOTS = Object.freeze(['first-charge-fail']);

/** E.9.19.1: escenarios pendientes/fallidos a revalidar tras el fix backend (R1 + upgrade rechazado). */
export const E9_19_1_REVALIDATION_SLOTS = Object.freeze(['upgrade-fail', 'renewal-grace']);

/**
 * Resuelve los slots de `execute-e9-19`. Por defecto SOLO los pendientes/fallidos (E9_19_1_REVALIDATION_SLOTS).
 * Un slot ya aprobado nunca se repite; un slot fuera de E.9.19 se rechaza.
 */
export function resolveE919Slots(envValue) {
  const raw = String(envValue ?? '').trim();
  if (!raw) return [...E9_19_1_REVALIDATION_SLOTS];
  const out = [];
  for (const s of raw.split(',').map((x) => x.trim()).filter(Boolean)) {
    if (E9_19_APPROVED_SLOTS.includes(s)) throw new Error(`e9_19_slot_already_approved slot=${s} (no se repite)`);
    if (!E9_19_SLOTS.includes(s)) throw new Error(`e9_19_slot_unknown slot=${s}`);
    if (!out.includes(s)) out.push(s);
  }
  if (out.length === 0) throw new Error('e9_19_slots_empty');
  return out;
}

/**
 * Parsea DRINKQUEST_IT_E9_10_SELECT_SLOTS (csv o alias).
 * null = todos los linked (modo integral completo).
 */
export function parseSelectSlots(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const parts = s
    .split(/[,+\s]+/)
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) return null;
  const out = new Set();
  for (const p of parts) {
    if (E9_10_2_SELECT_ALIASES[p]) {
      for (const slot of E9_10_2_SELECT_ALIASES[p]) out.add(slot);
    } else {
      out.add(p);
    }
  }
  return [...out];
}

/**
 * Dahlia / API 2026+: subscription en invoice puede vivir en
 * invoice.subscription o parent.subscription_details.subscription.
 */
export function resolveInvoiceSubscriptionId(invoice) {
  if (!invoice || typeof invoice !== 'object') return null;
  const top = invoice.subscription;
  if (typeof top === 'string' && top.trim()) return top.trim();
  if (top && typeof top === 'object' && typeof top.id === 'string') return top.id;
  const nested = invoice.parent?.subscription_details?.subscription;
  if (typeof nested === 'string' && nested.trim()) return nested.trim();
  if (nested && typeof nested === 'object' && typeof nested.id === 'string') return nested.id;
  return null;
}

export function classifyInvoiceSubscriptionCompat(invoice) {
  const top =
    typeof invoice?.subscription === 'string'
      ? invoice.subscription
      : invoice?.subscription?.id || null;
  const dahlia = resolveInvoiceSubscriptionId(invoice);
  const nestedOnly = !top && !!dahlia;
  return {
    subscriptionId: dahlia,
    topLevelPresent: Boolean(top),
    dahliaNestedPresent: Boolean(
      invoice?.parent?.subscription_details?.subscription,
    ),
    nestedOnly,
    compatibleWithLegacyHandler: Boolean(top),
    note: nestedOnly
      ? 'subscription solo en parent.subscription_details (riesgo no-op si handler lee invoice.subscription)'
      : top
        ? 'invoice.subscription top-level presente'
        : 'sin referencia de subscription en payload',
  };
}

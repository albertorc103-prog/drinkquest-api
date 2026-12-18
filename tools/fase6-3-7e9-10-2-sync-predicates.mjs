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
});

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

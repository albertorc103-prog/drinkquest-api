/**
 * E.9.16 — Matriz comercial aprobada (pura, 0 red).
 * No altera precios, límites ni beneficios. Solo describe lo ya aprobado.
 */

export const E916_PLANS = Object.freeze(['EXPLORER', 'INTERMEDIATE', 'LEGEND']);

export const E916_STATES = Object.freeze([
  'TRIAL_ACTIVE',
  'TRIAL_EXPIRED',
  'PAID_ACTIVE',
  'RENEWAL_GRACE',
  'GRACE_EXPIRED',
  'FIRST_PAYMENT_REJECTED',
  'UPGRADE_REJECTED',
  'UPGRADE_APPLIED',
  'DOWNGRADE_SCHEDULED',
  'CANCEL_AT_PERIOD_END',
  'CANCELED',
  'PAYMENT_RECOVERED',
]);

export const E916_ACTIVE_STATES = Object.freeze([
  'TRIAL_ACTIVE',
  'PAID_ACTIVE',
  'RENEWAL_GRACE',
  'UPGRADE_REJECTED',
  'UPGRADE_APPLIED',
  'DOWNGRADE_SCHEDULED',
  'CANCEL_AT_PERIOD_END',
  'PAYMENT_RECOVERED',
]);

export const E916_PLAN_TIER = Object.freeze({
  EXPLORER: 'basic',
  INTERMEDIATE: 'trends',
  LEGEND: 'advanced',
});

export function isCommerciallyActive(state) {
  return E916_ACTIVE_STATES.includes(String(state || ''));
}

/**
 * /bars/me/access.commercialState no replica todos los escenarios E.9.16.
 * Trial vencido se expone como FIRST_PAYMENT_REJECTED; upgrade/recuperación
 * vuelven a PAID_ACTIVE si el plan vigente sigue activo.
 */
export function expectedApiCommercialState(state) {
  switch (String(state || '')) {
    case 'TRIAL_EXPIRED':
    case 'FIRST_PAYMENT_REJECTED':
      return 'FIRST_PAYMENT_REJECTED';
    case 'UPGRADE_REJECTED':
    case 'UPGRADE_APPLIED':
    case 'PAYMENT_RECOVERED':
      return 'PAID_ACTIVE';
    default:
      return String(state || '');
  }
}

export function effectivePlanForState(plan, state) {
  const normalized = String(plan || '').toUpperCase();
  if (state === 'UPGRADE_REJECTED') return normalized;
  return normalized;
}

export function planAllowsPromotions(plan) {
  return plan === 'INTERMEDIATE' || plan === 'LEGEND';
}

export function planAllowsSpecialDrinks(plan) {
  return plan === 'INTERMEDIATE' || plan === 'LEGEND';
}

export function planAllowsLegendSurfaces(plan) {
  return plan === 'LEGEND';
}

export function planAllowsSelfMenu(plan) {
  return plan === 'INTERMEDIATE' || plan === 'LEGEND';
}

/**
 * Expectativa de una superficie para plan+estado.
 * allow = el endpoint de beneficio debe conceder; deny = debe rechazar.
 * visible = el local debe aparecer en el feed/mapa público.
 */
export function expectedSurface(plan, state, surface) {
  const active = isCommerciallyActive(state);
  const p = effectivePlanForState(plan, state);

  switch (surface) {
    case 'access':
      return {
        subscriptionActive: active,
        canGenerateQr: active,
        canUsePromotions: active && planAllowsPromotions(p),
      };
    case 'qrAnalytics':
      return active
        ? { outcome: 'allow', planTier: E916_PLAN_TIER[p] }
        : { outcome: 'deny' };
    case 'promotionsCreate':
      return active && planAllowsPromotions(p) ? { outcome: 'allow' } : { outcome: 'deny' };
    case 'specialDrinksCreate':
      return active && planAllowsSpecialDrinks(p) ? { outcome: 'allow' } : { outcome: 'deny' };
    case 'menuSelfService':
      return active && planAllowsSelfMenu(p) ? { outcome: 'allow' } : { outcome: 'deny' };
    case 'magazineStrong':
    case 'rooftopDeclare':
    case 'venueEventsCreate':
    case 'reservationsOwner':
    case 'missionsOwner':
    case 'globalEventsOwner':
      return active && planAllowsLegendSurfaces(p) ? { outcome: 'allow' } : { outcome: 'deny' };
    case 'mapFeatured':
      return {
        visible: active,
        legendBoost: active && p === 'LEGEND',
      };
    case 'promotionsFeed':
      return { visible: active && planAllowsPromotions(p) };
    case 'specialDrinksFeed':
      return { visible: active && planAllowsSpecialDrinks(p) };
    case 'magazineFeed':
    case 'rooftopFeed':
    case 'venueEventsFeed':
    case 'reservationsBookable':
    case 'missionsFeed':
      return { visible: active && planAllowsLegendSurfaces(p) };
    case 'recoveryUnblocked':
      return { outcome: 'allow' };
    default:
      throw new Error(`unknown_surface ${surface}`);
  }
}

export const E916_BENEFIT_SURFACES = Object.freeze([
  'qrAnalytics',
  'promotionsCreate',
  'specialDrinksCreate',
  'menuSelfService',
  'magazineStrong',
  'rooftopDeclare',
  'venueEventsCreate',
  'globalEventsOwner',
  'reservationsOwner',
  'missionsOwner',
]);

export const E916_VISIBILITY_SURFACES = Object.freeze([
  'mapFeatured',
  'promotionsFeed',
  'specialDrinksFeed',
  'magazineFeed',
  'rooftopFeed',
  'venueEventsFeed',
  'reservationsBookable',
  'missionsFeed',
]);

export const E916_RECOVERY_SURFACES = Object.freeze([
  'barsMe',
  'barsAccess',
  'barsDashboard',
  'checkout',
  'sync',
  'cancelAtPeriodEnd',
  'accountDeleteOrAssist',
]);

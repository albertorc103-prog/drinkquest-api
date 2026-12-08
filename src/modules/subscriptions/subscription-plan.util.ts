import { DrinkRarity, SubscriptionPlan } from '@prisma/client';
import { BarFeature, planHasFeature } from './bar-feature.util';

export { BarFeature, planHasFeature, featuresForPlan } from './bar-feature.util';

/** Cupos de bebidas especializadas por rareza (0 = no permitido). */
export type SpecialDrinkRarityQuotas = Record<DrinkRarity, number>;

/** Planes aceptados en API (incluye alias legacy BASIC/PRO). */
export const SUBSCRIPTION_PLAN_INPUTS = [
  'EXPLORER',
  'INTERMEDIATE',
  'INTERMEDIO',
  'MIXOLOGIST',
  'MEDIUM',
  'LEGEND',
  'LEGENDARY',
  'PREMIUM',
  'BASIC',
  'PRO',
  'FREE',
] as const;

export function normalizeSubscriptionPlan(
  plan?: string | SubscriptionPlan | null,
): SubscriptionPlan {
  switch (String(plan ?? SubscriptionPlan.EXPLORER).toUpperCase()) {
    case 'INTERMEDIATE':
    case 'INTERMEDIO':
    case 'MIXOLOGIST':
    case 'MEDIUM':
    case 'PRO':
      return SubscriptionPlan.INTERMEDIATE;
    case 'LEGEND':
    case 'LEGENDARY':
    case 'PREMIUM':
      return SubscriptionPlan.LEGEND;
    case 'EXPLORER':
    case 'BASIC':
    case 'FREE':
    default:
      return SubscriptionPlan.EXPLORER;
  }
}

/** Promociones habilitadas para todos los planes (Explorer con tope de activas). */
export function promotionsEnabledForPlan(plan: SubscriptionPlan): boolean {
  switch (normalizeSubscriptionPlan(plan)) {
    case SubscriptionPlan.EXPLORER:
    case SubscriptionPlan.INTERMEDIATE:
    case SubscriptionPlan.LEGEND:
      return true;
    default:
      return false;
  }
}

/**
 * Límite de promociones ACTIVAS simultáneas por plan.
 * `null` = ilimitado en código.
 * SEC-7A-20: discrepancia comercial — política de negocio describe Explorer
 * **sin promociones**, pero el código tiene `promoEnabled=true` y tope **3**
 * activas; Mixologist/Legend sin tope. No modificar sin autorización.
 */
export function activePromotionLimitForPlan(plan: SubscriptionPlan): number | null {
  switch (normalizeSubscriptionPlan(plan)) {
    case SubscriptionPlan.EXPLORER:
      return 3;
    case SubscriptionPlan.INTERMEDIATE:
    case SubscriptionPlan.LEGEND:
    default:
      return null;
  }
}

export function subscriptionPlanPriceMxn(plan: SubscriptionPlan): number {
  switch (plan) {
    case SubscriptionPlan.INTERMEDIATE:
      return 1000;
    case SubscriptionPlan.LEGEND:
      return 1500;
    case SubscriptionPlan.EXPLORER:
    default:
      return 499;
  }
}

/** Plan Explorer: el admin asigna hasta N bebidas del catálogo para QR. */
export function explorerQrDrinkLimit(): number {
  return 15;
}

export function isExplorerPlan(plan: SubscriptionPlan): boolean {
  return normalizeSubscriptionPlan(plan) === SubscriptionPlan.EXPLORER;
}

export function qrDrinkLimitForPlan(plan: SubscriptionPlan): number | null {
  return isExplorerPlan(plan) ? explorerQrDrinkLimit() : null;
}

/** Bebidas especializadas del local: Mixologist y Legend. */
export function specialDrinksEnabledForPlan(plan: SubscriptionPlan): boolean {
  const normalized = normalizeSubscriptionPlan(plan);
  return (
    normalized === SubscriptionPlan.INTERMEDIATE ||
    normalized === SubscriptionPlan.LEGEND
  );
}

/**
 * Cupos por rareza:
 * - Mixologist: 3 comunes (resto 0)
 * - Legend: 5 comunes, 3 raras, 2 épicas, 1 legendaria
 */
export function specialDrinkQuotasForPlan(
  plan: SubscriptionPlan,
): SpecialDrinkRarityQuotas | null {
  switch (normalizeSubscriptionPlan(plan)) {
    case SubscriptionPlan.INTERMEDIATE:
      return {
        [DrinkRarity.COMMON]: 3,
        [DrinkRarity.RARE]: 0,
        [DrinkRarity.EPIC]: 0,
        [DrinkRarity.LEGENDARY]: 0,
      };
    case SubscriptionPlan.LEGEND:
      return {
        [DrinkRarity.COMMON]: 5,
        [DrinkRarity.RARE]: 3,
        [DrinkRarity.EPIC]: 2,
        [DrinkRarity.LEGENDARY]: 1,
      };
    default:
      return null;
  }
}

/** Suma de cupos (tope total de slots no eliminados). */
export function specialDrinkLimitForPlan(plan: SubscriptionPlan): number | null {
  const quotas = specialDrinkQuotasForPlan(plan);
  if (!quotas) return null;
  return Object.values(quotas).reduce((sum, n) => sum + n, 0);
}

export function specialDrinkXpForRarity(rarity: DrinkRarity): number {
  switch (rarity) {
    case DrinkRarity.RARE:
      return 25;
    case DrinkRarity.EPIC:
      return 50;
    case DrinkRarity.LEGENDARY:
      return 100;
    case DrinkRarity.COMMON:
    default:
      return 10;
  }
}

/** Temporada de misiones del local: feature BAR_MISSIONS (mapa de entitlements). */
export function barMissionsEnabledForPlan(plan: SubscriptionPlan): boolean {
  return planHasFeature(normalizeSubscriptionPlan(plan), BarFeature.BAR_MISSIONS);
}

/** Medalla de local configurable (v2): feature BAR_CUSTOM_MEDAL. */
export function barCustomMedalEnabledForPlan(plan: SubscriptionPlan): boolean {
  return planHasFeature(normalizeSubscriptionPlan(plan), BarFeature.BAR_CUSTOM_MEDAL);
}

/** Eventos temáticos Happy Hour (Navidad, aniversario, etc.): solo Legend. */
export function thematicEventsEnabledForPlan(plan: SubscriptionPlan): boolean {
  return normalizeSubscriptionPlan(plan) === SubscriptionPlan.LEGEND;
}

/** Rooftop (terraza/jardín + paquetes): solo Legend. */
export function rooftopEnabledForPlan(plan: SubscriptionPlan): boolean {
  return normalizeSubscriptionPlan(plan) === SubscriptionPlan.LEGEND;
}

/** Reservas de mesa (nombre, personas, fecha; sin depósito): solo Legend. */
export function reservationsEnabledForPlan(plan: SubscriptionPlan): boolean {
  return normalizeSubscriptionPlan(plan) === SubscriptionPlan.LEGEND;
}

/** Participación en eventos globales DrinkQuest: solo Legend. */
export function globalEventsEnabledForPlan(plan: SubscriptionPlan): boolean {
  return normalizeSubscriptionPlan(plan) === SubscriptionPlan.LEGEND;
}

/** Preferencia / FEATURED en promociones Happy Hour: solo Legend. */
export function promoPriorityEnabledForPlan(plan: SubscriptionPlan): boolean {
  return normalizeSubscriptionPlan(plan) === SubscriptionPlan.LEGEND;
}

/** Publicar promos de shots / bebidas fuertes en magazine Fuerte: solo Legend. */
export function strongMagazinePromoEnabledForPlan(plan: SubscriptionPlan): boolean {
  return normalizeSubscriptionPlan(plan) === SubscriptionPlan.LEGEND;
}

/** Tope de piezas publicadas en Fuerte por local Legend. */
export function strongMagazinePromoLimit(): number {
  return 5;
}

/** Publicar experiencias ParaDate en magazine: solo Legend. */
export function paraDateMagazinePromoEnabledForPlan(plan: SubscriptionPlan): boolean {
  return normalizeSubscriptionPlan(plan) === SubscriptionPlan.LEGEND;
}

/** Tope de piezas publicadas en ParaDate por local Legend. */
export function paraDateMagazinePromoLimit(): number {
  return 5;
}

/** Prioridad base añadida al ranking de promos Legend. */
export function legendPromoPriorityBoost(): number {
  return 50;
}

/** Boost en mapa del consumidor (ordenar Legend primero): solo Legend. */
export function featuredMapBoostForPlan(plan: SubscriptionPlan): boolean {
  return normalizeSubscriptionPlan(plan) === SubscriptionPlan.LEGEND;
}

/**
 * Tendencias 7 días + top bebidas: Mixologist y Legend.
 * Explorer solo recibe KPIs del día.
 */
export function analyticsTrendsEnabledForPlan(plan: SubscriptionPlan): boolean {
  return normalizeSubscriptionPlan(plan) !== SubscriptionPlan.EXPLORER;
}

/** Horas pico: Mixologist y Legend. */
export function analyticsPeakHoursEnabledForPlan(plan: SubscriptionPlan): boolean {
  return normalizeSubscriptionPlan(plan) !== SubscriptionPlan.EXPLORER;
}

/**
 * Audiencia (nuevos/recurrentes), engagement y ranking completo: solo Legend.
 * Mixologist recibe top 3 bebidas; Legend top 8.
 */
export function advancedAnalyticsEnabledForPlan(plan: SubscriptionPlan): boolean {
  return normalizeSubscriptionPlan(plan) === SubscriptionPlan.LEGEND;
}

export type BarAnalyticsPayload = {
  unlocksToday: number;
  unlocksYesterday: number;
  mostPopularDrink: string;
  uniqueUsers: number;
  totalScans: number;
  weeklyActivity: number[];
  topDrinks: Array<{ name: string; count: number }>;
  peakHours: number[];
  newUsers: number;
  returningUsers: number;
  updatedAt: string;
  planTier: 'basic' | 'trends' | 'advanced';
};

/** Recorta campos premium según el plan (enforcement servidor). */
export function shapeAnalyticsForPlan(
  raw: Omit<BarAnalyticsPayload, 'planTier'>,
  plan: SubscriptionPlan,
): BarAnalyticsPayload {
  const normalized = normalizeSubscriptionPlan(plan);
  const trends = analyticsTrendsEnabledForPlan(normalized);
  const peakHours = analyticsPeakHoursEnabledForPlan(normalized);
  const advanced = advancedAnalyticsEnabledForPlan(normalized);

  if (!trends) {
    return {
      ...raw,
      weeklyActivity: Array.from({ length: 7 }, () => 0),
      topDrinks: [],
      peakHours: Array.from({ length: 24 }, () => 0),
      newUsers: 0,
      returningUsers: 0,
      planTier: 'basic',
    };
  }

  return {
    ...raw,
    weeklyActivity: raw.weeklyActivity,
    topDrinks: raw.topDrinks.slice(0, advanced ? 8 : 3),
    peakHours: peakHours ? raw.peakHours : Array.from({ length: 24 }, () => 0),
    newUsers: advanced ? raw.newUsers : 0,
    returningUsers: advanced ? raw.returningUsers : 0,
    planTier: advanced ? 'advanced' : 'trends',
  };
}

/** Eventos publicitarios del lugar: solo Legend. */
export function venueEventsEnabledForPlan(plan: SubscriptionPlan): boolean {
  return normalizeSubscriptionPlan(plan) === SubscriptionPlan.LEGEND;
}

/** Texto de políticas que el bar debe aceptar antes de publicar un evento. */
export const VENUE_EVENT_POLICY_LINES: readonly string[] = [
  'No publicar retos ni concursos que incentiven embriaguez o abuso del consumo de alcohol.',
  'No publicar contenido sexual.',
  'DrinkQuest puede retirar la publicidad si incumple estas políticas.',
] as const;

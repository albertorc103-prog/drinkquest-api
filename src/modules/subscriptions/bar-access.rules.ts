import {
  BarSubscription,
  Prisma,
  SubscriptionPlan,
  SubscriptionStatus,
} from '@prisma/client';
import { resolveAppNow } from '../../common/time/app-clock.util';
import { BarAccessDenialReason } from './enums/bar-access-denial-reason.enum';
import { AccessDecision } from './interfaces/access-decision.interface';

export type SubscriptionSlice = Pick<
  BarSubscription,
  'status' | 'trialEndsAt' | 'currentPeriodEnd' | 'canceledAt' | 'qrEnabled' | 'promoEnabled'
> & {
  /** Ausente en selects legacy → sin gracia (comportamiento pre-E.9.3). */
  graceEndsAt?: Date | null;
};

/** Select Prisma centralizado para evaluar vigencia comercial y periodo de gracia (DEC-06). */
export const SUBSCRIPTION_ACCESS_SELECT = {
  plan: true,
  status: true,
  trialEndsAt: true,
  currentPeriodEnd: true,
  canceledAt: true,
  graceEndsAt: true,
  qrEnabled: true,
  promoEnabled: true,
} as const satisfies Prisma.BarSubscriptionSelect;

/**
 * Predicado Prisma centralizado equivalente a `evaluateSubscriptionActive`:
 * - TRIAL vigente (sin trialEndsAt o trialEndsAt >= now)
 * - ACTIVE vigente (sin currentPeriodEnd o currentPeriodEnd >= now)
 * - PAST_DUE dentro del periodo de gracia (graceEndsAt >= now) — DEC-06
 * Excluye SUSPENDED, CANCELED, PAST_DUE sin gracia (primer cobro fallido) y gracia/trial/periodo vencidos.
 */
export function buildActiveSubscriptionWhere(
  now: Date = resolveAppNow(),
): Prisma.BarSubscriptionWhereInput {
  return {
    OR: [
      {
        status: SubscriptionStatus.TRIAL,
        OR: [{ trialEndsAt: null }, { trialEndsAt: { gte: now } }],
      },
      {
        status: SubscriptionStatus.ACTIVE,
        OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { gte: now } }],
      },
      {
        status: SubscriptionStatus.PAST_DUE,
        graceEndsAt: { gte: now },
      },
    ],
  };
}

/**
 * Predicado Prisma centralizado para filtrar suscripción vigente restringida a uno o más planes.
 */
export function buildActivePlanSubscriptionWhere(
  plans: SubscriptionPlan | readonly SubscriptionPlan[],
  now: Date = resolveAppNow(),
): Prisma.BarSubscriptionWhereInput {
  const planFilter: Prisma.EnumSubscriptionPlanFilter | SubscriptionPlan = Array.isArray(plans)
    ? { in: [...plans] }
    : (plans as SubscriptionPlan);
  return {
    plan: planFilter,
    ...buildActiveSubscriptionWhere(now),
  };
}

const MESSAGES: Record<BarAccessDenialReason, string> = {
  [BarAccessDenialReason.BAR_NOT_FOUND]: 'Local no encontrado o no autorizado.',
  [BarAccessDenialReason.SUBSCRIPTION_MISSING]:
    'Este local no tiene suscripción activa. Contacta con soporte.',
  [BarAccessDenialReason.SUBSCRIPTION_SUSPENDED]:
    'Tu local está suspendido. Renueva o contacta con soporte para reactivar el acceso.',
  [BarAccessDenialReason.SUBSCRIPTION_CANCELED]:
    'La suscripción de este local fue cancelada.',
  [BarAccessDenialReason.SUBSCRIPTION_PAST_DUE]:
    'La suscripción tiene pagos pendientes. Regulariza el plan para continuar.',
  [BarAccessDenialReason.SUBSCRIPTION_GRACE_EXPIRED]:
    'El periodo de gracia ha finalizado. Regulariza el pago para recuperar el acceso.',
  [BarAccessDenialReason.SUBSCRIPTION_EXPIRED]:
    'La suscripción ha vencido. Renueva tu plan para seguir usando la plataforma.',
  [BarAccessDenialReason.TRIAL_EXPIRED]:
    'El periodo de prueba ha finalizado. Activa un plan para continuar.',
  [BarAccessDenialReason.QR_DISABLED]:
    'La generación de códigos QR está deshabilitada para este local.',
  [BarAccessDenialReason.PROMOTIONS_DISABLED]:
    'Las promociones están deshabilitadas para este local.',
};

export function denial(reason: BarAccessDenialReason): AccessDecision {
  return { allowed: false, reason, message: MESSAGES[reason] };
}

export function allow(): AccessDecision {
  return { allowed: true };
}

/** Suscripción en buen estado (trial vigente, plan activo no vencido o gracia vigente DEC-06). */
export function evaluateSubscriptionActive(
  subscription: SubscriptionSlice | null,
  now: Date = resolveAppNow(),
): AccessDecision {
  if (!subscription) {
    return denial(BarAccessDenialReason.SUBSCRIPTION_MISSING);
  }

  switch (subscription.status) {
    case SubscriptionStatus.SUSPENDED:
      return denial(BarAccessDenialReason.SUBSCRIPTION_SUSPENDED);
    case SubscriptionStatus.CANCELED:
      return denial(BarAccessDenialReason.SUBSCRIPTION_CANCELED);
    case SubscriptionStatus.PAST_DUE: {
      // DEC-06: acceso comercial durante gracia; suspensión efectiva al vencer (reloj app).
      if (subscription.graceEndsAt && subscription.graceEndsAt >= now) {
        return allow();
      }
      if (subscription.graceEndsAt && subscription.graceEndsAt < now) {
        return denial(BarAccessDenialReason.SUBSCRIPTION_GRACE_EXPIRED);
      }
      return denial(BarAccessDenialReason.SUBSCRIPTION_PAST_DUE);
    }
    case SubscriptionStatus.TRIAL:
      if (subscription.trialEndsAt && subscription.trialEndsAt < now) {
        return denial(BarAccessDenialReason.TRIAL_EXPIRED);
      }
      return allow();
    case SubscriptionStatus.ACTIVE:
      if (subscription.currentPeriodEnd && subscription.currentPeriodEnd < now) {
        return denial(BarAccessDenialReason.SUBSCRIPTION_EXPIRED);
      }
      return allow();
    default:
      return denial(BarAccessDenialReason.SUBSCRIPTION_MISSING);
  }
}

export function evaluateQrAccess(
  subscription: SubscriptionSlice | null,
  now: Date = resolveAppNow(),
): AccessDecision {
  const base = evaluateSubscriptionActive(subscription, now);
  if (!base.allowed) return base;
  if (!subscription!.qrEnabled) {
    return denial(BarAccessDenialReason.QR_DISABLED);
  }
  return allow();
}

export function evaluatePromotionsAccess(
  subscription: SubscriptionSlice | null,
  now: Date = resolveAppNow(),
): AccessDecision {
  const base = evaluateSubscriptionActive(subscription, now);
  if (!base.allowed) return base;
  if (!subscription!.promoEnabled) {
    return denial(BarAccessDenialReason.PROMOTIONS_DISABLED);
  }
  return allow();
}

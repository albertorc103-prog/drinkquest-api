import { SubscriptionPlan, SubscriptionStatus } from '@prisma/client';
import { resolveAppNow } from '../../common/time/app-clock.util';
import { isGraceActive } from './stripe-commercial-policy.util';

/**
 * Vista comercial DrinkQuest (no es el enum Stripe crudo).
 * Reutiliza SubscriptionStatus + flags locales; no inventa enums Prisma.
 */
export type DrinkQuestCommercialState =
  | 'TRIAL_ACTIVE'
  | 'PAID_ACTIVE'
  | 'UPGRADE_PENDING_PAYMENT'
  | 'DOWNGRADE_SCHEDULED'
  | 'CANCEL_AT_PERIOD_END'
  | 'FIRST_PAYMENT_REJECTED'
  | 'RENEWAL_GRACE'
  | 'GRACE_EXPIRED'
  | 'SUSPENDED'
  | 'CANCELED'
  | 'CLOSED_BUSINESS';

export type CommercialStateInput = {
  status: SubscriptionStatus;
  plan: SubscriptionPlan;
  trialEndsAt?: Date | null;
  graceEndsAt?: Date | null;
  pendingPlanKind?: string | null;
  cancelAtPeriodEnd?: boolean;
  barCommerciallyClosed?: boolean;
  now?: Date;
};

export function resolveDrinkQuestCommercialState(
  input: CommercialStateInput,
): DrinkQuestCommercialState {
  const now = input.now ?? resolveAppNow();
  if (input.barCommerciallyClosed) return 'CLOSED_BUSINESS';
  if (input.status === SubscriptionStatus.SUSPENDED) return 'SUSPENDED';
  if (input.status === SubscriptionStatus.CANCELED) return 'CANCELED';

  if (input.status === SubscriptionStatus.TRIAL) {
    if (input.trialEndsAt && input.trialEndsAt < now) return 'FIRST_PAYMENT_REJECTED';
    return 'TRIAL_ACTIVE';
  }

  if (input.status === SubscriptionStatus.PAST_DUE) {
    if (isGraceActive(input.graceEndsAt, now)) return 'RENEWAL_GRACE';
    if (input.graceEndsAt && input.graceEndsAt < now) return 'GRACE_EXPIRED';
    // Sin gracia: típico primer cobro post-trial rechazado (TRIAL-06).
    return 'FIRST_PAYMENT_REJECTED';
  }

  if (input.status === SubscriptionStatus.ACTIVE) {
    if (input.pendingPlanKind === 'UPGRADE') return 'UPGRADE_PENDING_PAYMENT';
    if (input.pendingPlanKind === 'DOWNGRADE') return 'DOWNGRADE_SCHEDULED';
    if (input.cancelAtPeriodEnd) return 'CANCEL_AT_PERIOD_END';
    return 'PAID_ACTIVE';
  }

  return 'SUSPENDED';
}

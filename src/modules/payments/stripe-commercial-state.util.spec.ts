import { SubscriptionPlan, SubscriptionStatus } from '@prisma/client';
import { resolveDrinkQuestCommercialState } from './stripe-commercial-state.util';

describe('resolveDrinkQuestCommercialState', () => {
  const now = new Date('2025-06-01T12:00:00.000Z');
  const base = {
    plan: SubscriptionPlan.EXPLORER,
    now,
  };

  it('distingue trial, gracia, primer rechazo y upgrade pendiente', () => {
    expect(
      resolveDrinkQuestCommercialState({
        ...base,
        status: SubscriptionStatus.TRIAL,
        trialEndsAt: new Date('2025-06-20'),
      }),
    ).toBe('TRIAL_ACTIVE');

    expect(
      resolveDrinkQuestCommercialState({
        ...base,
        status: SubscriptionStatus.PAST_DUE,
        graceEndsAt: new Date('2025-06-08'),
      }),
    ).toBe('RENEWAL_GRACE');

    expect(
      resolveDrinkQuestCommercialState({
        ...base,
        status: SubscriptionStatus.PAST_DUE,
        graceEndsAt: null,
      }),
    ).toBe('FIRST_PAYMENT_REJECTED');

    expect(
      resolveDrinkQuestCommercialState({
        ...base,
        status: SubscriptionStatus.ACTIVE,
        pendingPlanKind: 'UPGRADE',
      }),
    ).toBe('UPGRADE_PENDING_PAYMENT');

    expect(
      resolveDrinkQuestCommercialState({
        ...base,
        status: SubscriptionStatus.ACTIVE,
        cancelAtPeriodEnd: true,
      }),
    ).toBe('CANCEL_AT_PERIOD_END');

    expect(
      resolveDrinkQuestCommercialState({
        ...base,
        status: SubscriptionStatus.ACTIVE,
        barCommerciallyClosed: true,
      }),
    ).toBe('CLOSED_BUSINESS');
  });
});

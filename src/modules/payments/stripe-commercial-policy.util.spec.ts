import { SubscriptionPlan, SubscriptionStatus } from '@prisma/client';
import {
  comparePlans,
  commercialBenefitsDuringGrace,
  computeGraceEndsAt,
  hashTrialEligibilityKey,
  isGraceActive,
  isStripeCheckoutTrialEnabled,
  planRank,
  resolveSubscriptionPeriodEnd,
  shouldApplyPlanFromStripe,
  shouldStartGrace,
  stickyGraceWindow,
} from './stripe-commercial-policy.util';

describe('stripe-commercial-policy.util', () => {
  describe('planRank / comparePlans', () => {
    it('ordena Explorer < Mixologist < Legend', () => {
      expect(planRank(SubscriptionPlan.EXPLORER)).toBe(1);
      expect(planRank(SubscriptionPlan.INTERMEDIATE)).toBe(2);
      expect(planRank(SubscriptionPlan.LEGEND)).toBe(3);
      expect(comparePlans('EXPLORER', 'LEGEND')).toBe('upgrade');
      expect(comparePlans('LEGEND', 'INTERMEDIATE')).toBe('downgrade');
      expect(comparePlans('MIXOLOGIST', 'INTERMEDIATE')).toBe('same');
    });
  });

  describe('resolveSubscriptionPeriodEnd', () => {
    it('usa current_period_end de la suscripción', () => {
      const d = resolveSubscriptionPeriodEnd({ current_period_end: 1_700_000_000 });
      expect(d?.toISOString()).toBe(new Date(1_700_000_000 * 1000).toISOString());
    });

    it('cae al periodo del subscription item (API dahlia)', () => {
      const d = resolveSubscriptionPeriodEnd({
        current_period_end: null,
        items: { data: [{ current_period_end: 1_700_000_100 }] },
      });
      expect(d?.getTime()).toBe(1_700_000_100 * 1000);
    });
  });

  describe('grace DEC-06', () => {
    const failureAt = new Date('2025-06-01T00:00:00.000Z');

    it('inicia gracia solo tras renovación de ACTIVE', () => {
      expect(
        shouldStartGrace({
          previousLocalStatus: SubscriptionStatus.ACTIVE,
          billingReason: 'subscription_cycle',
        }),
      ).toBe(true);
      expect(
        shouldStartGrace({
          previousLocalStatus: SubscriptionStatus.TRIAL,
          billingReason: 'subscription_cycle',
        }),
      ).toBe(false);
      expect(
        shouldStartGrace({
          previousLocalStatus: SubscriptionStatus.ACTIVE,
          billingReason: 'subscription_create',
        }),
      ).toBe(false);
    });

    it('E.9.19.1 (R1): tras PAST_DUE sin gracia solo inicia con evidencia de periodo pagado previo', () => {
      const base = {
        previousLocalStatus: SubscriptionStatus.PAST_DUE,
        billingReason: 'subscription_cycle',
      };
      expect(shouldStartGrace({ ...base, hasPriorPaidPeriod: true })).toBe(true);
      expect(shouldStartGrace({ ...base, hasPriorPaidPeriod: false })).toBe(false);
      expect(shouldStartGrace({ ...base, hasPriorPaidPeriod: null })).toBe(false);
      expect(shouldStartGrace(base)).toBe(false);
      // upgrade / alta / manual nunca inician gracia, aun con evidencia
      for (const reason of ['subscription_update', 'subscription_create', 'manual']) {
        expect(
          shouldStartGrace({ ...base, billingReason: reason, hasPriorPaidPeriod: true }),
        ).toBe(false);
      }
      // estados no pagados nunca inician gracia
      for (const st of [SubscriptionStatus.TRIAL, SubscriptionStatus.CANCELED, SubscriptionStatus.SUSPENDED]) {
        expect(
          shouldStartGrace({ previousLocalStatus: st, billingReason: 'subscription_cycle', hasPriorPaidPeriod: true }),
        ).toBe(false);
      }
    });

    it('ventana sticky no se reinicia', () => {
      const first = stickyGraceWindow(null, null, failureAt, 7);
      expect(first.endsAt).toEqual(computeGraceEndsAt(failureAt, 7));
      const laterFailure = new Date('2025-06-03T00:00:00.000Z');
      const second = stickyGraceWindow(first.startedAt, first.endsAt, laterFailure, 7);
      expect(second.startedAt).toEqual(first.startedAt);
      expect(second.endsAt).toEqual(first.endsAt);
    });

    it('beneficios solo mientras gracia activa (reloj DrinkQuest)', () => {
      const ends = new Date('2025-06-08T00:00:00.000Z');
      expect(isGraceActive(ends, new Date('2025-06-05T00:00:00.000Z'))).toBe(true);
      expect(commercialBenefitsDuringGrace(ends, new Date('2025-06-05T00:00:00.000Z'))).toEqual({
        withinGrace: true,
        qrEnabled: true,
        promoEnabled: true,
      });
      expect(commercialBenefitsDuringGrace(ends, new Date('2025-06-09T00:00:00.000Z')).withinGrace).toBe(
        false,
      );
    });
  });

  describe('shouldApplyPlanFromStripe DEC-02', () => {
    it('bloquea plan si hay pending_update o incomplete', () => {
      expect(
        shouldApplyPlanFromStripe({ pendingUpdate: { expires_at: 1 }, stripeStatus: 'active' }),
      ).toBe(false);
      expect(shouldApplyPlanFromStripe({ pendingUpdate: null, stripeStatus: 'incomplete' })).toBe(
        false,
      );
      expect(
        shouldApplyPlanFromStripe({
          pendingUpdate: null,
          stripeStatus: 'past_due',
          localPendingPlanKind: 'UPGRADE',
        }),
      ).toBe(false);
      expect(shouldApplyPlanFromStripe({ pendingUpdate: null, stripeStatus: 'active' })).toBe(true);
    });
  });

  describe('trial config / eligibility', () => {
    it('trial Stripe checkout off por defecto', () => {
      expect(isStripeCheckoutTrialEnabled(undefined)).toBe(false);
      expect(isStripeCheckoutTrialEnabled('true')).toBe(true);
    });

    it('hash de elegibilidad estable y sin PII en claro', () => {
      const a = hashTrialEligibilityKey({ taxIdNormalized: ' RFC-123 ' });
      const b = hashTrialEligibilityKey({ taxIdNormalized: 'rfc-123' });
      expect(a).toBe(b);
      expect(a.startsWith('dq_trial_v1:')).toBe(true);
      expect(a.includes('rfc-123')).toBe(false);
    });
  });
});

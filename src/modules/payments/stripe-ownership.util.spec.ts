import {
  StripeOwnershipError,
  assertCheckoutSessionOwnership,
  claimedBarIdFromCheckoutSession,
  normalizeCheckoutSessionId,
  resolveConsistentBarId,
  resolveInvoiceSubscriptionId,
  stripeMetadataValue,
  stripeRefId,
} from './stripe-ownership.util';
import { BAR_A, BAR_B, OWNER_A, OWNER_B, checkoutSession } from './stripe-ownership.mock';

function reasonOf(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (err) {
    return err instanceof StripeOwnershipError ? err.reason : `unexpected:${String(err)}`;
  }
}

describe('stripe-ownership.util', () => {
  const ownerA = { barId: BAR_A, ownerUserId: OWNER_A, stripeCustomerId: 'cus_A' };

  describe('helpers', () => {
    it('stripeRefId acepta string u objeto expandido y descarta vacíos', () => {
      expect(stripeRefId('cus_A')).toBe('cus_A');
      expect(stripeRefId({ id: 'cus_A' })).toBe('cus_A');
      expect(stripeRefId('  ')).toBeNull();
      expect(stripeRefId(null)).toBeNull();
    });

    it('stripeMetadataValue trata vacío como ausente', () => {
      expect(stripeMetadataValue({ barId: ' ' }, 'barId')).toBeNull();
      expect(stripeMetadataValue({ barId: BAR_A }, 'barId')).toBe(BAR_A);
      expect(stripeMetadataValue(null, 'barId')).toBeNull();
    });

    it('normalizeCheckoutSessionId solo acepta forma cs_*', () => {
      expect(normalizeCheckoutSessionId('cs_test_a1B2')).toBe('cs_test_a1B2');
      expect(normalizeCheckoutSessionId(' cs_live_X9 ')).toBe('cs_live_X9');
      expect(normalizeCheckoutSessionId('{CHECKOUT_SESSION_ID}')).toBeNull();
      expect(normalizeCheckoutSessionId('sub_A')).toBeNull();
      expect(normalizeCheckoutSessionId('cs_test_../x')).toBeNull();
      expect(normalizeCheckoutSessionId(123)).toBeNull();
      expect(normalizeCheckoutSessionId(null)).toBeNull();
    });

    it('resolveConsistentBarId: ninguna → null; iguales → valor; distintas → error', () => {
      expect(resolveConsistentBarId([null, undefined], 'subscription_bar_mismatch')).toBeNull();
      expect(resolveConsistentBarId([BAR_A, null, BAR_A], 'subscription_bar_mismatch')).toBe(BAR_A);
      expect(
        reasonOf(() => resolveConsistentBarId([BAR_A, BAR_B], 'subscription_bar_mismatch')),
      ).toBe('subscription_bar_mismatch');
    });

    it('claimedBarIdFromCheckoutSession rechaza metadata vs client_reference_id contradictorios', () => {
      expect(claimedBarIdFromCheckoutSession(checkoutSession())).toBe(BAR_A);
      expect(
        reasonOf(() =>
          claimedBarIdFromCheckoutSession(checkoutSession({ client_reference_id: BAR_B })),
        ),
      ).toBe('checkout_session_bar_mismatch');
    });

    describe('resolveInvoiceSubscriptionId (E.9.11.3 / H-API-1 Dahlia)', () => {
      it('estructura legacy: invoice.subscription string', () => {
        expect(resolveInvoiceSubscriptionId({ subscription: 'sub_legacy' })).toBe('sub_legacy');
      });

      it('estructura legacy: invoice.subscription objeto expandido', () => {
        expect(resolveInvoiceSubscriptionId({ subscription: { id: 'sub_exp' } })).toBe('sub_exp');
      });

      it('estructura Dahlia: parent.subscription_details.subscription string', () => {
        expect(
          resolveInvoiceSubscriptionId({
            subscription: null,
            parent: { subscription_details: { subscription: 'sub_dahlia' } },
          }),
        ).toBe('sub_dahlia');
      });

      it('estructura Dahlia: parent.subscription_details.subscription expandido', () => {
        expect(
          resolveInvoiceSubscriptionId({
            parent: { subscription_details: { subscription: { id: 'sub_dahlia_obj' } } },
          }),
        ).toBe('sub_dahlia_obj');
      });

      it('prefiere top-level si ambos existen', () => {
        expect(
          resolveInvoiceSubscriptionId({
            subscription: 'sub_top',
            parent: { subscription_details: { subscription: 'sub_nested' } },
          }),
        ).toBe('sub_top');
      });

      it('sin suscripción asociada → null', () => {
        expect(resolveInvoiceSubscriptionId({ id: 'in_x' })).toBeNull();
        expect(resolveInvoiceSubscriptionId({ subscription: null, parent: {} })).toBeNull();
        expect(resolveInvoiceSubscriptionId(null)).toBeNull();
        expect(resolveInvoiceSubscriptionId(undefined)).toBeNull();
      });
    });
  });

  describe('assertCheckoutSessionOwnership', () => {
    it('titularidad correcta', () => {
      expect(reasonOf(() => assertCheckoutSessionOwnership(checkoutSession(), ownerA))).toBeNull();
    });

    it('Checkout Session ajena (metadata y client_reference_id de otro bar)', () => {
      const foreign = checkoutSession({
        metadata: { barId: BAR_B, ownerUserId: OWNER_B },
        client_reference_id: BAR_B,
        customer: 'cus_B',
      });
      expect(reasonOf(() => assertCheckoutSessionOwnership(foreign, ownerA))).toBe(
        'checkout_session_bar_mismatch',
      );
    });

    it('ownerUserId contradictorio', () => {
      const s = checkoutSession({ metadata: { barId: BAR_A, ownerUserId: OWNER_B } });
      expect(reasonOf(() => assertCheckoutSessionOwnership(s, ownerA))).toBe(
        'checkout_session_owner_mismatch',
      );
    });

    it('Customer ajeno', () => {
      expect(
        reasonOf(() => assertCheckoutSessionOwnership(checkoutSession({ customer: 'cus_B' }), ownerA)),
      ).toBe('checkout_session_customer_mismatch');
    });

    it('modo distinto de subscription', () => {
      expect(
        reasonOf(() => assertCheckoutSessionOwnership(checkoutSession({ mode: 'payment' }), ownerA)),
      ).toBe('checkout_session_mode');
    });

    it('legacy sin referencias de bar pero con customer local → válido', () => {
      const legacy = checkoutSession({ metadata: {}, client_reference_id: null, customer: 'cus_A' });
      expect(reasonOf(() => assertCheckoutSessionOwnership(legacy, ownerA))).toBeNull();
    });

    it('legacy sin referencias de bar ni customer local → inverificable', () => {
      const legacy = checkoutSession({ metadata: {}, client_reference_id: null, customer: 'cus_X' });
      expect(
        reasonOf(() =>
          assertCheckoutSessionOwnership(legacy, { ...ownerA, stripeCustomerId: null }),
        ),
      ).toBe('checkout_session_unverifiable');
      expect(
        reasonOf(() =>
          assertCheckoutSessionOwnership(
            checkoutSession({ metadata: {}, client_reference_id: null, customer: null }),
            ownerA,
          ),
        ),
      ).toBe('checkout_session_unverifiable');
    });
  });
});

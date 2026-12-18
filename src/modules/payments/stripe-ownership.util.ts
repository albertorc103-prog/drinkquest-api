import type Stripe from 'stripe';

/** IDs que Stripe sustituye en `{CHECKOUT_SESSION_ID}` (`cs_test_…` / `cs_live_…`). */
export const STRIPE_CHECKOUT_SESSION_ID_PATTERN = /^cs_[A-Za-z0-9_]{1,250}$/;

export const STRIPE_OWNERSHIP_DENIED_MESSAGE =
  'No se pudo verificar la titularidad de la suscripción Stripe para este local.';

export type StripeOwnershipFailureReason =
  | 'checkout_session_mode'
  | 'checkout_session_bar_mismatch'
  | 'checkout_session_owner_mismatch'
  | 'checkout_session_customer_mismatch'
  | 'checkout_session_unverifiable'
  | 'subscription_session_mismatch'
  | 'subscription_bar_mismatch'
  | 'subscription_customer_mismatch'
  | 'subscription_unverifiable';

export class StripeOwnershipError extends Error {
  constructor(readonly reason: StripeOwnershipFailureReason) {
    super(reason);
    this.name = 'StripeOwnershipError';
  }
}

type StripeRef = string | { id: string } | null | undefined;

export function stripeRefId(ref: StripeRef): string | null {
  if (!ref) return null;
  const id = typeof ref === 'string' ? ref : ref.id;
  const trimmed = typeof id === 'string' ? id.trim() : '';
  return trimmed || null;
}

/**
 * E.9.11.3 / H-API-1: ID de Subscription en Invoice.
 * Compatible con API legacy (`invoice.subscription`) y Dahlia
 * (`invoice.parent.subscription_details.subscription`); string u objeto expandido.
 * Prefiere top-level si está presente; no lanza.
 */
export function resolveInvoiceSubscriptionId(
  invoice: Stripe.Invoice | Record<string, unknown> | null | undefined,
): string | null {
  if (!invoice || typeof invoice !== 'object') return null;
  const top = stripeRefId(
    (invoice as { subscription?: StripeRef }).subscription as StripeRef,
  );
  if (top) return top;

  const parent = (invoice as { parent?: unknown }).parent;
  if (!parent || typeof parent !== 'object') return null;
  const details = (parent as { subscription_details?: unknown }).subscription_details;
  if (!details || typeof details !== 'object') return null;
  return stripeRefId(
    (details as { subscription?: StripeRef }).subscription as StripeRef,
  );
}

export function stripeMetadataValue(
  metadata: Stripe.Metadata | null | undefined,
  key: string,
): string | null {
  const raw = metadata?.[key];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed || null;
}

/** Devuelve el ID solo si tiene forma de Checkout Session; cualquier otro valor se ignora. */
export function normalizeCheckoutSessionId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return STRIPE_CHECKOUT_SESSION_ID_PATTERN.test(trimmed) ? trimmed : null;
}

/**
 * Todas las referencias presentes deben apuntar al mismo bar.
 * `null` si no hay ninguna; lanza si se contradicen.
 */
export function resolveConsistentBarId(
  refs: ReadonlyArray<string | null | undefined>,
  reason: StripeOwnershipFailureReason,
): string | null {
  const present = [...new Set(refs.filter((r): r is string => !!r))];
  if (present.length > 1) throw new StripeOwnershipError(reason);
  return present[0] ?? null;
}

/** barId declarado por una Checkout Session (`metadata.barId` / `client_reference_id`). */
export function claimedBarIdFromCheckoutSession(session: Stripe.Checkout.Session): string | null {
  return resolveConsistentBarId(
    [stripeMetadataValue(session.metadata, 'barId'), session.client_reference_id?.trim() || null],
    'checkout_session_bar_mismatch',
  );
}

export type CheckoutSessionOwnerContext = {
  barId: string;
  ownerUserId: string;
  stripeCustomerId: string | null;
};

/**
 * Valida que una Checkout Session aportada por el cliente pertenezca al bar autenticado.
 * No acepta referencias contradictorias; sin referencias de bar exige el customer local.
 */
export function assertCheckoutSessionOwnership(
  session: Stripe.Checkout.Session,
  expected: CheckoutSessionOwnerContext,
): void {
  if (session.mode !== 'subscription') {
    throw new StripeOwnershipError('checkout_session_mode');
  }

  const claimedBarId = claimedBarIdFromCheckoutSession(session);
  if (claimedBarId && claimedBarId !== expected.barId) {
    throw new StripeOwnershipError('checkout_session_bar_mismatch');
  }

  const claimedOwner = stripeMetadataValue(session.metadata, 'ownerUserId');
  if (claimedOwner && claimedOwner !== expected.ownerUserId) {
    throw new StripeOwnershipError('checkout_session_owner_mismatch');
  }

  const sessionCustomer = stripeRefId(session.customer);
  if (expected.stripeCustomerId && sessionCustomer && sessionCustomer !== expected.stripeCustomerId) {
    throw new StripeOwnershipError('checkout_session_customer_mismatch');
  }

  const customerBound = !!expected.stripeCustomerId && sessionCustomer === expected.stripeCustomerId;
  if (!claimedBarId && !customerBound) {
    throw new StripeOwnershipError('checkout_session_unverifiable');
  }
}

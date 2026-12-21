import type Stripe from 'stripe';

export const BAR_A = '11111111-1111-4111-8111-111111111111';
export const BAR_B = '22222222-2222-4222-8222-222222222222';
export const OWNER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const OWNER_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

export type LocalRow = {
  id: string;
  barId: string;
  status: 'TRIAL' | 'ACTIVE' | 'PAST_DUE' | 'CANCELED' | 'SUSPENDED';
  plan: 'EXPLORER' | 'INTERMEDIATE' | 'LEGEND';
  trialEndsAt: Date | null;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
};

export function localRow(overrides: Partial<LocalRow> & { barId: string }): LocalRow {
  return {
    id: `sub-row-${overrides.barId}`,
    status: 'TRIAL',
    plan: 'EXPLORER',
    trialEndsAt: null,
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    ...overrides,
  };
}

export type MockBarRow = {
  id: string;
  ownerUserId: string | null;
  businessName?: string;
  deletedAt?: Date | null;
  isActive?: boolean;
};

/** Prisma en memoria: solo lecturas reales; toda escritura es un spy que no debe invocarse tras rechazo. */
export function makePrismaMock(rows: LocalRow[], bars: MockBarRow[] = []) {
  const resolveBarById = (id: string) => {
    const bar = bars.find((b) => b.id === id);
    if (!bar) {
      // BAR implícito abierto para tests B.1/D.8 que no pasan bars.
      return {
        id,
        ownerUserId: 'implicit-owner',
        deletedAt: null,
        isActive: true,
        businessName: 'Bar',
      };
    }
    return {
      businessName: 'Bar',
      deletedAt: null,
      isActive: true,
      ...bar,
    };
  };

  const barApi = {
    findFirst: jest.fn(async ({ where }: any) => {
      if (where?.id) {
        const bar = resolveBarById(where.id);
        if (where.deletedAt === null && bar.deletedAt) return null;
        if (where.ownerUserId && bar.ownerUserId !== where.ownerUserId) return null;
        return bar;
      }
      const bar = bars.find((b) => b.ownerUserId === where.ownerUserId);
      return bar ? resolveBarById(bar.id) : null;
    }),
    findUnique: jest.fn(async ({ where }: any) => resolveBarById(where.id)),
    update: jest.fn(),
  };

  const barSubscription = {
    findUnique: jest.fn(async ({ where }: any) => {
      if (where.id) return rows.find((r) => r.id === where.id) ?? null;
      return rows.find((r) => r.barId === where.barId) ?? null;
    }),
    findFirst: jest.fn(async ({ where }: any) => {
      const row = rows.find(
        (r) =>
          (where.stripeCustomerId === undefined || r.stripeCustomerId === where.stripeCustomerId) &&
          (where.stripeSubscriptionId === undefined ||
            r.stripeSubscriptionId === where.stripeSubscriptionId),
      );
      return row ? { barId: row.barId } : null;
    }),
    update: jest.fn(),
    updateMany: jest.fn(),
    create: jest.fn(),
    upsert: jest.fn(),
    delete: jest.fn(),
  };

  const barSubscriptionEvent = { create: jest.fn(), findFirst: jest.fn(async (_args?: unknown) => null as { id: string } | null) };

  const asTx = () => ({
    bar: barApi,
    barSubscription,
    barSubscriptionEvent,
    $executeRaw: jest.fn(async () => [{ id: 'locked' }]),
  });

  return {
    bar: barApi,
    barSubscription,
    barSubscriptionEvent,
    $transaction: jest.fn(async (fn: (tx: ReturnType<typeof asTx>) => Promise<unknown>) =>
      fn(asTx()),
    ),
    $executeRaw: jest.fn(),
  };
}

export type PrismaMock = ReturnType<typeof makePrismaMock>;

export function expectNoDatabaseWrites(prisma: PrismaMock, mutate: jest.Mock) {
  expect(mutate).not.toHaveBeenCalled();
  expect(prisma.bar.update).not.toHaveBeenCalled();
  expect(prisma.barSubscription.update).not.toHaveBeenCalled();
  expect(prisma.barSubscription.updateMany).not.toHaveBeenCalled();
  expect(prisma.barSubscription.create).not.toHaveBeenCalled();
  expect(prisma.barSubscription.upsert).not.toHaveBeenCalled();
  expect(prisma.barSubscription.delete).not.toHaveBeenCalled();
  expect(prisma.barSubscriptionEvent.create).not.toHaveBeenCalled();
  expect(prisma.$transaction).not.toHaveBeenCalled();
  expect(prisma.$executeRaw).not.toHaveBeenCalled();
}

export const PRICE_CONFIG: Record<string, string> = {
  STRIPE_PRICE_EXPLORER: 'price_explorer',
  STRIPE_PRICE_INTERMEDIATE: 'price_mixologist',
  STRIPE_PRICE_LEGEND: 'price_legend',
};

export function makeConfigMock() {
  return { get: jest.fn((key: string) => PRICE_CONFIG[key]) };
}

export function stripeSubscription(
  overrides: Partial<{
    id: string;
    customer: string | { id: string } | null;
    status: Stripe.Subscription.Status;
    metadata: Record<string, string>;
    priceId: string;
  }> = {},
): Stripe.Subscription {
  return {
    id: overrides.id ?? 'sub_A',
    customer: overrides.customer === undefined ? 'cus_A' : overrides.customer,
    status: overrides.status ?? 'active',
    metadata: overrides.metadata ?? { barId: BAR_A, plan: 'LEGEND' },
    items: { data: [{ price: { id: overrides.priceId ?? 'price_legend' } }] },
    current_period_end: 1_900_000_000,
    canceled_at: null,
  } as unknown as Stripe.Subscription;
}

export function checkoutSession(
  overrides: Partial<{
    id: string;
    mode: Stripe.Checkout.Session.Mode;
    metadata: Record<string, string>;
    client_reference_id: string | null;
    customer: string | null;
    subscription: string | null;
  }> = {},
): Stripe.Checkout.Session {
  return {
    id: overrides.id ?? 'cs_test_ownedA',
    mode: overrides.mode ?? 'subscription',
    metadata: overrides.metadata ?? { barId: BAR_A, plan: 'LEGEND', ownerUserId: OWNER_A },
    client_reference_id:
      overrides.client_reference_id === undefined ? BAR_A : overrides.client_reference_id,
    customer: overrides.customer === undefined ? 'cus_A' : overrides.customer,
    subscription: overrides.subscription === undefined ? 'sub_A' : overrides.subscription,
  } as unknown as Stripe.Checkout.Session;
}

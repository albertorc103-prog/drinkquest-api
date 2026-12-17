import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { BarStripeCheckoutService } from './bar-stripe-checkout.service';
import { STRIPE_OWNERSHIP_DENIED_MESSAGE } from './stripe-ownership.util';
import { StripeSubscriptionSyncService } from './stripe-subscription-sync.service';
import {
  BAR_A,
  BAR_B,
  LocalRow,
  OWNER_A,
  OWNER_B,
  checkoutSession,
  expectNoDatabaseWrites,
  localRow,
  makeConfigMock,
  makePrismaMock,
  stripeSubscription,
} from './stripe-ownership.mock';

function setup(
  rows: LocalRow[],
  stripeData: {
    sessions?: Record<string, unknown>;
    subscriptions?: Record<string, unknown>;
    list?: unknown[];
  } = {},
) {
  const prisma = makePrismaMock(rows, [
    { id: BAR_A, ownerUserId: OWNER_A },
    { id: BAR_B, ownerUserId: OWNER_B },
  ]);
  const mutate = jest.fn().mockResolvedValue({});
  const config = makeConfigMock();
  const lockKv = new Map<string, string>();
  const redis = {
    client: {
      status: 'ready',
      get: jest.fn(async (k: string) => lockKv.get(k) ?? null),
      set: jest.fn(async (k: string, v: string, ...args: unknown[]) => {
        if (args.includes('NX') && lockKv.has(k)) return null;
        lockKv.set(k, v);
        return 'OK';
      }),
      eval: jest.fn(async (_script: string, _n: number, key: string, token: string) => {
        if (lockKv.get(key) === token) {
          lockKv.delete(key);
          return 1;
        }
        return 0;
      }),
      __kv: lockKv,
    },
  };
  const trialEligibility = {
    assertEligibleOrThrow: jest.fn().mockResolvedValue({
      eligible: true,
      eligibilityKey: 'dq_trial_v1:test',
    }),
    reserveForCheckout: jest.fn().mockResolvedValue({
      reservationToken: 'tok',
      eligibilityKey: 'dq_trial_v1:test',
    }),
    markConsumed: jest.fn().mockResolvedValue(undefined),
    grantAdminException: jest.fn(),
  };
  const sync = new StripeSubscriptionSyncService(
    prisma as any,
    { mutate, notifyAfterPersisted: jest.fn() } as any,
    config as any,
    redis as any,
    trialEligibility as any,
  );

  const stripeClient = {
    checkout: {
      sessions: {
        retrieve: jest.fn(async (id: string) => {
          const s = stripeData.sessions?.[id];
          if (!s) throw new Error(`No such checkout.session: ${id}`);
          return s;
        }),
        create: jest.fn(async () => ({
          id: 'cs_new',
          url: 'https://checkout.stripe.test/session/cs_new',
        })),
      },
    },
    subscriptions: {
      retrieve: jest.fn(async (id: string) => {
        const s = stripeData.subscriptions?.[id];
        if (!s) throw new Error(`No such subscription: ${id}`);
        return s;
      }),
      update: jest.fn(async (id: string, params: any) => {
        const base = stripeData.subscriptions?.[id] ?? stripeSubscription({ id });
        const priceId = params?.items?.[0]?.price ?? (base as any).items.data[0].price.id;
        return stripeSubscription({
          id,
          customer: (base as any).customer,
          metadata: { ...(base as any).metadata, ...(params?.metadata ?? {}) },
          priceId,
          status: (base as any).status,
        });
      }),
      list: jest.fn(async () => ({ data: stripeData.list ?? [] })),
    },
    subscriptionSchedules: {
      create: jest.fn(async ({ from_subscription }: { from_subscription: string }) => ({
        id: `sub_sched_${from_subscription}`,
        phases: [{ start_date: Math.floor(Date.now() / 1000) - 3600 }],
      })),
      update: jest.fn(async (id: string, params: any) => ({
        id,
        status: 'active',
        ...params,
      })),
      release: jest.fn(async (id: string) => ({ id, status: 'released' })),
    },
    customers: { create: jest.fn(async () => ({ id: 'cus_created' })) },
  };
  const stripeService = {
    requireClient: jest.fn(() => stripeClient),
    checkoutSuccessUrl: jest.fn(
      () => 'drinkquest://business/subscription?status=success&session_id={CHECKOUT_SESSION_ID}',
    ),
    checkoutCancelUrl: jest.fn(() => 'drinkquest://business/subscription?status=cancel'),
  };
  const accessState = {
    getStateForOwner: jest.fn(async (ownerUserId: string) => ({ ownerUserId, synced: true })),
  };
  const service = new BarStripeCheckoutService(
    prisma as any,
    stripeService as any,
    config as any,
    sync,
    accessState as any,
    redis as any,
    trialEligibility as any,
  );
  return { service, prisma, mutate, stripeClient, accessState, redis, trialEligibility };
}

const rowA = () => localRow({ barId: BAR_A, stripeCustomerId: 'cus_A', stripeSubscriptionId: 'sub_A_old' });
const rowB = () => localRow({ barId: BAR_B, stripeCustomerId: 'cus_B', stripeSubscriptionId: 'sub_B' });

describe('BarStripeCheckoutService.syncSubscriptionFromStripe — titularidad (SEC-7A-01)', () => {
  it('sincronización legítima tras checkout del propio bar', async () => {
    const t = setup([rowA(), rowB()], {
      sessions: { cs_test_ownedA: checkoutSession() },
      subscriptions: { sub_A: stripeSubscription() },
    });
    await expect(t.service.syncSubscriptionFromStripe(OWNER_A, 'cs_test_ownedA')).resolves.toEqual({
      ownerUserId: OWNER_A,
      synced: true,
    });
    expect(t.mutate).toHaveBeenCalledTimes(1);
    expect(t.mutate.mock.calls[0][0]).toBe(BAR_A);
    expect(t.mutate.mock.calls[0][1]).toMatchObject({ stripeSubscriptionId: 'sub_A' });
  });

  it('Checkout Session ajena → 403, sin leer la subscription ni escribir', async () => {
    const t = setup([rowA(), rowB()], {
      sessions: {
        cs_test_victimB: checkoutSession({
          id: 'cs_test_victimB',
          metadata: { barId: BAR_B, ownerUserId: OWNER_B, plan: 'LEGEND' },
          client_reference_id: BAR_B,
          customer: 'cus_B',
          subscription: 'sub_B',
        }),
      },
      subscriptions: {
        sub_B: stripeSubscription({ id: 'sub_B', customer: 'cus_B', metadata: { barId: BAR_B } }),
      },
    });
    await expect(t.service.syncSubscriptionFromStripe(OWNER_A, 'cs_test_victimB')).rejects.toThrow(
      new ForbiddenException(STRIPE_OWNERSHIP_DENIED_MESSAGE),
    );
    expect(t.stripeClient.subscriptions.retrieve).not.toHaveBeenCalled();
    expect(t.accessState.getStateForOwner).not.toHaveBeenCalled();
    expectNoDatabaseWrites(t.prisma, t.mutate);
  });

  it('Checkout Session con ownerUserId ajeno → 403', async () => {
    const t = setup([rowA()], {
      sessions: {
        cs_test_x: checkoutSession({ metadata: { barId: BAR_A, ownerUserId: OWNER_B } }),
      },
    });
    await expect(t.service.syncSubscriptionFromStripe(OWNER_A, 'cs_test_x')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expectNoDatabaseWrites(t.prisma, t.mutate);
  });

  it('Checkout Session con Customer ajeno → 403', async () => {
    const t = setup([rowA(), rowB()], {
      sessions: { cs_test_x: checkoutSession({ customer: 'cus_B', subscription: 'sub_B' }) },
      subscriptions: { sub_B: stripeSubscription({ id: 'sub_B', customer: 'cus_B' }) },
    });
    await expect(t.service.syncSubscriptionFromStripe(OWNER_A, 'cs_test_x')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(t.stripeClient.subscriptions.retrieve).not.toHaveBeenCalled();
    expectNoDatabaseWrites(t.prisma, t.mutate);
  });

  it('Checkout Session con metadata contradictoria (metadata.barId ≠ client_reference_id) → 403', async () => {
    const t = setup([rowA(), rowB()], {
      sessions: { cs_test_x: checkoutSession({ client_reference_id: BAR_B }) },
    });
    await expect(t.service.syncSubscriptionFromStripe(OWNER_A, 'cs_test_x')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expectNoDatabaseWrites(t.prisma, t.mutate);
  });

  it('Checkout Session en modo payment → 403', async () => {
    const t = setup([rowA()], { sessions: { cs_test_x: checkoutSession({ mode: 'payment' }) } });
    await expect(t.service.syncSubscriptionFromStripe(OWNER_A, 'cs_test_x')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expectNoDatabaseWrites(t.prisma, t.mutate);
  });

  it('Session propia que apunta a una Subscription ajena → 403 sin escrituras', async () => {
    const t = setup([rowA(), rowB()], {
      sessions: { cs_test_x: checkoutSession({ subscription: 'sub_B' }) },
      subscriptions: {
        sub_B: stripeSubscription({ id: 'sub_B', customer: 'cus_A', metadata: { barId: BAR_B } }),
      },
    });
    await expect(t.service.syncSubscriptionFromStripe(OWNER_A, 'cs_test_x')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expectNoDatabaseWrites(t.prisma, t.mutate);
  });

  it('Customer de la Session distinto al de la Subscription → 403', async () => {
    const t = setup([localRow({ barId: BAR_A })], {
      sessions: { cs_test_x: checkoutSession({ customer: 'cus_A', subscription: 'sub_Z' }) },
      subscriptions: { sub_Z: stripeSubscription({ id: 'sub_Z', customer: 'cus_Z' }) },
    });
    await expect(t.service.syncSubscriptionFromStripe(OWNER_A, 'cs_test_x')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expectNoDatabaseWrites(t.prisma, t.mutate);
  });

  it('Session legacy sin metadata pero con customer local → válida', async () => {
    const t = setup([rowA()], {
      sessions: {
        cs_test_legacy: checkoutSession({ metadata: {}, client_reference_id: null }),
      },
      subscriptions: { sub_A: stripeSubscription({ metadata: {} }) },
    });
    await t.service.syncSubscriptionFromStripe(OWNER_A, 'cs_test_legacy');
    expect(t.mutate).toHaveBeenCalledTimes(1);
    expect(t.mutate.mock.calls[0][0]).toBe(BAR_A);
  });

  it('Session legacy sin metadata ni customer local → 403', async () => {
    const t = setup([localRow({ barId: BAR_A })], {
      sessions: {
        cs_test_legacy: checkoutSession({
          metadata: {},
          client_reference_id: null,
          customer: 'cus_X',
          subscription: 'sub_X',
        }),
      },
      subscriptions: { sub_X: stripeSubscription({ id: 'sub_X', customer: 'cus_X', metadata: {} }) },
    });
    await expect(
      t.service.syncSubscriptionFromStripe(OWNER_A, 'cs_test_legacy'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expectNoDatabaseWrites(t.prisma, t.mutate);
  });

  it('sessionId con forma inválida se ignora y usa la vinculación local', async () => {
    const t = setup([rowA()], {
      subscriptions: { sub_A_old: stripeSubscription({ id: 'sub_A_old' }) },
    });
    await t.service.syncSubscriptionFromStripe(OWNER_A, '{CHECKOUT_SESSION_ID}');
    expect(t.stripeClient.checkout.sessions.retrieve).not.toHaveBeenCalled();
    expect(t.stripeClient.subscriptions.retrieve).toHaveBeenCalledWith('sub_A_old');
    expect(t.mutate).toHaveBeenCalledTimes(1);
  });

  it('sin sessionId usa la subscription vinculada localmente', async () => {
    const t = setup([rowA()], {
      subscriptions: { sub_A_old: stripeSubscription({ id: 'sub_A_old' }) },
    });
    await t.service.syncSubscriptionFromStripe(OWNER_A);
    expect(t.stripeClient.checkout.sessions.retrieve).not.toHaveBeenCalled();
    expect(t.mutate.mock.calls[0][0]).toBe(BAR_A);
  });

  it('sin subscription local lista por customer local y sincroniza', async () => {
    const t = setup([localRow({ barId: BAR_A, stripeCustomerId: 'cus_A' })], {
      list: [stripeSubscription({ id: 'sub_A' })],
      subscriptions: { sub_A: stripeSubscription({ id: 'sub_A' }) },
    });
    await t.service.syncSubscriptionFromStripe(OWNER_A, null);
    expect(t.stripeClient.subscriptions.list).toHaveBeenCalledWith(
      expect.objectContaining({ customer: 'cus_A' }),
    );
    expect(t.mutate).toHaveBeenCalledTimes(1);
  });

  it('Session ilegible en Stripe → no confía en el cliente y cae a la vinculación local', async () => {
    const t = setup([rowA()], {
      subscriptions: { sub_A_old: stripeSubscription({ id: 'sub_A_old' }) },
    });
    await t.service.syncSubscriptionFromStripe(OWNER_A, 'cs_test_missing');
    expect(t.stripeClient.subscriptions.retrieve).toHaveBeenCalledWith('sub_A_old');
    expect(t.mutate).toHaveBeenCalledTimes(1);
  });

  it('sin ninguna referencia Stripe → no escribe y devuelve el estado local', async () => {
    const t = setup([localRow({ barId: BAR_A })]);
    await expect(t.service.syncSubscriptionFromStripe(OWNER_A)).resolves.toEqual({
      ownerUserId: OWNER_A,
      synced: true,
    });
    expectNoDatabaseWrites(t.prisma, t.mutate);
  });

  it('usuario sin bar → NotFound sin llamadas a Stripe', async () => {
    const t = setup([rowA()]);
    await expect(
      t.service.syncSubscriptionFromStripe('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'cs_test_ownedA'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(t.stripeClient.checkout.sessions.retrieve).not.toHaveBeenCalled();
    expectNoDatabaseWrites(t.prisma, t.mutate);
  });

  it('SEC-7A-21: con stripeSubscriptionId local no lista “cualquier active”', async () => {
    const t = setup([rowA()], {
      subscriptions: { sub_A_old: stripeSubscription({ id: 'sub_A_old' }) },
      list: [
        stripeSubscription({ id: 'sub_other', status: 'active' }),
        stripeSubscription({ id: 'sub_A_old' }),
      ],
    });
    await t.service.syncSubscriptionFromStripe(OWNER_A);
    expect(t.stripeClient.subscriptions.list).not.toHaveBeenCalled();
    expect(t.stripeClient.subscriptions.retrieve).toHaveBeenCalledWith('sub_A_old');
  });
});

describe('BarStripeCheckoutService.createCheckoutSession — lifecycle (SEC-7A-21)', () => {
  it('primera contratación (sin stripeSubscriptionId) → Checkout Session nueva', async () => {
    const t = setup([localRow({ barId: BAR_A, stripeCustomerId: 'cus_A' })]);
    const res = await t.service.createCheckoutSession(OWNER_A, 'LEGEND');
    expect(t.stripeClient.checkout.sessions.create).toHaveBeenCalledTimes(1);
    expect(t.stripeClient.subscriptions.update).not.toHaveBeenCalled();
    expect(res.checkoutUrl).toContain('checkout.stripe.test');
    expect(res.sessionId).toBe('cs_new');
    expect(res.plan).toBe('LEGEND');
  });

  it('upgrade con sub activa → subscriptions.update in-place (sin nuevo Checkout)', async () => {
    const t = setup([rowA()], {
      subscriptions: {
        sub_A_old: {
          ...stripeSubscription({
            id: 'sub_A_old',
            status: 'active',
            priceId: 'price_explorer',
            metadata: { barId: BAR_A, plan: 'EXPLORER' },
          }),
          items: { data: [{ id: 'si_1', price: { id: 'price_explorer' } }] },
        },
      },
    });
    const res = await t.service.createCheckoutSession(OWNER_A, 'INTERMEDIATE');
    expect(t.stripeClient.subscriptions.update).toHaveBeenCalledWith(
      'sub_A_old',
      expect.objectContaining({
        items: [{ id: 'si_1', price: 'price_mixologist' }],
        proration_behavior: 'always_invoice',
        payment_behavior: 'pending_if_incomplete',
      }),
      expect.objectContaining({
        idempotencyKey: expect.stringContaining('dq-upgrade:'),
      }),
    );
    expect(t.stripeClient.checkout.sessions.create).not.toHaveBeenCalled();
    expect(t.mutate).toHaveBeenCalled();
    expect(res.checkoutUrl).toContain('drinkquest://business/subscription');
    expect(res.checkoutUrl).not.toContain('CHECKOUT_SESSION_ID');
    // Android 2.0.6 BarCheckoutSessionDto.sessionId es String no-null.
    expect(res.sessionId).toBe('');
  });

  it('titularidad incorrecta al actualizar → 403 y no update', async () => {
    const t = setup([rowA()], {
      subscriptions: {
        sub_A_old: {
          ...stripeSubscription({
            id: 'sub_A_old',
            customer: 'cus_B',
            metadata: { barId: BAR_A },
          }),
          items: { data: [{ id: 'si_1', price: { id: 'price_explorer' } }] },
        },
      },
    });
    await expect(t.service.createCheckoutSession(OWNER_A, 'LEGEND')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(t.stripeClient.subscriptions.update).not.toHaveBeenCalled();
    expect(t.stripeClient.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it('sub canceled → fallback a Checkout nuevo', async () => {
    const t = setup([rowA()], {
      subscriptions: {
        sub_A_old: {
          ...stripeSubscription({ id: 'sub_A_old', status: 'canceled' }),
          items: { data: [{ id: 'si_1', price: { id: 'price_explorer' } }] },
        },
      },
    });
    const res = await t.service.createCheckoutSession(OWNER_A, 'LEGEND');
    expect(t.stripeClient.subscriptions.update).not.toHaveBeenCalled();
    expect(t.stripeClient.checkout.sessions.create).toHaveBeenCalled();
    expect(res.sessionId).toBe('cs_new');
  });

  it('intentos concurrentes de cambio se serializan (updates secuenciales)', async () => {
    let releaseRetrieve: (() => void) | undefined;
    const retrieveGate = new Promise<void>((r) => {
      releaseRetrieve = r;
    });
    const t = setup([rowA()], {
      subscriptions: {
        sub_A_old: {
          ...stripeSubscription({ id: 'sub_A_old', status: 'active' }),
          items: { data: [{ id: 'si_1', price: { id: 'price_explorer' } }] },
        },
      },
    });
    const originalRetrieve = t.stripeClient.subscriptions.retrieve;
    t.stripeClient.subscriptions.retrieve = jest.fn(async (id: string) => {
      await retrieveGate;
      return originalRetrieve(id);
    });

    const p1 = t.service.createCheckoutSession(OWNER_A, 'INTERMEDIATE');
    const p2 = t.service.createCheckoutSession(OWNER_A, 'LEGEND');
    releaseRetrieve?.();
    await Promise.all([p1, p2]);
    expect(t.stripeClient.subscriptions.update).toHaveBeenCalledTimes(2);
    expect(t.stripeClient.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it('update sustituye ítem existente (id+price) sin agregar línea', async () => {
    const t = setup([rowA()], {
      subscriptions: {
        sub_A_old: {
          ...stripeSubscription({ id: 'sub_A_old', status: 'active', priceId: 'price_explorer' }),
          items: { data: [{ id: 'si_keep', price: { id: 'price_explorer' } }] },
        },
      },
    });
    await t.service.createCheckoutSession(OWNER_A, 'LEGEND');
    const params = t.stripeClient.subscriptions.update.mock.calls[0][1];
    expect(params.items).toEqual([{ id: 'si_keep', price: 'price_legend' }]);
    expect(params.items).toHaveLength(1);
    // DEC-02: upgrade con prorrateo inmediato y pago pendiente si incompleto.
    expect(params.proration_behavior).toBe('always_invoice');
    expect(params.payment_behavior).toBe('pending_if_incomplete');
    expect(params.billing_cycle_anchor).toBeUndefined();
  });

  it('checkout incompleto / sub pending adoptable evita nuevo Checkout', async () => {
    const incomplete = {
      ...stripeSubscription({
        id: 'sub_pending',
        status: 'incomplete',
        metadata: { barId: BAR_A, plan: 'EXPLORER' },
      }),
      items: { data: [{ id: 'si_p', price: { id: 'price_explorer' } }] },
    };
    const t = setup([localRow({ barId: BAR_A, stripeCustomerId: 'cus_A' })], {
      list: [incomplete],
      subscriptions: { sub_pending: incomplete },
    });
    const res = await t.service.createCheckoutSession(OWNER_A, 'LEGEND');
    expect(t.stripeClient.subscriptions.list).toHaveBeenCalled();
    expect(t.stripeClient.subscriptions.update).toHaveBeenCalledWith(
      'sub_pending',
      expect.objectContaining({ items: [{ id: 'si_p', price: 'price_legend' }] }),
      expect.any(Object),
    );
    expect(t.stripeClient.checkout.sessions.create).not.toHaveBeenCalled();
    expect(res.sessionId).toBe('');
  });

  it('duplicados preexistentes active → log + adopta una (no cancela)', async () => {
    const a1 = {
      ...stripeSubscription({ id: 'sub_dup1', status: 'active' }),
      items: { data: [{ id: 'si_1', price: { id: 'price_explorer' } }] },
    };
    const a2 = {
      ...stripeSubscription({ id: 'sub_dup2', status: 'active' }),
      items: { data: [{ id: 'si_2', price: { id: 'price_mixologist' } }] },
    };
    const t = setup([localRow({ barId: BAR_A, stripeCustomerId: 'cus_A' })], {
      list: [a1, a2],
      subscriptions: { sub_dup1: a1, sub_dup2: a2 },
    });
    await t.service.createCheckoutSession(OWNER_A, 'LEGEND');
    expect(t.stripeClient.checkout.sessions.create).not.toHaveBeenCalled();
    expect(t.stripeClient.subscriptions.update).toHaveBeenCalled();
    // No cancel API
    expect((t.stripeClient.subscriptions as any).cancel).toBeUndefined();
  });

  it('lock Redis ocupado → Conflict (multi-instancia)', async () => {
    const t = setup([rowA()], {
      subscriptions: {
        sub_A_old: {
          ...stripeSubscription({ id: 'sub_A_old', status: 'active' }),
          items: { data: [{ id: 'si_1', price: { id: 'price_explorer' } }] },
        },
      },
    });
    t.redis.client.set.mockResolvedValueOnce(null);
    await expect(t.service.createCheckoutSession(OWNER_A, 'LEGEND')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(t.stripeClient.subscriptions.update).not.toHaveBeenCalled();
  });

  it('fallo PG tras update Stripe → Conflict recuperable (sin Checkout nuevo)', async () => {
    const t = setup([rowA()], {
      subscriptions: {
        sub_A_old: {
          ...stripeSubscription({ id: 'sub_A_old', status: 'active' }),
          items: { data: [{ id: 'si_1', price: { id: 'price_explorer' } }] },
        },
      },
    });
    t.mutate.mockRejectedValueOnce(new Error('deadlock'));
    await expect(t.service.createCheckoutSession(OWNER_A, 'INTERMEDIATE')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(t.stripeClient.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it('regresión E.9.9: downgrade LEGEND→EXPLORER programa Subscription Schedule sin crédito inmediato', async () => {
    const periodEndUnix = Math.floor(Date.now() / 1000) + 15 * 86400;
    const t = setup(
      [
        localRow({
          barId: BAR_A,
          plan: 'LEGEND',
          status: 'ACTIVE',
          stripeCustomerId: 'cus_A',
          stripeSubscriptionId: 'sub_A_legend',
        }),
      ],
      {
        subscriptions: {
          sub_A_legend: {
            ...stripeSubscription({
              id: 'sub_A_legend',
              status: 'active',
              priceId: 'price_legend',
            }),
            current_period_end: periodEndUnix,
            items: {
              data: [
                {
                  id: 'si_leg',
                  price: { id: 'price_legend' },
                  current_period_end: periodEndUnix,
                },
              ],
            },
          },
        },
      },
    );

    const res = await t.service.createCheckoutSession(OWNER_A, 'EXPLORER');
    expect(res.sessionId).toBe('');
    expect(t.stripeClient.subscriptionSchedules.create).toHaveBeenCalledWith(
      { from_subscription: 'sub_A_legend' },
      expect.objectContaining({ idempotencyKey: expect.stringContaining('dq-sched-from:') }),
    );
    expect(t.stripeClient.subscriptionSchedules.update).toHaveBeenCalledWith(
      'sub_sched_sub_A_legend',
      expect.objectContaining({
        end_behavior: 'release',
        phases: expect.arrayContaining([
          expect.objectContaining({ end_date: periodEndUnix, items: [{ price: 'price_legend', quantity: 1 }] }),
          expect.objectContaining({ start_date: periodEndUnix, items: [{ price: 'price_explorer', quantity: 1 }] }),
        ]),
      }),
      expect.objectContaining({ idempotencyKey: expect.stringContaining('dq-sched-upd:') }),
    );
    expect(t.stripeClient.subscriptions.update).not.toHaveBeenCalled();
    expect(t.prisma.barSubscription.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { barId: BAR_A },
        data: expect.objectContaining({
          plan: 'LEGEND',
          pendingPlan: 'EXPLORER',
          pendingPlanKind: 'DOWNGRADE',
          stripeScheduleId: 'sub_sched_sub_A_legend',
        }),
      }),
    );
  });

  it('regresión E.9.9: cancelación voluntaria con downgrade programado libera schedule antes de cancel_at_period_end', async () => {
    const callOrder: string[] = [];
    const subWithSched = {
      ...stripeSubscription({ id: 'sub_A_dg', status: 'active', priceId: 'price_legend' }),
      schedule: 'sub_sched_active_1',
    };
    const t = setup(
      [
        localRow({
          barId: BAR_A,
          plan: 'LEGEND',
          status: 'ACTIVE',
          stripeCustomerId: 'cus_A',
          stripeSubscriptionId: 'sub_A_dg',
        }),
      ],
      { subscriptions: { sub_A_dg: subWithSched } },
    );
    t.stripeClient.subscriptionSchedules.release.mockImplementationOnce(async (id: string) => {
      callOrder.push(`release:${id}`);
      return { id, status: 'released' };
    });
    t.stripeClient.subscriptions.update.mockImplementationOnce(async (id: string, params: any) => {
      callOrder.push(`update:${id}:${Boolean(params?.cancel_at_period_end)}`);
      return { ...subWithSched, schedule: null, cancel_at_period_end: true };
    });

    await t.service.cancelAtPeriodEnd(OWNER_A);

    expect(callOrder).toEqual(['release:sub_sched_active_1', 'update:sub_A_dg:true']);
    expect(t.stripeClient.subscriptionSchedules.release).toHaveBeenCalledWith(
      'sub_sched_active_1',
      undefined,
      { idempotencyKey: `dq-cancel-release-sched:${BAR_A}:sub_sched_active_1` },
    );
    expect(t.stripeClient.subscriptions.update).toHaveBeenCalledWith(
      'sub_A_dg',
      { cancel_at_period_end: true },
      { idempotencyKey: `dq-cancel-period-end:${BAR_A}:sub_A_dg` },
    );
    expect((t.stripeClient.subscriptions as any).cancel).toBeUndefined();
  });

  it('regresión E.9.9: si release falla en cancelAtPeriodEnd lanza Conflict sin cancelar ni mutar BD', async () => {
    const subWithSched = {
      ...stripeSubscription({ id: 'sub_A_failrel', status: 'active', priceId: 'price_legend' }),
      schedule: 'sub_sched_stuck',
    };
    const t = setup(
      [
        localRow({
          barId: BAR_A,
          plan: 'LEGEND',
          status: 'ACTIVE',
          stripeCustomerId: 'cus_A',
          stripeSubscriptionId: 'sub_A_failrel',
        }),
      ],
      { subscriptions: { sub_A_failrel: subWithSched } },
    );
    t.stripeClient.subscriptionSchedules.release.mockRejectedValueOnce(new Error('stripe_500'));

    await expect(t.service.cancelAtPeriodEnd(OWNER_A)).rejects.toBeInstanceOf(ConflictException);
    expect(t.stripeClient.subscriptions.update).not.toHaveBeenCalled();
    expect(t.prisma.barSubscription.update).not.toHaveBeenCalled();
  });

  it('regresión E.9.9: fallo parcial entre release y cancel_at_period_end permite reintento idempotente sin cancel inmediata', async () => {
    const subWithSched = {
      ...stripeSubscription({ id: 'sub_A_partial', status: 'active', priceId: 'price_legend' }),
      schedule: 'sub_sched_partial',
    };
    const t = setup(
      [
        localRow({
          barId: BAR_A,
          plan: 'LEGEND',
          status: 'ACTIVE',
          stripeCustomerId: 'cus_A',
          stripeSubscriptionId: 'sub_A_partial',
        }),
      ],
      { subscriptions: { sub_A_partial: subWithSched } },
    );
    t.stripeClient.subscriptions.update.mockRejectedValueOnce(new Error('stripe_timeout'));

    await expect(t.service.cancelAtPeriodEnd(OWNER_A)).rejects.toThrow('stripe_timeout');
    expect(t.stripeClient.subscriptionSchedules.release).toHaveBeenCalledTimes(1);

    // En el reintento Stripe ya reporta schedule: null y update completa cancel_at_period_end=true.
    t.stripeClient.subscriptions.retrieve.mockResolvedValueOnce({
      ...subWithSched,
      schedule: null,
    });
    t.stripeClient.subscriptions.update.mockResolvedValueOnce({
      ...subWithSched,
      schedule: null,
      cancel_at_period_end: true,
    });

    await t.service.cancelAtPeriodEnd(OWNER_A);
    expect(t.stripeClient.subscriptionSchedules.release).toHaveBeenCalledTimes(1);
    expect(t.stripeClient.subscriptions.update).toHaveBeenLastCalledWith(
      'sub_A_partial',
      { cancel_at_period_end: true },
      { idempotencyKey: `dq-cancel-period-end:${BAR_A}:sub_A_partial` },
    );
  });
});

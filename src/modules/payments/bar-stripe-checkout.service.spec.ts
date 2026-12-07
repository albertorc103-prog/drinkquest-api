import { ForbiddenException, NotFoundException } from '@nestjs/common';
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
  const sync = new StripeSubscriptionSyncService(prisma as any, { mutate } as any, config as any);

  const stripeClient = {
    checkout: {
      sessions: {
        retrieve: jest.fn(async (id: string) => {
          const s = stripeData.sessions?.[id];
          if (!s) throw new Error(`No such checkout.session: ${id}`);
          return s;
        }),
      },
    },
    subscriptions: {
      retrieve: jest.fn(async (id: string) => {
        const s = stripeData.subscriptions?.[id];
        if (!s) throw new Error(`No such subscription: ${id}`);
        return s;
      }),
      list: jest.fn(async () => ({ data: stripeData.list ?? [] })),
    },
    customers: { create: jest.fn() },
  };
  const stripeService = { requireClient: jest.fn(() => stripeClient) };
  const accessState = {
    getStateForOwner: jest.fn(async (ownerUserId: string) => ({ ownerUserId, synced: true })),
  };
  const service = new BarStripeCheckoutService(
    prisma as any,
    stripeService as any,
    config as any,
    sync,
    accessState as any,
  );
  return { service, prisma, mutate, stripeClient, accessState };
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
});

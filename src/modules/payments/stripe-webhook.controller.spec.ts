import { StripeSubscriptionSyncService } from './stripe-subscription-sync.service';
import { StripeWebhookController } from './stripe-webhook.controller';
import {
  BAR_A,
  BAR_B,
  checkoutSession,
  expectNoDatabaseWrites,
  localRow,
  makeConfigMock,
  makePrismaMock,
  stripeSubscription,
} from './stripe-ownership.mock';

function setup(event: unknown, subscriptions: Record<string, unknown> = {}) {
  const client = {
    webhooks: { constructEvent: jest.fn(() => event) },
    subscriptions: {
      retrieve: jest.fn(async (id: string) => {
        const s = subscriptions[id];
        if (!s) throw new Error(`No such subscription: ${id}`);
        return s;
      }),
    },
  };
  const stripe = {
    requireClient: jest.fn(() => client),
    webhookSecret: jest.fn(() => 'whsec_test'),
  };
  const sync = {
    applyStripeSubscription: jest.fn().mockResolvedValue(undefined),
    markPastDue: jest.fn().mockResolvedValue(undefined),
  };
  const controller = new StripeWebhookController(stripe as any, sync as any);
  const req = { rawBody: Buffer.from('{}') } as any;
  return { controller, client, sync, req };
}

describe('StripeWebhookController — regresión SEC-7A-01', () => {
  it('checkout.session.completed propaga el barId declarado como contexto webhook', async () => {
    const sub = stripeSubscription();
    const t = setup(
      { type: 'checkout.session.completed', data: { object: checkoutSession() } },
      { sub_A: sub },
    );
    await expect(t.controller.handle(t.req, 'sig')).resolves.toEqual({ received: true });
    expect(t.sync.applyStripeSubscription).toHaveBeenCalledWith(sub, {
      source: 'webhook',
      claimedBarId: BAR_A,
      allowSubscriptionReplace: true,
      eventCreatedAt: undefined,
    });
  });

  it('checkout.session.completed con metadata contradictoria → no consulta ni sincroniza', async () => {
    const t = setup({
      type: 'checkout.session.completed',
      data: { object: checkoutSession({ client_reference_id: BAR_B }) },
    });
    await expect(t.controller.handle(t.req, 'sig')).resolves.toEqual({ received: true });
    expect(t.client.subscriptions.retrieve).not.toHaveBeenCalled();
    expect(t.sync.applyStripeSubscription).not.toHaveBeenCalled();
  });

  it('checkout.session.completed en modo payment → ignorado', async () => {
    const t = setup({
      type: 'checkout.session.completed',
      data: { object: checkoutSession({ mode: 'payment' }) },
    });
    await t.controller.handle(t.req, 'sig');
    expect(t.sync.applyStripeSubscription).not.toHaveBeenCalled();
  });

  it.each(['customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted'])(
    '%s → applyStripeSubscription con watermark de evento',
    async (type) => {
      const sub = stripeSubscription();
      const t = setup({ type, created: 1_700_000_000, data: { object: sub } });
      await t.controller.handle(t.req, 'sig');
      expect(t.sync.applyStripeSubscription).toHaveBeenCalledWith(sub, {
        source: 'webhook',
        eventCreatedAt: 1_700_000_000,
      });
    },
  );

  it('invoice.paid → applyStripeSubscription', async () => {
    const sub = stripeSubscription();
    const t = setup(
      { type: 'invoice.paid', created: 99, data: { object: { subscription: 'sub_A' } } },
      { sub_A: sub },
    );
    await t.controller.handle(t.req, 'sig');
    expect(t.sync.applyStripeSubscription).toHaveBeenCalledWith(sub, {
      source: 'webhook',
      eventCreatedAt: 99,
    });
  });

  it('invoice.payment_failed → markPastDue', async () => {
    const sub = stripeSubscription();
    const t = setup(
      { type: 'invoice.payment_failed', created: 42, data: { object: { subscription: 'sub_A' } } },
      { sub_A: sub },
    );
    await t.controller.handle(t.req, 'sig');
    expect(t.sync.markPastDue).toHaveBeenCalledWith(sub, 42);
  });

  it('fallo transitorio de la API Stripe al leer la subscription → se propaga (no 200)', async () => {
    const t = setup({ type: 'invoice.paid', data: { object: { subscription: 'sub_A' } } });
    t.client.subscriptions.retrieve.mockRejectedValueOnce(new Error('api_connection_error'));
    await expect(t.controller.handle(t.req, 'sig')).rejects.toThrow('api_connection_error');
    expect(t.sync.applyStripeSubscription).not.toHaveBeenCalled();
  });

  it('fallo transitorio en sincronización → se propaga (no 200)', async () => {
    const t = setup({ type: 'customer.subscription.updated', data: { object: stripeSubscription() } });
    t.sync.applyStripeSubscription.mockRejectedValueOnce(new Error('connection terminated'));
    await expect(t.controller.handle(t.req, 'sig')).rejects.toThrow('connection terminated');
  });

  it('firma inválida → received:false sin sincronizar', async () => {
    const t = setup(null);
    t.client.webhooks.constructEvent.mockImplementation(() => {
      throw new Error('bad signature');
    });
    await expect(t.controller.handle(t.req, 'sig')).resolves.toEqual({ received: false });
    expect(t.sync.applyStripeSubscription).not.toHaveBeenCalled();
    expect(t.sync.markPastDue).not.toHaveBeenCalled();
  });

  it('sin firma → received:false', async () => {
    const t = setup(null);
    await expect(t.controller.handle(t.req, undefined)).resolves.toEqual({ received: false });
    expect(t.client.webhooks.constructEvent).not.toHaveBeenCalled();
  });

  describe('integración con StripeSubscriptionSyncService real (Prisma mock)', () => {
    function integrated(event: unknown, subs: Record<string, unknown>, rows = [
      localRow({ barId: BAR_A, stripeCustomerId: 'cus_A', stripeSubscriptionId: 'sub_A' }),
      localRow({ barId: BAR_B, stripeCustomerId: 'cus_B', stripeSubscriptionId: 'sub_B' }),
    ]) {
      const prisma = makePrismaMock(rows);
      const mutate = jest.fn().mockResolvedValue({});
      const redis = {
        client: {
          status: 'ready',
          get: jest.fn(async () => null),
          set: jest.fn(async () => 'OK'),
        },
      };
      const sync = new StripeSubscriptionSyncService(
        prisma as any,
        { mutate, notifyAfterPersisted: jest.fn() } as any,
        makeConfigMock() as any,
        redis as any,
      );
      const client = {
        webhooks: { constructEvent: jest.fn(() => event) },
        subscriptions: { retrieve: jest.fn(async (id: string) => subs[id]) },
      };
      const controller = new StripeWebhookController(
        { requireClient: () => client, webhookSecret: () => 'whsec_test' } as any,
        sync,
      );
      return { controller, prisma, mutate };
    }

    it('checkout legítimo escribe en el bar correcto', async () => {
      const t = integrated(
        { type: 'checkout.session.completed', data: { object: checkoutSession() } },
        { sub_A: stripeSubscription() },
      );
      await t.controller.handle({ rawBody: Buffer.from('{}') } as any, 'sig');
      expect(t.mutate).toHaveBeenCalledTimes(1);
      expect(t.mutate.mock.calls[0][0]).toBe(BAR_A);
    });

    it('fallo transitorio de PostgreSQL → el webhook falla (no responde 200) para que Stripe reintente', async () => {
      const t = integrated(
        { type: 'customer.subscription.updated', data: { object: stripeSubscription() } },
        {},
      );
      t.prisma.barSubscription.findFirst.mockRejectedValueOnce(new Error('connection terminated'));
      await expect(
        t.controller.handle({ rawBody: Buffer.from('{}') } as any, 'sig'),
      ).rejects.toThrow('connection terminated');
      expectNoDatabaseWrites(t.prisma, t.mutate);
    });

    it('session de A con subscription vinculada a B → sin escrituras y 200', async () => {
      const t = integrated(
        { type: 'checkout.session.completed', data: { object: checkoutSession({ subscription: 'sub_B' }) } },
        { sub_B: stripeSubscription({ id: 'sub_B', customer: 'cus_B', metadata: {} }) },
      );
      await expect(
        t.controller.handle({ rawBody: Buffer.from('{}') } as any, 'sig'),
      ).resolves.toEqual({ received: true });
      expectNoDatabaseWrites(t.prisma, t.mutate);
    });
  });
});

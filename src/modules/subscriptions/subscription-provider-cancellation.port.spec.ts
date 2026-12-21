import { SubscriptionProviderCancellationPort } from './subscription-provider-cancellation.port';
import { SubscriptionCancellationService } from './subscription-cancellation.service';
import Stripe from 'stripe';

jest.mock('stripe', () => ({
  __esModule: true,
  default: jest.fn(),
}));

const StripeMock = Stripe as unknown as jest.Mock;

describe('SubscriptionProviderCancellationPort', () => {
  beforeEach(() => {
    StripeMock.mockReset();
  });

  it('sin stripe id → noop_local_only', async () => {
    const port = new SubscriptionProviderCancellationPort({ get: jest.fn() } as any);
    await expect(
      port.requestCancel({ barId: 'b1', stripeSubscriptionId: null, stripeCustomerId: null }),
    ).resolves.toBe('noop_local_only');
  });

  it('con stripe id y flag off → blocked_awaiting_policy (no cancela real)', async () => {
    const port = new SubscriptionProviderCancellationPort({
      get: jest.fn().mockReturnValue(undefined),
    } as any);
    await expect(
      port.requestCancel({
        barId: 'b1',
        stripeSubscriptionId: 'sub_x',
        stripeCustomerId: 'cus_x',
      }),
    ).resolves.toBe('blocked_awaiting_policy');
  });

  it('STRIPE_CANCEL_ENABLED=true sin secret → blocked_awaiting_policy', async () => {
    const port = new SubscriptionProviderCancellationPort({
      get: jest.fn((key: string) => (key === 'STRIPE_CANCEL_ENABLED' ? 'true' : undefined)),
    } as any);
    await expect(
      port.requestCancel({
        barId: 'b1',
        stripeSubscriptionId: 'sub_x',
        stripeCustomerId: 'cus_x',
      }),
    ).resolves.toBe('blocked_awaiting_policy');
  });

  it('regresión E.9.9: eliminación BAR con schedule activo libera schedule antes de cancelar sub', async () => {
    const callOrder: string[] = [];
    const client = {
      subscriptions: {
        retrieve: jest.fn(async () => {
          callOrder.push('sub.retrieve');
          return { id: 'sub_sched_1', schedule: 'sub_sched_abc' };
        }),
        cancel: jest.fn(async () => {
          callOrder.push('sub.cancel');
          return { id: 'sub_sched_1', status: 'canceled' };
        }),
      },
      subscriptionSchedules: {
        release: jest.fn(async () => {
          callOrder.push('sched.release');
          return { id: 'sub_sched_abc', status: 'released' };
        }),
        cancel: jest.fn(),
      },
    };
    StripeMock.mockImplementation(() => client);

    const port = new SubscriptionProviderCancellationPort({
      get: jest.fn((key: string) =>
        key === 'STRIPE_CANCEL_ENABLED'
          ? 'true'
          : key === 'STRIPE_SECRET_KEY'
            ? 'sk_test_dummy_for_unit_test'
            : undefined,
      ),
    } as any);

    await expect(
      port.requestCancel({
        barId: 'bar-1',
        stripeSubscriptionId: 'sub_sched_1',
        stripeCustomerId: 'cus_1',
      }),
    ).resolves.toBe('canceled');

    expect(callOrder).toEqual(['sub.retrieve', 'sched.release', 'sub.cancel']);
    expect(client.subscriptionSchedules.release).toHaveBeenCalledWith(
      'sub_sched_abc',
      undefined,
      { idempotencyKey: 'dq-bar-delete-release:bar-1:sub_sched_abc' },
    );
    expect(client.subscriptions.cancel).toHaveBeenCalledWith(
      'sub_sched_1',
      { invoice_now: false, prorate: false },
      { idempotencyKey: 'dq-bar-delete-cancel:bar-1:sub_sched_1' },
    );
    expect(client.subscriptionSchedules.cancel).not.toHaveBeenCalled();
  });

  it('regresión E.9.9: eliminación BAR si release falla usa fallback subscriptionSchedules.cancel', async () => {
    const client = {
      subscriptions: {
        retrieve: jest.fn(async () => ({ id: 'sub_sched_2', schedule: { id: 'sub_sched_xyz' } })),
        cancel: jest.fn(),
      },
      subscriptionSchedules: {
        release: jest.fn(async () => {
          throw new Error('schedule_release_400');
        }),
        cancel: jest.fn(async () => ({ id: 'sub_sched_xyz', status: 'canceled' })),
      },
    };
    StripeMock.mockImplementation(() => client);

    const port = new SubscriptionProviderCancellationPort({
      get: jest.fn((key: string) =>
        key === 'STRIPE_CANCEL_ENABLED'
          ? 'true'
          : key === 'STRIPE_SECRET_KEY'
            ? 'sk_test_dummy_for_unit_test'
            : undefined,
      ),
    } as any);

    await expect(
      port.requestCancel({
        barId: 'bar-2',
        stripeSubscriptionId: 'sub_sched_2',
        stripeCustomerId: 'cus_2',
      }),
    ).resolves.toBe('canceled');

    expect(client.subscriptionSchedules.cancel).toHaveBeenCalledWith(
      'sub_sched_xyz',
      undefined,
      { idempotencyKey: 'dq-bar-delete-sched-cancel:bar-2:sub_sched_xyz' },
    );
    expect(client.subscriptions.cancel).not.toHaveBeenCalled();
  });

  it('regresión E.9.9: eliminación BAR sin schedule cancela directo sin prorrateo ni factura', async () => {
    const client = {
      subscriptions: {
        retrieve: jest.fn(async () => ({ id: 'sub_plain', schedule: null })),
        cancel: jest.fn(async () => ({ id: 'sub_plain', status: 'canceled' })),
      },
      subscriptionSchedules: {
        release: jest.fn(),
        cancel: jest.fn(),
      },
    };
    StripeMock.mockImplementation(() => client);

    const port = new SubscriptionProviderCancellationPort({
      get: jest.fn((key: string) =>
        key === 'STRIPE_CANCEL_ENABLED'
          ? 'true'
          : key === 'STRIPE_SECRET_KEY'
            ? 'sk_test_dummy_for_unit_test'
            : undefined,
      ),
    } as any);

    await expect(
      port.requestCancel({
        barId: 'bar-3',
        stripeSubscriptionId: 'sub_plain',
        stripeCustomerId: 'cus_3',
      }),
    ).resolves.toBe('canceled');

    expect(client.subscriptionSchedules.release).not.toHaveBeenCalled();
    expect(client.subscriptions.cancel).toHaveBeenCalledWith(
      'sub_plain',
      { invoice_now: false, prorate: false },
      { idempotencyKey: 'dq-bar-delete-cancel:bar-3:sub_plain' },
    );
  });

  it('regresión E.9.16.1: si subscriptions.retrieve falla no intenta cancelar a ciegas ni devuelve canceled (impide hard-delete)', async () => {
    const client = {
      subscriptions: {
        retrieve: jest.fn(async () => {
          throw new Error('stripe_retrieve_500_schedule_unknown');
        }),
        cancel: jest.fn(async () => ({ id: 'sub_unknown_sched', status: 'canceled' })),
      },
      subscriptionSchedules: {
        release: jest.fn(),
        cancel: jest.fn(),
      },
    };
    StripeMock.mockImplementation(() => client);

    const port = new SubscriptionProviderCancellationPort({
      get: jest.fn((key: string) =>
        key === 'STRIPE_CANCEL_ENABLED'
          ? 'true'
          : key === 'STRIPE_SECRET_KEY'
            ? 'sk_test_dummy_for_unit_test'
            : undefined,
      ),
    } as any);

    await expect(
      port.requestCancel({
        barId: 'bar-4',
        stripeSubscriptionId: 'sub_unknown_sched',
        stripeCustomerId: 'cus_4',
      }),
    ).rejects.toThrow('stripe_retrieve_500_schedule_unknown');

    expect(client.subscriptions.cancel).not.toHaveBeenCalled();
    expect(client.subscriptionSchedules.release).not.toHaveBeenCalled();
    expect(client.subscriptionSchedules.cancel).not.toHaveBeenCalled();
  });

  it('regresión E.9.16.1: si subscriptions.cancel no confirma status=canceled o deja schedule activo, rechaza (fail-closed)', async () => {
    const client = {
      subscriptions: {
        retrieve: jest.fn(async () => ({ id: 'sub_unconfirmed', status: 'active', schedule: null })),
        cancel: jest.fn(async () => ({
          id: 'sub_unconfirmed',
          status: 'active',
          schedule: 'sub_sched_lingering',
        })),
      },
      subscriptionSchedules: {
        release: jest.fn(),
        cancel: jest.fn(),
      },
    };
    StripeMock.mockImplementation(() => client);

    const port = new SubscriptionProviderCancellationPort({
      get: jest.fn((key: string) =>
        key === 'STRIPE_CANCEL_ENABLED'
          ? 'true'
          : key === 'STRIPE_SECRET_KEY'
            ? 'sk_test_dummy_for_unit_test'
            : undefined,
      ),
    } as any);

    await expect(
      port.requestCancel({
        barId: 'bar-5',
        stripeSubscriptionId: 'sub_unconfirmed',
        stripeCustomerId: 'cus_5',
      }),
    ).rejects.toThrow('stripe_subscription_cancel_unconfirmed');
  });

  it('regresión E.9.16.1: si sub ya está canceled pero conserva schedule activo y no puede cerrarse, rechaza', async () => {
    const client = {
      subscriptions: {
        retrieve: jest.fn(async () => ({
          id: 'sub_canceled_with_sched',
          status: 'canceled',
          schedule: { id: 'sub_sched_still_active', status: 'active' },
        })),
        cancel: jest.fn(),
      },
      subscriptionSchedules: {
        release: jest.fn(async () => {
          throw new Error('release_failed');
        }),
        cancel: jest.fn(async () => {
          throw new Error('schedule_cancel_failed');
        }),
      },
    };
    StripeMock.mockImplementation(() => client);

    const port = new SubscriptionProviderCancellationPort({
      get: jest.fn((key: string) =>
        key === 'STRIPE_CANCEL_ENABLED'
          ? 'true'
          : key === 'STRIPE_SECRET_KEY'
            ? 'sk_test_dummy_for_unit_test'
            : undefined,
      ),
    } as any);

    await expect(
      port.requestCancel({
        barId: 'bar-6',
        stripeSubscriptionId: 'sub_canceled_with_sched',
        stripeCustomerId: 'cus_6',
      }),
    ).rejects.toThrow('schedule_cancel_failed');
  });

  it('regresión E.9.16.1: fallback subscriptionSchedules.cancel exige status=canceled confirmado', async () => {
    const client = {
      subscriptions: {
        retrieve: jest.fn(async () => ({
          id: 'sub_sched_unconfirmed',
          status: 'active',
          schedule: 'sub_sched_9',
        })),
        cancel: jest.fn(),
      },
      subscriptionSchedules: {
        release: jest.fn(async () => {
          throw new Error('release_denied');
        }),
        cancel: jest.fn(async () => ({
          id: 'sub_sched_9',
          status: 'active',
        })),
      },
    };
    StripeMock.mockImplementation(() => client);

    const port = new SubscriptionProviderCancellationPort({
      get: jest.fn((key: string) =>
        key === 'STRIPE_CANCEL_ENABLED'
          ? 'true'
          : key === 'STRIPE_SECRET_KEY'
            ? 'sk_test_dummy_for_unit_test'
            : undefined,
      ),
    } as any);

    await expect(
      port.requestCancel({
        barId: 'bar-7',
        stripeSubscriptionId: 'sub_sched_unconfirmed',
        stripeCustomerId: 'cus_7',
      }),
    ).rejects.toThrow('stripe_schedule_cancel_unconfirmed');
  });

  it('regresión E.9.16.1: sub ya canceled sin schedule activo es idempotente y devuelve canceled', async () => {
    const client = {
      subscriptions: {
        retrieve: jest.fn(async () => ({
          id: 'sub_already_canceled',
          status: 'canceled',
          schedule: null,
        })),
        cancel: jest.fn(),
      },
      subscriptionSchedules: {
        release: jest.fn(),
        cancel: jest.fn(),
      },
    };
    StripeMock.mockImplementation(() => client);

    const port = new SubscriptionProviderCancellationPort({
      get: jest.fn((key: string) =>
        key === 'STRIPE_CANCEL_ENABLED'
          ? 'true'
          : key === 'STRIPE_SECRET_KEY'
            ? 'sk_test_dummy_for_unit_test'
            : undefined,
      ),
    } as any);

    await expect(
      port.requestCancel({
        barId: 'bar-8',
        stripeSubscriptionId: 'sub_already_canceled',
        stripeCustomerId: 'cus_8',
      }),
    ).resolves.toBe('canceled');
    expect(client.subscriptions.cancel).not.toHaveBeenCalled();
  });

  it('regresión E.9.16.1: fallo de subscriptions.retrieve bloquea cancelStripeBeforeHardDelete (impide hard-delete)', async () => {
    const client = {
      subscriptions: {
        retrieve: jest.fn(async () => {
          throw new Error('stripe_retrieve_timeout');
        }),
        cancel: jest.fn(),
      },
      subscriptionSchedules: {
        release: jest.fn(),
        cancel: jest.fn(),
      },
    };
    StripeMock.mockImplementation(() => client);

    const port = new SubscriptionProviderCancellationPort({
      get: jest.fn((key: string) =>
        key === 'STRIPE_CANCEL_ENABLED'
          ? 'true'
          : key === 'STRIPE_SECRET_KEY'
            ? 'sk_test_dummy_for_unit_test'
            : undefined,
      ),
    } as any);
    const service = new SubscriptionCancellationService({} as any, port);
    service.onModuleInit();
    try {
      await expect(
        service.cancelStripeBeforeHardDelete({
          barId: 'bar-9',
          stripeSubscriptionId: 'sub_retrieve_fail',
          stripeCustomerId: 'cus_9',
        }),
      ).resolves.toBe('blocked');
      expect(client.subscriptions.cancel).not.toHaveBeenCalled();
    } finally {
      service.onModuleDestroy();
    }
  });
});

describe('E.9.18.7 verifySubscriptionAlreadyCanceled (solo lectura, independiente del worker)', () => {
  const SUB = 'sub_1Up8yq_verify';
  const CUS = 'cus_verify_1';
  const BAR = 'bar-verify-1';

  function makePort(opts: { secret?: string | undefined; cancelEnabled?: boolean } = {}) {
    const secret = 'secret' in opts ? opts.secret : 'sk_test_dummy_for_unit_test';
    return new SubscriptionProviderCancellationPort({
      get: jest.fn((key: string) => {
        if (key === 'STRIPE_SECRET_KEY') return secret;
        if (key === 'STRIPE_CANCEL_ENABLED') return opts.cancelEnabled ? 'true' : undefined;
        return undefined;
      }),
    } as any);
  }

  function mockClient(retrieve: jest.Mock) {
    const client = {
      subscriptions: { retrieve, cancel: jest.fn(), update: jest.fn() },
      subscriptionSchedules: { release: jest.fn(), cancel: jest.fn() },
    };
    StripeMock.mockImplementation(() => client);
    return client;
  }

  const canceledSub = (over: Record<string, unknown> = {}) => ({
    id: SUB,
    status: 'canceled',
    customer: CUS,
    schedule: null,
    metadata: { barId: BAR },
    ...over,
  });
  const input = { barId: BAR, stripeSubscriptionId: SUB, stripeCustomerId: CUS };

  beforeEach(() => StripeMock.mockReset());

  it('POSITIVO: canceled + mismo customer + sin schedule → confirmed_canceled aun con STRIPE_CANCEL_ENABLED off', async () => {
    const client = mockClient(jest.fn(async () => canceledSub()));
    const res = await makePort({ cancelEnabled: false }).verifySubscriptionAlreadyCanceled(input);
    expect(res).toEqual({ outcome: 'confirmed_canceled' });
    expect(client.subscriptions.retrieve).toHaveBeenCalledTimes(1);
    expect(client.subscriptions.cancel).not.toHaveBeenCalled();
    expect(client.subscriptions.update).not.toHaveBeenCalled();
    expect(client.subscriptionSchedules.release).not.toHaveBeenCalled();
    expect(client.subscriptionSchedules.cancel).not.toHaveBeenCalled();
  });

  it('POSITIVO: customer expandido (objeto) y sin metadata.barId también confirma', async () => {
    mockClient(
      jest.fn(async () => canceledSub({ customer: { id: CUS }, metadata: {} })),
    );
    const res = await makePort().verifySubscriptionAlreadyCanceled(input);
    expect(res.outcome).toBe('confirmed_canceled');
  });

  it('NEGATIVO: suscripción active → not_canceled', async () => {
    mockClient(jest.fn(async () => canceledSub({ status: 'active' })));
    await expect(makePort().verifySubscriptionAlreadyCanceled(input)).resolves.toEqual({
      outcome: 'not_canceled',
      reason: 'status_not_canceled',
    });
  });

  it.each(['trialing', 'past_due', 'incomplete', 'unpaid', 'paused'])(
    'NEGATIVO: status %s → not_canceled',
    async (status) => {
      mockClient(jest.fn(async () => canceledSub({ status })));
      const res = await makePort().verifySubscriptionAlreadyCanceled(input);
      expect(res.outcome).toBe('not_canceled');
    },
  );

  it('NEGATIVO: canceled pero con schedule (string) → not_canceled/schedule_present', async () => {
    mockClient(jest.fn(async () => canceledSub({ schedule: 'sub_sched_pending' })));
    await expect(makePort().verifySubscriptionAlreadyCanceled(input)).resolves.toEqual({
      outcome: 'not_canceled',
      reason: 'schedule_present',
    });
  });

  it('NEGATIVO: canceled con schedule expandido (incluso released) → bloquea (sin asumir)', async () => {
    mockClient(
      jest.fn(async () =>
        canceledSub({ schedule: { id: 'sub_sched_x', status: 'released' } }),
      ),
    );
    const res = await makePort().verifySubscriptionAlreadyCanceled(input);
    expect(res).toEqual({ outcome: 'not_canceled', reason: 'schedule_present' });
  });

  it('NEGATIVO: customer distinto → identity_mismatch', async () => {
    mockClient(jest.fn(async () => canceledSub({ customer: 'cus_OTHER' })));
    await expect(makePort().verifySubscriptionAlreadyCanceled(input)).resolves.toEqual({
      outcome: 'identity_mismatch',
      reason: 'customer_id',
    });
  });

  it('NEGATIVO: customer ausente en la respuesta → identity_mismatch', async () => {
    mockClient(jest.fn(async () => canceledSub({ customer: null })));
    const res = await makePort().verifySubscriptionAlreadyCanceled(input);
    expect(res).toEqual({ outcome: 'identity_mismatch', reason: 'customer_id' });
  });

  it('NEGATIVO: id de suscripción devuelto distinto → identity_mismatch', async () => {
    mockClient(jest.fn(async () => canceledSub({ id: 'sub_OTHER' })));
    const res = await makePort().verifySubscriptionAlreadyCanceled(input);
    expect(res).toEqual({ outcome: 'identity_mismatch', reason: 'subscription_id' });
  });

  it('NEGATIVO: metadata.barId de otro BAR → identity_mismatch', async () => {
    mockClient(jest.fn(async () => canceledSub({ metadata: { barId: 'bar-OTRO' } })));
    const res = await makePort().verifySubscriptionAlreadyCanceled(input);
    expect(res).toEqual({ outcome: 'identity_mismatch', reason: 'bar_metadata' });
  });

  it('NEGATIVO: sin stripeCustomerId local → unverifiable/missing_identity (no llama a Stripe)', async () => {
    const retrieve = jest.fn();
    mockClient(retrieve);
    const res = await makePort().verifySubscriptionAlreadyCanceled({
      ...input,
      stripeCustomerId: null,
    });
    expect(res).toEqual({ outcome: 'unverifiable', reason: 'missing_identity' });
    expect(retrieve).not.toHaveBeenCalled();
  });

  it('NEGATIVO: sin STRIPE_SECRET_KEY → unverifiable/no_secret', async () => {
    const retrieve = jest.fn();
    mockClient(retrieve);
    const res = await makePort({ secret: undefined }).verifySubscriptionAlreadyCanceled(input);
    expect(res).toEqual({ outcome: 'unverifiable', reason: 'no_secret' });
    expect(retrieve).not.toHaveBeenCalled();
  });

  it('NEGATIVO: HTTP 404 / resource_missing NO es confirmación segura → unverifiable/not_found', async () => {
    mockClient(
      jest.fn(async () => {
        throw Object.assign(new Error('No such subscription'), {
          statusCode: 404,
          code: 'resource_missing',
        });
      }),
    );
    const res = await makePort().verifySubscriptionAlreadyCanceled(input);
    expect(res).toEqual({ outcome: 'unverifiable', reason: 'not_found' });
    expect(res.outcome).not.toBe('confirmed_canceled');
  });

  it('NEGATIVO: error genérico del proveedor (timeout) → unverifiable/provider_error (fail-closed)', async () => {
    mockClient(
      jest.fn(async () => {
        throw new Error('stripe_retrieve_timeout');
      }),
    );
    const res = await makePort().verifySubscriptionAlreadyCanceled(input);
    expect(res).toEqual({ outcome: 'unverifiable', reason: 'provider_error' });
  });
});
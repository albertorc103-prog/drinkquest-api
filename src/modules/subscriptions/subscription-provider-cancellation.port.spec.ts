import { SubscriptionProviderCancellationPort } from './subscription-provider-cancellation.port';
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
});

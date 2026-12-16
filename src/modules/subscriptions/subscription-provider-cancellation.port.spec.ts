import { SubscriptionProviderCancellationPort } from './subscription-provider-cancellation.port';

describe('SubscriptionProviderCancellationPort', () => {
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
});

import { SubscriptionCancellationJobStatus } from '@prisma/client';
import { SubscriptionCancellationService } from './subscription-cancellation.service';

describe('SubscriptionCancellationService', () => {
  it('enqueue sin stripe → COMPLETED', async () => {
    const tx = {
      subscriptionCancellationJob: {
        upsert: jest.fn(),
      },
    };
    const service = new SubscriptionCancellationService({} as any, {
      requestCancel: jest.fn(),
    } as any);
    const outcome = await service.enqueueForBar(tx as any, {
      barId: 'bar-1',
      formerUserId: 'u1',
      stripeSubscriptionId: null,
      stripeCustomerId: null,
    });
    expect(outcome).toBe('completed');
    expect(tx.subscriptionCancellationJob.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          status: SubscriptionCancellationJobStatus.COMPLETED,
        }),
      }),
    );
  });

  it('enqueue con stripe → PENDING', async () => {
    const tx = {
      subscriptionCancellationJob: {
        create: jest.fn(),
      },
    };
    const service = new SubscriptionCancellationService({} as any, {
      requestCancel: jest.fn(),
    } as any);
    const outcome = await service.enqueueForBar(tx as any, {
      barId: 'bar-1',
      formerUserId: 'u1',
      stripeSubscriptionId: 'sub_1',
      stripeCustomerId: 'cus_1',
    });
    expect(outcome).toBe('pending');
    expect(tx.subscriptionCancellationJob.create).toHaveBeenCalled();
  });

  it('process marca BLOCKED_AWAITING_POLICY cuando el puerto bloquea', async () => {
    const prisma = {
      subscriptionCancellationJob: {
        findMany: jest.fn().mockResolvedValue([{ id: 'j1' }]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUnique: jest.fn().mockResolvedValue({
          id: 'j1',
          barId: 'bar-1',
          formerUserId: 'u1',
          stripeSubscriptionId: 'sub_1',
          stripeCustomerId: 'cus_1',
          attempts: 0,
        }),
        update: jest.fn(),
        count: jest.fn().mockResolvedValue(1),
      },
      storageDeletionJob: { count: jest.fn().mockResolvedValue(0) },
      accountDeletionAudit: { updateMany: jest.fn() },
    };
    const provider = {
      requestCancel: jest.fn().mockResolvedValue('blocked_awaiting_policy'),
    };
    const service = new SubscriptionCancellationService(prisma as any, provider as any);
    (service as any).running = false;
    const result = await service.processPendingBatch();
    expect(result.blocked).toBe(1);
    expect(prisma.subscriptionCancellationJob.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: SubscriptionCancellationJobStatus.BLOCKED_AWAITING_POLICY,
        }),
      }),
    );
  });
});

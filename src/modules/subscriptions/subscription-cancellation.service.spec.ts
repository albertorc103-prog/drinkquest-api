import { SubscriptionCancellationJobStatus } from '@prisma/client';
import {
  parseSubscriptionCancellationWorkerDisableFlag,
  SubscriptionCancellationService,
} from './subscription-cancellation.service';

describe('parseSubscriptionCancellationWorkerDisableFlag', () => {
  it('default / unset → enabled', () => {
    expect(parseSubscriptionCancellationWorkerDisableFlag(undefined)).toBe('enabled');
    expect(parseSubscriptionCancellationWorkerDisableFlag('')).toBe('enabled');
    expect(parseSubscriptionCancellationWorkerDisableFlag('0')).toBe('enabled');
    expect(parseSubscriptionCancellationWorkerDisableFlag('false')).toBe('enabled');
  });

  it('1 / true → disabled', () => {
    expect(parseSubscriptionCancellationWorkerDisableFlag('1')).toBe('disabled');
    expect(parseSubscriptionCancellationWorkerDisableFlag('true')).toBe('disabled');
  });

  it('valor inválido → throw', () => {
    expect(() => parseSubscriptionCancellationWorkerDisableFlag('maybe')).toThrow(
      /invalid value/,
    );
  });
});

describe('SubscriptionCancellationService worker disable (Cloud IT)', () => {
  const ENV = 'DRINKQUEST_IT_DISABLE_SUBSCRIPTION_CANCELLATION_WORKER';
  let prev: string | undefined;

  beforeEach(() => {
    prev = process.env[ENV];
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    if (prev === undefined) delete process.env[ENV];
    else process.env[ENV] = prev;
  });

  it('comportamiento predeterminado: arranca poller', () => {
    delete process.env[ENV];
    const service = new SubscriptionCancellationService(
      {} as any,
      { requestCancel: jest.fn() } as any,
    );
    const spy = jest
      .spyOn(service, 'processPendingBatch')
      .mockResolvedValue({ processed: 0, blocked: 0, failed: 0 });
    service.onModuleInit();
    expect(service.isAutomaticWorkerEnabled()).toBe(true);
    jest.advanceTimersByTime(4_000);
    expect(spy).toHaveBeenCalled();
    service.onModuleDestroy();
    spy.mockRestore();
  });

  it('worker deshabilitado: sin timers ni procesamiento automático', () => {
    process.env[ENV] = '1';
    const service = new SubscriptionCancellationService(
      {} as any,
      { requestCancel: jest.fn() } as any,
    );
    const spy = jest
      .spyOn(service, 'processPendingBatch')
      .mockResolvedValue({ processed: 0, blocked: 0, failed: 0 });
    service.onModuleInit();
    expect(service.isAutomaticWorkerEnabled()).toBe(false);
    expect((service as any).timer).toBeNull();
    jest.advanceTimersByTime(60_000);
    expect(spy).not.toHaveBeenCalled();
    service.onModuleDestroy();
    spy.mockRestore();
  });

  it('configuración inválida: fail-closed', () => {
    process.env[ENV] = 'banana';
    const service = new SubscriptionCancellationService(
      {} as any,
      { requestCancel: jest.fn() } as any,
    );
    expect(() => service.onModuleInit()).toThrow(/invalid value/);
  });
});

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

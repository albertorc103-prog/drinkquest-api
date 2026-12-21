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

describe('E.9.18.7 cancelStripeBeforeHardDelete: verificación RO separada de la ejecución', () => {
  const input = { barId: 'bar-1', stripeSubscriptionId: 'sub_1', stripeCustomerId: 'cus_1' };

  function build(opts: {
    verify?: jest.Mock;
    requestCancel?: jest.Mock;
    configured?: boolean;
    workerOn?: boolean;
  }) {
    const provider = {
      verifySubscriptionAlreadyCanceled:
        opts.verify ?? jest.fn().mockResolvedValue({ outcome: 'confirmed_canceled' }),
      requestCancel: opts.requestCancel ?? jest.fn().mockResolvedValue('canceled'),
      isCancellationConfigured: jest.fn(() => opts.configured ?? false),
    };
    const service = new SubscriptionCancellationService({} as any, provider as any);
    if (opts.workerOn) (service as any).timer = setInterval(() => undefined, 1_000_000);
    return { service, provider };
  }

  afterEach(() => jest.clearAllTimers());

  it('POSITIVO: worker deshabilitado + cancel flag off + Stripe confirma cancelada → canceled sin ejecutar cancelación', async () => {
    const { service, provider } = build({ configured: false, workerOn: false });
    expect(service.canExecuteStripeCancellation()).toBe(false);
    await expect(service.cancelStripeBeforeHardDelete(input)).resolves.toBe('canceled');
    expect(provider.verifySubscriptionAlreadyCanceled).toHaveBeenCalledTimes(1);
    expect(provider.requestCancel).not.toHaveBeenCalled();
  });

  it.each([
    ['not_canceled', { outcome: 'not_canceled', reason: 'status_not_canceled' }],
    ['schedule pendiente', { outcome: 'not_canceled', reason: 'schedule_present' }],
    ['identidad', { outcome: 'identity_mismatch', reason: 'customer_id' }],
    ['404 / no verificable', { outcome: 'unverifiable', reason: 'not_found' }],
    ['error proveedor', { outcome: 'unverifiable', reason: 'provider_error' }],
  ])('NEGATIVO: %s + worker deshabilitado → blocked y NO ejecuta cancelación', async (_n, v) => {
    const { service, provider } = build({
      verify: jest.fn().mockResolvedValue(v),
      configured: false,
      workerOn: false,
    });
    await expect(service.cancelStripeBeforeHardDelete(input)).resolves.toBe('blocked');
    expect(provider.requestCancel).not.toHaveBeenCalled();
  });

  it('NEGATIVO: la verificación lanza excepción → fail-closed (blocked)', async () => {
    const { service, provider } = build({
      verify: jest.fn().mockRejectedValue(new Error('boom')),
      configured: false,
    });
    await expect(service.cancelStripeBeforeHardDelete(input)).resolves.toBe('blocked');
    expect(provider.requestCancel).not.toHaveBeenCalled();
  });

  it('NEGATIVO: proveedor sin método de verificación (puerto antiguo) → blocked', async () => {
    const provider = { requestCancel: jest.fn(), isCancellationConfigured: () => false };
    const service = new SubscriptionCancellationService({} as any, provider as any);
    await expect(service.cancelStripeBeforeHardDelete(input)).resolves.toBe('blocked');
  });

  it('NEGATIVO: sin stripeSubscriptionId → blocked sin consultar proveedor', async () => {
    const { service, provider } = build({});
    await expect(
      service.cancelStripeBeforeHardDelete({ ...input, stripeSubscriptionId: ' ' }),
    ).resolves.toBe('blocked');
    expect(provider.verifySubscriptionAlreadyCanceled).not.toHaveBeenCalled();
  });

  it('DEF-06 intacto: no concluyente + worker y cancelación habilitados → ejecuta requestCancel', async () => {
    const { service, provider } = build({
      verify: jest.fn().mockResolvedValue({ outcome: 'not_canceled', reason: 'status_not_canceled' }),
      configured: true,
      workerOn: true,
    });
    expect(service.canExecuteStripeCancellation()).toBe(true);
    await expect(service.cancelStripeBeforeHardDelete(input)).resolves.toBe('canceled');
    expect(provider.requestCancel).toHaveBeenCalledTimes(1);
    service.onModuleDestroy();
  });

  it('enqueueForBar con providerConfirmedCanceled → job COMPLETED conservando ids Stripe', async () => {
    const tx = { subscriptionCancellationJob: { upsert: jest.fn(), create: jest.fn() } };
    const { service } = build({});
    const outcome = await service.enqueueForBar(tx as any, {
      barId: 'bar-1',
      formerUserId: 'u1',
      stripeSubscriptionId: 'sub_1',
      stripeCustomerId: 'cus_1',
      providerConfirmedCanceled: true,
    });
    expect(outcome).toBe('completed');
    expect(tx.subscriptionCancellationJob.create).not.toHaveBeenCalled();
    expect(tx.subscriptionCancellationJob.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          status: SubscriptionCancellationJobStatus.COMPLETED,
          stripeSubscriptionId: 'sub_1',
          stripeCustomerId: 'cus_1',
        }),
      }),
    );
  });

  it('enqueueForBar sin confirmación del proveedor sigue encolando PENDING', async () => {
    const tx = { subscriptionCancellationJob: { upsert: jest.fn(), create: jest.fn() } };
    const { service } = build({});
    const outcome = await service.enqueueForBar(tx as any, {
      barId: 'bar-1',
      formerUserId: 'u1',
      stripeSubscriptionId: 'sub_1',
      stripeCustomerId: 'cus_1',
    });
    expect(outcome).toBe('pending');
    expect(tx.subscriptionCancellationJob.upsert).not.toHaveBeenCalled();
  });
});
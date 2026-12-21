import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { SubscriptionPlan, SubscriptionStatus } from '@prisma/client';
import { STRIPE_OWNERSHIP_DENIED_MESSAGE } from './stripe-ownership.util';
import { StripeSubscriptionSyncService } from './stripe-subscription-sync.service';
import {
  BAR_A,
  BAR_B,
  LocalRow,
  OWNER_A,
  expectNoDatabaseWrites,
  localRow,
  makeConfigMock,
  makePrismaMock,
  stripeSubscription,
} from './stripe-ownership.mock';

function makeRedisMock() {
  const kv = new Map<string, string>();
  return {
    client: {
      status: 'ready',
      get: jest.fn(async (k: string) => kv.get(k) ?? null),
      set: jest.fn(async (k: string, v: string) => {
        kv.set(k, v);
        return 'OK';
      }),
      __kv: kv,
    },
  };
}

function setup(rows: LocalRow[], bars?: Parameters<typeof makePrismaMock>[1]) {
  const prisma = makePrismaMock(rows, bars);
  const mutate = jest.fn().mockImplementation(async (_barId, data) => ({ id: 'sub-row', ...data }));
  const notifyAfterPersisted = jest.fn().mockResolvedValue(undefined);
  const redis = makeRedisMock();
  const trialEligibility = {
    markConsumed: jest.fn().mockResolvedValue(undefined),
    assertEligibleOrThrow: jest.fn(),
    reserveForCheckout: jest.fn(),
  };
  const service = new StripeSubscriptionSyncService(
    prisma as any,
    { mutate, notifyAfterPersisted } as any,
    makeConfigMock() as any,
    redis as any,
    trialEligibility as any,
  );
  return { prisma, mutate, notifyAfterPersisted, service, redis, trialEligibility };
}

const ownerSyncA = { source: 'owner_sync' as const, authorizedBarId: BAR_A };

describe('StripeSubscriptionSyncService — titularidad (SEC-7A-01)', () => {
  const rowA = () =>
    localRow({ barId: BAR_A, stripeCustomerId: 'cus_A', stripeSubscriptionId: 'sub_A' });
  const rowB = () =>
    localRow({ barId: BAR_B, stripeCustomerId: 'cus_B', stripeSubscriptionId: 'sub_B' });

  describe('owner_sync', () => {
    it('titularidad correcta → escribe solo en el bar autorizado', async () => {
      const { service, mutate } = setup([rowA(), rowB()]);
      await service.applyStripeSubscription(stripeSubscription(), ownerSyncA);
      expect(mutate).toHaveBeenCalledTimes(1);
      const [barId, data, ctx] = mutate.mock.calls[0];
      expect(barId).toBe(BAR_A);
      expect(data).toMatchObject({
        status: SubscriptionStatus.ACTIVE,
        plan: SubscriptionPlan.LEGEND,
        stripeCustomerId: 'cus_A',
        stripeSubscriptionId: 'sub_A',
        qrEnabled: true,
      });
      expect(ctx).toMatchObject({ actorSource: 'stripe' });
    });

    it('Subscription ajena (metadata, customer y sub de otro bar) → 403 sin escrituras', async () => {
      const { service, mutate, prisma } = setup([rowA(), rowB()]);
      const foreign = stripeSubscription({
        id: 'sub_B',
        customer: 'cus_B',
        metadata: { barId: BAR_B, plan: 'LEGEND' },
      });
      await expect(service.applyStripeSubscription(foreign, ownerSyncA)).rejects.toThrow(
        new ForbiddenException(STRIPE_OWNERSHIP_DENIED_MESSAGE),
      );
      expectNoDatabaseWrites(prisma, mutate);
    });

    it('Subscription ajena sin metadata (solo vinculada localmente a otro bar) → 403', async () => {
      const { service, mutate, prisma } = setup([rowA(), rowB()]);
      const foreign = stripeSubscription({ id: 'sub_B', customer: 'cus_B', metadata: {} });
      await expect(service.applyStripeSubscription(foreign, ownerSyncA)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expectNoDatabaseWrites(prisma, mutate);
    });

    it('Customer ajeno (vinculado a otro bar) aunque la metadata diga el bar propio → 403', async () => {
      const { service, mutate, prisma } = setup([rowA(), rowB()]);
      const sub = stripeSubscription({ id: 'sub_new', customer: 'cus_B' });
      await expect(service.applyStripeSubscription(sub, ownerSyncA)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expectNoDatabaseWrites(prisma, mutate);
    });

    it('Customer distinto al vinculado localmente (no registrado en otro bar) → 403', async () => {
      const { service, mutate, prisma } = setup([rowA(), rowB()]);
      const sub = stripeSubscription({ id: 'sub_new', customer: 'cus_unknown' });
      await expect(service.applyStripeSubscription(sub, ownerSyncA)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expectNoDatabaseWrites(prisma, mutate);
    });

    it('Subscription vinculada a otro bar con metadata contradictoria → 403', async () => {
      const { service, mutate, prisma } = setup([rowA(), rowB()]);
      const sub = stripeSubscription({ id: 'sub_B', customer: 'cus_A' });
      await expect(service.applyStripeSubscription(sub, ownerSyncA)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expectNoDatabaseWrites(prisma, mutate);
    });

    it('Metadata ausente y sin vínculo local (el barId autorizado no basta) → 403', async () => {
      const { service, mutate, prisma } = setup([localRow({ barId: BAR_A }), rowB()]);
      const sub = stripeSubscription({ id: 'sub_X', customer: 'cus_X', metadata: {} });
      await expect(service.applyStripeSubscription(sub, ownerSyncA)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expectNoDatabaseWrites(prisma, mutate);
    });

    it('Metadata barId vacía se trata como ausente → 403 si no hay vínculo local', async () => {
      const { service, mutate, prisma } = setup([localRow({ barId: BAR_A })]);
      const sub = stripeSubscription({ id: 'sub_X', customer: 'cus_X', metadata: { barId: '  ' } });
      await expect(service.applyStripeSubscription(sub, ownerSyncA)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expectNoDatabaseWrites(prisma, mutate);
    });

    it('Subscription sin customer → 403 (nunca persiste "null")', async () => {
      const { service, mutate, prisma } = setup([rowA()]);
      const sub = stripeSubscription({ customer: null });
      await expect(service.applyStripeSubscription(sub, ownerSyncA)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expectNoDatabaseWrites(prisma, mutate);
    });

    it('Legacy válido: sin metadata pero customer vinculado al bar propio → sincroniza', async () => {
      const { service, mutate } = setup([rowA(), rowB()]);
      const sub = stripeSubscription({ id: 'sub_A', customer: 'cus_A', metadata: {} });
      await service.applyStripeSubscription(sub, ownerSyncA);
      expect(mutate).toHaveBeenCalledTimes(1);
      expect(mutate.mock.calls[0][0]).toBe(BAR_A);
    });

    it('Legacy válido: sin metadata, subscription vinculada y sin customer local previo', async () => {
      const { service, mutate } = setup([
        localRow({ barId: BAR_A, stripeCustomerId: null, stripeSubscriptionId: 'sub_A' }),
      ]);
      const sub = stripeSubscription({ id: 'sub_A', customer: 'cus_A', metadata: {} });
      await service.applyStripeSubscription(sub, ownerSyncA);
      expect(mutate).toHaveBeenCalledTimes(1);
      expect(mutate.mock.calls[0][1]).toMatchObject({ stripeCustomerId: 'cus_A' });
    });

    it('SEC-7A-21 pin: nueva sub del mismo customer sin allowReplace → no muta', async () => {
      const { service, mutate, prisma } = setup([rowA()]);
      const sub = stripeSubscription({
        id: 'sub_A2',
        customer: 'cus_A',
        metadata: { barId: BAR_A, plan: 'INTERMEDIATE' },
        priceId: 'price_mixologist',
      });
      await expect(service.applyStripeSubscription(sub, ownerSyncA)).resolves.toBeUndefined();
      expectNoDatabaseWrites(prisma, mutate);
    });

    it('SEC-7A-21: reemplazo controlado con allowSubscriptionReplace (checkout propio)', async () => {
      const { service, mutate } = setup([rowA()]);
      const sub = stripeSubscription({
        id: 'sub_A2',
        customer: 'cus_A',
        metadata: { barId: BAR_A, plan: 'INTERMEDIATE' },
        priceId: 'price_mixologist',
      });
      await service.applyStripeSubscription(sub, {
        ...ownerSyncA,
        allowSubscriptionReplace: true,
      });
      expect(mutate.mock.calls[0][1]).toMatchObject({
        plan: SubscriptionPlan.INTERMEDIATE,
        stripeSubscriptionId: 'sub_A2',
      });
    });
  });

  describe('webhook (regresión)', () => {
    it('sin contexto explícito y con metadata → aplica como antes', async () => {
      const { service, mutate } = setup([rowA()]);
      await service.applyStripeSubscription(stripeSubscription());
      expect(mutate).toHaveBeenCalledTimes(1);
      expect(mutate.mock.calls[0][0]).toBe(BAR_A);
    });

    it('sin metadata, resuelve por customer vinculado (customer.subscription.updated legacy)', async () => {
      const { service, mutate } = setup([rowA(), rowB()]);
      await service.applyStripeSubscription(
        stripeSubscription({ id: 'sub_B', customer: 'cus_B', metadata: {}, status: 'canceled' }),
      );
      expect(mutate.mock.calls[0][0]).toBe(BAR_B);
      expect(mutate.mock.calls[0][1]).toMatchObject({
        status: SubscriptionStatus.CANCELED,
        qrEnabled: false,
        promoEnabled: false,
      });
    });

    it('claimedBarId de la Checkout Session coincide → aplica', async () => {
      const { service, mutate } = setup([rowA()]);
      await service.applyStripeSubscription(stripeSubscription(), {
        source: 'webhook',
        claimedBarId: BAR_A,
      });
      expect(mutate).toHaveBeenCalledTimes(1);
    });

    it('claimedBarId contradice la metadata → descarta sin lanzar ni escribir', async () => {
      const { service, mutate, prisma } = setup([rowA(), rowB()]);
      await expect(
        service.applyStripeSubscription(stripeSubscription(), {
          source: 'webhook',
          claimedBarId: BAR_B,
        }),
      ).resolves.toBeUndefined();
      expectNoDatabaseWrites(prisma, mutate);
    });

    it('solo claimedBarId sin metadata ni vínculo local → descarta sin escribir', async () => {
      const { service, mutate, prisma } = setup([localRow({ barId: BAR_A })]);
      await service.applyStripeSubscription(
        stripeSubscription({ id: 'sub_X', customer: 'cus_X', metadata: {} }),
        { source: 'webhook', claimedBarId: BAR_A },
      );
      expectNoDatabaseWrites(prisma, mutate);
    });

    it('huérfana (sin referencias) → descarta sin escribir', async () => {
      const { service, mutate, prisma } = setup([rowA()]);
      await service.applyStripeSubscription(
        stripeSubscription({ id: 'sub_X', customer: 'cus_X', metadata: {} }),
      );
      expectNoDatabaseWrites(prisma, mutate);
    });

    it('metadata válida pero sin suscripción local → NotFound (comportamiento previo)', async () => {
      const { service, mutate } = setup([]);
      await expect(service.applyStripeSubscription(stripeSubscription())).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(mutate).not.toHaveBeenCalled();
    });

    it('markPastDue tras TRIAL → PAST_DUE sin gracia comercial (DEC-06 pendiente primer cobro)', async () => {
      const { service, mutate } = setup([rowA()]);
      await service.markPastDue(stripeSubscription({ status: 'past_due' }), 1_700_000_000, 'subscription_cycle');
      expect(mutate.mock.calls[0][0]).toBe(BAR_A);
      expect(mutate.mock.calls[0][1]).toMatchObject({
        status: SubscriptionStatus.PAST_DUE,
        qrEnabled: false,
        promoEnabled: false,
      });
    });

    it('markPastDue tras ACTIVE → PAST_DUE con gracia sticky 7d y beneficios', async () => {
      const { service, mutate } = setup([
        localRow({
          barId: BAR_A,
          status: 'ACTIVE',
          plan: 'INTERMEDIATE',
          stripeCustomerId: 'cus_A',
          stripeSubscriptionId: 'sub_A',
        }),
      ]);
      // event.created reciente: gracia aún vigente respecto al reloj DrinkQuest.
      const created = Math.floor(Date.now() / 1000) - 60;
      await service.markPastDue(stripeSubscription({ status: 'past_due' }), created, 'subscription_cycle');
      expect(mutate.mock.calls[0][1]).toMatchObject({
        status: SubscriptionStatus.PAST_DUE,
        qrEnabled: true,
        // Explorer no tiene promos; Mixologist sí durante gracia.
        promoEnabled: true,
      });
      expect(mutate.mock.calls[0][1].graceStartedAt).toBeInstanceOf(Date);
      expect(mutate.mock.calls[0][1].graceEndsAt).toBeInstanceOf(Date);
    });

    it('SEC-7A-21 pin: deleted/updated de sub antigua no cancela la vigente', async () => {
      const { service, mutate, prisma } = setup([rowA()]);
      await expect(
        service.applyStripeSubscription(
          stripeSubscription({
            id: 'sub_OLD',
            customer: 'cus_A',
            metadata: { barId: BAR_A, plan: 'LEGEND' },
            status: 'canceled',
          }),
        ),
      ).resolves.toBeUndefined();
      expectNoDatabaseWrites(prisma, mutate);
    });

    it('SEC-7A-21 pin: invoice.payment_failed de sub antigua no apaga entitlements', async () => {
      const { service, mutate, prisma } = setup([rowA()]);
      await service.markPastDue(
        stripeSubscription({
          id: 'sub_OLD',
          customer: 'cus_A',
          metadata: { barId: BAR_A },
        }),
      );
      expectNoDatabaseWrites(prisma, mutate);
    });

    it('incomplete → PAST_DUE y qrEnabled false (sin beneficio anticipado)', async () => {
      const { service, mutate } = setup([
        localRow({ barId: BAR_A, stripeCustomerId: 'cus_A', stripeSubscriptionId: null }),
      ]);
      await service.applyStripeSubscription(
        stripeSubscription({
          id: 'sub_new',
          customer: 'cus_A',
          status: 'incomplete',
          metadata: { barId: BAR_A, plan: 'LEGEND' },
        }),
      );
      expect(mutate.mock.calls[0][1]).toMatchObject({
        status: SubscriptionStatus.PAST_DUE,
        qrEnabled: false,
        promoEnabled: false,
      });
    });

    it('SEC-7A-21: webhook fuera de orden de la misma sub no revierte estado', async () => {
      const { service, mutate, redis } = setup([rowA()]);
      await service.applyStripeSubscription(stripeSubscription({ status: 'active' }), {
        source: 'webhook',
        eventCreatedAt: 2_000,
      });
      expect(mutate).toHaveBeenCalledTimes(1);
      mutate.mockClear();
      await service.applyStripeSubscription(
        stripeSubscription({ status: 'canceled' }),
        { source: 'webhook', eventCreatedAt: 1_000 },
      );
      expect(mutate).not.toHaveBeenCalled();
      expect(redis.client.set).toHaveBeenCalled();
    });

    it('SEC-7A-22: webhook BAR cerrado no muta ni reactiva entitlements', async () => {
      const prisma = makePrismaMock(
        [rowA()],
        [{ id: BAR_A, ownerUserId: null, deletedAt: new Date(), isActive: false }],
      );
      const mutate = jest.fn().mockResolvedValue({});
      const redis = makeRedisMock();
      const trialEligibility = { markConsumed: jest.fn().mockResolvedValue(undefined) };
      const service = new StripeSubscriptionSyncService(
        prisma as any,
        { mutate, notifyAfterPersisted: jest.fn() } as any,
        makeConfigMock() as any,
        redis as any,
        trialEligibility as any,
      );
      await expect(
        service.applyStripeSubscription(
          stripeSubscription({ status: 'active', metadata: { barId: BAR_A, plan: 'LEGEND' } }),
        ),
      ).resolves.toBeUndefined();
      expect(mutate).not.toHaveBeenCalled();
    });

    it('SEC-7A-22: titular eliminado (owner null) → skip webhook sin reintento útil', async () => {
      const prisma = makePrismaMock(
        [rowA()],
        [{ id: BAR_A, ownerUserId: null, deletedAt: null, isActive: true }],
      );
      const mutate = jest.fn().mockResolvedValue({});
      const service = new StripeSubscriptionSyncService(
        prisma as any,
        { mutate, notifyAfterPersisted: jest.fn() } as any,
        makeConfigMock() as any,
        makeRedisMock() as any,
        { markConsumed: jest.fn() } as any,
      );
      await service.applyStripeSubscription(stripeSubscription({ status: 'active' }));
      expect(mutate).not.toHaveBeenCalled();
    });

    it('SEC-7A-22: checkout tardío / invoice.paid no enciende QR en BAR cerrado', async () => {
      const prisma = makePrismaMock(
        [
          localRow({
            barId: BAR_A,
            stripeCustomerId: 'cus_A',
            stripeSubscriptionId: 'sub_A',
            status: 'CANCELED',
          }),
        ],
        [{ id: BAR_A, ownerUserId: null, deletedAt: new Date(), isActive: false }],
      );
      const mutate = jest.fn().mockResolvedValue({});
      const service = new StripeSubscriptionSyncService(
        prisma as any,
        { mutate, notifyAfterPersisted: jest.fn() } as any,
        makeConfigMock() as any,
        makeRedisMock() as any,
        { markConsumed: jest.fn() } as any,
      );
      await service.applyStripeSubscription(stripeSubscription({ status: 'active' }), {
        source: 'webhook',
        claimedBarId: BAR_A,
        allowSubscriptionReplace: true,
      });
      expect(mutate).not.toHaveBeenCalled();
    });

    it('SEC-7A-22: owner_sync sobre BAR cerrado → 403', async () => {
      const prisma = makePrismaMock(
        [rowA()],
        [{ id: BAR_A, ownerUserId: OWNER_A, deletedAt: new Date(), isActive: false }],
      );
      const mutate = jest.fn().mockResolvedValue({});
      const service = new StripeSubscriptionSyncService(
        prisma as any,
        { mutate, notifyAfterPersisted: jest.fn() } as any,
        makeConfigMock() as any,
        makeRedisMock() as any,
        { markConsumed: jest.fn() } as any,
      );
      await expect(
        service.applyStripeSubscription(stripeSubscription(), {
          source: 'owner_sync',
          authorizedBarId: BAR_A,
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(mutate).not.toHaveBeenCalled();
    });

    it('SEC-7A-22: suspensión temporal (isActive false) permite sync Stripe autorizado', async () => {
      const { service, mutate, notifyAfterPersisted } = setup(
        [rowA()],
        [{ id: BAR_A, ownerUserId: OWNER_A, deletedAt: null, isActive: false }],
      );
      await service.applyStripeSubscription(stripeSubscription({ status: 'active' }));
      expect(mutate).toHaveBeenCalledTimes(1);
      expect(mutate.mock.calls[0][1]).toMatchObject({
        status: SubscriptionStatus.ACTIVE,
        qrEnabled: true,
      });
      expect(notifyAfterPersisted).toHaveBeenCalledTimes(1);
    });

    it('SEC-7A-22: carrera — tras FOR UPDATE el BAR ya cerrado → skip (webhook antes/después)', async () => {
      const { service, mutate, prisma } = setup([rowA()]);
      // Primera lectura implícita abierta; dentro de TX el bar ya está cerrado.
      prisma.bar.findUnique.mockResolvedValueOnce({
        id: BAR_A,
        ownerUserId: null,
        deletedAt: new Date(),
        isActive: false,
        businessName: 'Bar',
      });
      await expect(
        service.applyStripeSubscription(stripeSubscription({ status: 'active' })),
      ).resolves.toBeUndefined();
      expect(mutate).not.toHaveBeenCalled();
      expect(prisma.$executeRaw).not.toHaveBeenCalled(); // executeRaw está en tx
      expect(prisma.$transaction).toHaveBeenCalled();
    });

    it('SEC-7A-22: markPastDue en BAR cerrado no escribe', async () => {
      const { service, mutate } = setup(
        [rowA()],
        [{ id: BAR_A, ownerUserId: null, deletedAt: new Date(), isActive: false }],
      );
      await service.markPastDue(stripeSubscription({ status: 'past_due' }));
      expect(mutate).not.toHaveBeenCalled();
    });

    it('markPastDue con referencias contradictorias → sin escrituras', async () => {
      const { service, mutate, prisma } = setup([rowA(), rowB()]);
      await service.markPastDue(stripeSubscription({ id: 'sub_B', customer: 'cus_A' }));
      expectNoDatabaseWrites(prisma, mutate);
    });

    it('error transitorio de PostgreSQL al resolver titularidad se propaga (Stripe reintenta)', async () => {
      const { service, mutate, prisma } = setup([rowA()]);
      prisma.barSubscription.findFirst.mockRejectedValueOnce(new Error('connection terminated'));
      await expect(service.applyStripeSubscription(stripeSubscription())).rejects.toThrow(
        'connection terminated',
      );
      expectNoDatabaseWrites(prisma, mutate);
    });

    it('error transitorio al leer la suscripción local se propaga', async () => {
      const { service, mutate, prisma } = setup([rowA()]);
      prisma.barSubscription.findUnique.mockRejectedValueOnce(new Error('timeout'));
      await expect(service.markPastDue(stripeSubscription())).rejects.toThrow('timeout');
      expect(mutate).not.toHaveBeenCalled();
    });

    it('error al persistir (mutate) se propaga y no se oculta', async () => {
      const { service, mutate } = setup([rowA()]);
      mutate.mockRejectedValueOnce(new Error('deadlock detected'));
      await expect(service.applyStripeSubscription(stripeSubscription())).rejects.toThrow(
        'deadlock detected',
      );
    });

    it('markPastDue sin suscripción local → omite como antes', async () => {
      const { service, mutate } = setup([]);
      await expect(service.markPastDue(stripeSubscription())).resolves.toBeUndefined();
      expect(mutate).not.toHaveBeenCalled();
    });
  });
});

/**
 * E.9.18.3 — regresión del defecto confirmado en E.9.18.2 (run 4b04932e, IT-01):
 * `tx.$executeRaw\`SELECT id FROM bars WHERE id = ${barId} FOR UPDATE\`` fallaba en PostgreSQL real con
 * `42883 operator does not exist: uuid = text` porque Prisma envía el parámetro como text.
 * El mock de Prisma descarta el SQL, así que estas pruebas inspeccionan la plantilla cruda enviada a
 * `$executeRaw` y exigen el cast explícito `::uuid` en todas las rutas que toman el bloqueo del BAR.
 */
describe('StripeSubscriptionSyncService — bloqueo FOR UPDATE del BAR tipado como uuid (E.9.18.3)', () => {
  type RawCall = { sql: string; values: unknown[] };

  const rowA = () =>
    localRow({ barId: BAR_A, stripeCustomerId: 'cus_A', stripeSubscriptionId: 'sub_A' });

  /** Reemplaza $transaction por un tx cuyo $executeRaw captura SQL ($1, $2…) y valores. */
  function captureTxRawSql(prisma: ReturnType<typeof makePrismaMock>): RawCall[] {
    const calls: RawCall[] = [];
    (prisma as any).$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        bar: prisma.bar,
        barSubscription: prisma.barSubscription,
        barSubscriptionEvent: prisma.barSubscriptionEvent,
        $executeRaw: jest.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
          calls.push({
            sql: strings.reduce((acc, s, i) => acc + s + (i < values.length ? `$${i + 1}` : ''), ''),
            values,
          });
          return 1;
        }),
      }),
    );
    return calls;
  }

  /** Simula la regla de PostgreSQL: columna uuid comparada con parámetro sin cast → 42883. */
  function expectUuidSafeBarLock(calls: RawCall[]) {
    expect(calls).toHaveLength(1);
    const [{ sql, values }] = calls;
    expect(values).toEqual([BAR_A]);
    expect(sql).toMatch(/FROM bars WHERE id = \$1::uuid FOR UPDATE/);
    // Ningún parámetro puede compararse con `=` sin cast explícito.
    expect(sql).not.toMatch(/=\s*\$\d+(?!\d)(?!\s*::)/);
  }

  it('applyStripeSubscription (webhook) → bloqueo del BAR con ::uuid', async () => {
    const { service, prisma, mutate } = setup([rowA()]);
    const calls = captureTxRawSql(prisma);
    await service.applyStripeSubscription(stripeSubscription({ status: 'active' }), {
      source: 'webhook',
      eventCreatedAt: 1_800_000_000,
    });
    expectUuidSafeBarLock(calls);
    expect(mutate).toHaveBeenCalledTimes(1);
  });

  it('applyStripeSubscription (owner_sync) → bloqueo del BAR con ::uuid', async () => {
    const { service, prisma, mutate } = setup([rowA()]);
    const calls = captureTxRawSql(prisma);
    await service.applyStripeSubscription(stripeSubscription(), ownerSyncA);
    expectUuidSafeBarLock(calls);
    expect(mutate).toHaveBeenCalledTimes(1);
  });

  it('applyStripeSubscription (customer.subscription.deleted / canceled) → bloqueo con ::uuid', async () => {
    const { service, prisma, mutate } = setup([rowA()]);
    const calls = captureTxRawSql(prisma);
    await service.applyStripeSubscription(stripeSubscription({ status: 'canceled' }), {
      source: 'webhook',
      eventCreatedAt: 1_800_000_100,
    });
    expectUuidSafeBarLock(calls);
    expect(mutate.mock.calls[0][1]).toMatchObject({ status: SubscriptionStatus.CANCELED });
  });

  it('markPastDue (invoice.payment_failed) → bloqueo del BAR con ::uuid', async () => {
    const { service, prisma, mutate } = setup([rowA()]);
    const calls = captureTxRawSql(prisma);
    await service.markPastDue(stripeSubscription({ status: 'past_due' }), 1_800_000_200);
    expectUuidSafeBarLock(calls);
    expect(mutate.mock.calls[0][1]).toMatchObject({ status: SubscriptionStatus.PAST_DUE });
  });

  it('clearPendingUpgrade (pending_update_expired) → bloqueo del BAR con ::uuid', async () => {
    const pending = { ...rowA(), pendingPlanKind: 'UPGRADE' } as unknown as LocalRow;
    const { service, prisma, mutate } = setup([pending]);
    const calls = captureTxRawSql(prisma);
    await service.clearPendingUpgrade(stripeSubscription(), 1_800_000_300);
    expectUuidSafeBarLock(calls);
    expect(mutate).toHaveBeenCalledTimes(1);
  });

  it('el bloqueo se toma antes de mutar y BAR cerrado tras el bloqueo no escribe', async () => {
    const { service, prisma, mutate } = setup([rowA()]);
    const calls = captureTxRawSql(prisma);
    prisma.bar.findUnique.mockResolvedValueOnce({
      id: BAR_A,
      ownerUserId: null,
      deletedAt: new Date(),
      isActive: false,
      businessName: 'Bar',
    });
    await service.applyStripeSubscription(stripeSubscription({ status: 'active' }));
    expectUuidSafeBarLock(calls);
    expect(mutate).not.toHaveBeenCalled();
  });
});

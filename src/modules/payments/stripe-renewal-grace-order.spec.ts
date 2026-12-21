import { SubscriptionStatus } from '@prisma/client';
import { StripeSubscriptionSyncService } from './stripe-subscription-sync.service';
import {
  BAR_A,
  makeConfigMock,
  makePrismaMock,
  stripeSubscription,
} from './stripe-ownership.mock';

/**
 * E.9.19.1 — Regresión R1 (run 322b68b6) y rutas de fallo comerciales.
 *
 * Política (DEC-06) que estas pruebas fijan:
 *  - Primer pago rechazado (post-trial): PAST_DUE sin gracia.
 *  - Renovación rechazada tras un periodo pagado: gracia de 7 días, SIN depender del orden de llegada de
 *    `customer.subscription.updated(past_due)` e `invoice.payment_failed`.
 *  - Reintentos y duplicados no prolongan la gracia.
 *  - Pago confirmado restaura el acceso y limpia la gracia.
 *  - Eventos antiguos no reactivan suscripciones canceladas.
 *  - Una factura de trial con importe cero no demuestra un periodo pagado anterior.
 *  - Upgrade rechazado conserva el plan y el acceso previos.
 */

type Row = Record<string, any>;
type StoredEvent = { subscriptionId: string; actorSource: string; newStatus: string | null };

const SEC = 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function makeRedis(ready = true) {
  const kv = new Map<string, string>();
  return {
    client: {
      status: ready ? 'ready' : 'end',
      get: jest.fn(async (k: string) => kv.get(k) ?? null),
      set: jest.fn(async (k: string, v: string) => {
        kv.set(k, v);
        return 'OK';
      }),
    },
  };
}

/** Servicio real con una fila local en memoria: mutate aplica el parche y registra eventos como el servicio real. */
function harness(initial: Partial<Row> = {}, opts: { redisReady?: boolean } = {}) {
  const row: Row = {
    id: 'sub-row-A',
    barId: BAR_A,
    status: 'TRIAL',
    plan: 'EXPLORER',
    trialEndsAt: null,
    stripeCustomerId: 'cus_A',
    stripeSubscriptionId: 'sub_A',
    currentPeriodEnd: null,
    graceStartedAt: null,
    graceEndsAt: null,
    lastRenewalFailureAt: null,
    pendingPlan: null,
    pendingPlanKind: null,
    pendingPlanEffectiveAt: null,
    cancelAtPeriodEnd: false,
    qrEnabled: true,
    promoEnabled: false,
    trialConsumedAt: null,
    ...initial,
  };
  const events: StoredEvent[] = [];
  const prisma = makePrismaMock([row as any]);
  prisma.barSubscriptionEvent.findFirst.mockImplementation(async (args: any) => {
    const w = args?.where ?? {};
    const hit = events.find(
      (e) =>
        e.subscriptionId === w.subscriptionId &&
        (w.actorSource === undefined || e.actorSource === w.actorSource) &&
        (w.newStatus === undefined || e.newStatus === w.newStatus),
    );
    return hit ? { id: 'evt' } : null;
  });
  const mutate = jest.fn(async (_barId: string, data: Row, ctx: any, options: any) => {
    const prev = row.status;
    for (const [k, v] of Object.entries(data)) if (v !== undefined) row[k] = v;
    const statusChanging = options?.statusChange === true || (data.status !== undefined && data.status !== prev);
    events.push({
      subscriptionId: row.id,
      actorSource: ctx?.actorSource ?? 'system',
      newStatus: statusChanging ? row.status : null,
    });
    return row;
  });
  const redis = makeRedis(opts.redisReady !== false);
  const trialEligibility = { markConsumed: jest.fn().mockResolvedValue(undefined) };
  const service = new StripeSubscriptionSyncService(
    prisma as any,
    { mutate, notifyAfterPersisted: jest.fn().mockResolvedValue(undefined) } as any,
    makeConfigMock() as any,
    redis as any,
    trialEligibility as any,
  );
  const sub = (status: any, extra: Row = {}) =>
    ({
      ...stripeSubscription({
        status,
        priceId: extra.priceId ?? 'price_explorer',
        metadata: { barId: BAR_A, plan: extra.plan ?? 'EXPLORER' },
      }),
      ...extra.raw,
    }) as any;
  const now = Math.floor(Date.now() / SEC);
  return {
    row,
    events,
    mutate,
    service,
    sub,
    now,
    /** customer.subscription.updated|created|invoice.paid (snapshot de la suscripción en ese instante). */
    applySub: (status: any, created: number, extra: Row = {}) =>
      service.applyStripeSubscription(sub(status, extra), { source: 'webhook', eventCreatedAt: created }),
    /** invoice.payment_failed (el controlador relee la suscripción: se pasa su estado ACTUAL). */
    paymentFailed: (currentStripeStatus: any, created: number, billingReason: string | null, extra: Row = {}) =>
      service.markPastDue(sub(currentStripeStatus, extra), created, billingReason),
  };
}

/** Deja la fila como suscripción pagada ACTIVE por Stripe (deja la evidencia de periodo pagado). */
async function startPaidActive(h: ReturnType<typeof harness>, created: number) {
  await h.applySub('active', created);
  expect(h.row.status).toBe(SubscriptionStatus.ACTIVE);
}

function graceWindowDays(row: Row): number {
  return (new Date(row.graceEndsAt).getTime() - new Date(row.graceStartedAt).getTime()) / DAY_MS;
}

describe('R1 — renovación rechazada: la gracia no depende del orden de los eventos', () => {
  const orders: Array<[string, boolean]> = [
    ['payment_failed → subscription.updated(past_due)', true],
    ['subscription.updated(past_due) → payment_failed (orden observado en 322b68b6)', false],
  ];

  it.each(orders)('%s ⇒ PAST_DUE + gracia de 7 días + beneficios del plan', async (_label, paymentFailedFirst) => {
    const h = harness({ status: 'TRIAL' });
    await startPaidActive(h, h.now - 100);
    const t = h.now;
    if (paymentFailedFirst) {
      await h.paymentFailed('past_due', t + 1, 'subscription_cycle');
      await h.applySub('past_due', t);
    } else {
      await h.applySub('past_due', t);
      await h.paymentFailed('past_due', t + 1, 'subscription_cycle');
    }
    expect(h.row.status).toBe(SubscriptionStatus.PAST_DUE);
    expect(h.row.graceStartedAt).toBeInstanceOf(Date);
    expect(h.row.graceEndsAt).toBeInstanceOf(Date);
    expect(graceWindowDays(h.row)).toBe(7);
    expect(h.row.qrEnabled).toBe(true); // beneficios vigentes durante la gracia
    expect(h.row.promoEnabled).toBe(false); // EXPLORER no tiene promociones
  });

  it('sin watermark de Redis (no disponible) el resultado es el mismo en ambos órdenes', async () => {
    for (const paymentFailedFirst of [true, false]) {
      const h = harness({ status: 'TRIAL' }, { redisReady: false });
      await startPaidActive(h, h.now - 100);
      const t = h.now;
      if (paymentFailedFirst) {
        await h.paymentFailed('past_due', t + 1, 'subscription_cycle');
        await h.applySub('past_due', t);
      } else {
        await h.applySub('past_due', t);
        await h.paymentFailed('past_due', t + 1, 'subscription_cycle');
      }
      expect(h.row.status).toBe(SubscriptionStatus.PAST_DUE);
      expect(graceWindowDays(h.row)).toBe(7);
      expect(h.row.qrEnabled).toBe(true);
    }
  });

  it('duplicados y reintentos no prolongan ni reinician la gracia', async () => {
    const h = harness({ status: 'TRIAL' });
    await startPaidActive(h, h.now - 100);
    const t = h.now;
    await h.applySub('past_due', t);
    await h.paymentFailed('past_due', t + 1, 'subscription_cycle');
    const startedAt = h.row.graceStartedAt.getTime();
    const endsAt = h.row.graceEndsAt.getTime();
    // duplicado exacto
    await h.paymentFailed('past_due', t + 1, 'subscription_cycle');
    // reintento de cobro 2 días después (attempt 2) y duplicado de subscription.updated
    await h.paymentFailed('past_due', t + 2 * 86400, 'subscription_cycle');
    await h.applySub('past_due', t + 2 * 86400);
    // nuevo reintento 5 días después
    await h.paymentFailed('past_due', t + 5 * 86400, 'subscription_cycle');
    expect(h.row.graceStartedAt.getTime()).toBe(startedAt);
    expect(h.row.graceEndsAt.getTime()).toBe(endsAt);
  });

  it('pago confirmado restaura el acceso y limpia la gracia; un payment_failed tardío no la reabre', async () => {
    const h = harness({ status: 'TRIAL' });
    await startPaidActive(h, h.now - 100);
    const t = h.now;
    await h.applySub('past_due', t);
    await h.paymentFailed('past_due', t + 1, 'subscription_cycle');
    expect(h.row.graceEndsAt).toBeInstanceOf(Date);
    await h.applySub('active', t + 60); // invoice.paid / subscription.updated(active)
    expect(h.row.status).toBe(SubscriptionStatus.ACTIVE);
    expect(h.row.graceStartedAt).toBeNull();
    expect(h.row.graceEndsAt).toBeNull();
    expect(h.row.qrEnabled).toBe(true);
    // evento payment_failed antiguo que llega después del pago (Stripe ya está active)
    await h.paymentFailed('active', t + 1, 'subscription_cycle');
    expect(h.row.status).toBe(SubscriptionStatus.ACTIVE);
    expect(h.row.graceEndsAt).toBeNull();
  });

  it('tras recuperarse, una NUEVA renovación fallida vuelve a abrir una gracia nueva de 7 días', async () => {
    const h = harness({ status: 'TRIAL' });
    await startPaidActive(h, h.now - 1000);
    const t = h.now;
    await h.applySub('past_due', t);
    await h.paymentFailed('past_due', t + 1, 'subscription_cycle');
    const firstStart = h.row.graceStartedAt.getTime();
    await h.applySub('active', t + 60);
    await h.applySub('past_due', t + 40 * 86400);
    await h.paymentFailed('past_due', t + 40 * 86400 + 1, 'subscription_cycle');
    expect(h.row.graceStartedAt.getTime()).toBeGreaterThan(firstStart);
    expect(graceWindowDays(h.row)).toBe(7);
  });
});

describe('Primer cobro rechazado (post-trial): sin gracia, en cualquier orden', () => {
  const orders: Array<[string, boolean]> = [
    ['payment_failed → subscription.updated(past_due)', true],
    ['subscription.updated(past_due) → payment_failed', false],
  ];

  async function trialWithZeroAmountInvoice(h: ReturnType<typeof harness>) {
    // customer.subscription.created (trialing) + invoice.paid de importe 0 del trial (el controlador aplica la sub
    // `trialing`): el estado local sigue en TRIAL, no queda evidencia de periodo pagado.
    await h.applySub('trialing', h.now - 3000, { raw: { trial_end: h.now + 100 } });
    await h.applySub('trialing', h.now - 2990, { raw: { trial_end: h.now + 100 } }); // invoice.paid $0
    expect(h.row.status).toBe(SubscriptionStatus.TRIAL);
  }

  it.each(orders)('%s ⇒ PAST_DUE sin gracia y sin beneficios', async (_label, paymentFailedFirst) => {
    const h = harness({ status: 'TRIAL' });
    await trialWithZeroAmountInvoice(h);
    const t = h.now;
    if (paymentFailedFirst) {
      await h.paymentFailed('past_due', t + 1, 'subscription_cycle');
      await h.applySub('past_due', t + 1);
    } else {
      await h.applySub('past_due', t);
      await h.paymentFailed('past_due', t + 1, 'subscription_cycle');
    }
    expect(h.row.status).toBe(SubscriptionStatus.PAST_DUE);
    expect(h.row.graceStartedAt).toBeNull();
    expect(h.row.graceEndsAt).toBeNull();
    expect(h.row.qrEnabled).toBe(false);
    expect(h.row.promoEnabled).toBe(false);
  });

  it('una factura de trial de importe cero NO cuenta como periodo pagado previo (evidencia ausente)', async () => {
    const h = harness({ status: 'TRIAL' });
    await trialWithZeroAmountInvoice(h);
    expect(h.events.some((e) => e.newStatus === 'ACTIVE')).toBe(false);
  });

  it('si falla la consulta de evidencia de periodo pagado, NO inicia gracia (fail-closed) y no rompe el webhook', async () => {
    const h = harness({ status: 'TRIAL' });
    await startPaidActive(h, h.now - 1000); // existe evidencia: sin el fallo, habria gracia
    await h.applySub('past_due', h.now);
    (h.service as any).prisma.barSubscriptionEvent.findFirst.mockRejectedValueOnce(new Error('db down'));
    await h.paymentFailed('past_due', h.now + 1, 'subscription_cycle');
    expect(h.row.status).toBe(SubscriptionStatus.PAST_DUE);
    expect(h.row.graceEndsAt).toBeNull();
  });
  it('subscription_create fallido (incomplete) no inicia gracia', async () => {
    const h = harness({ status: 'TRIAL' });
    await h.applySub('incomplete', h.now);
    await h.paymentFailed('incomplete', h.now + 1, 'subscription_create');
    expect(h.row.status).toBe(SubscriptionStatus.PAST_DUE);
    expect(h.row.graceEndsAt).toBeNull();
    expect(h.row.qrEnabled).toBe(false);
  });

  it('primer cobro rechazado → pago → ACTIVE; luego una renovación fallida sí obtiene gracia', async () => {
    const h = harness({ status: 'TRIAL' });
    await trialWithZeroAmountInvoice(h);
    const t = h.now;
    await h.applySub('past_due', t);
    await h.paymentFailed('past_due', t + 1, 'subscription_cycle');
    expect(h.row.graceEndsAt).toBeNull();
    await h.applySub('active', t + 100); // recuperación por pago
    expect(h.row.status).toBe(SubscriptionStatus.ACTIVE);
    expect(h.row.qrEnabled).toBe(true);
    expect(h.row.graceEndsAt).toBeNull();
    await h.applySub('past_due', t + 40 * 86400);
    await h.paymentFailed('past_due', t + 40 * 86400 + 1, 'subscription_cycle');
    expect(graceWindowDays(h.row)).toBe(7);
  });
});

describe('Upgrade rechazado conserva el plan y el acceso previos', () => {
  const pendingUpdate = { expires_at: 1_900_000_000, subscription_items: [{ price: 'price_legend' }] };

  async function activeExplorer(h: ReturnType<typeof harness>) {
    await startPaidActive(h, h.now - 100);
    expect(h.row.plan).toBe('EXPLORER');
  }

  it.each([
    ['payment_failed(subscription_update) tras subscription.updated(pending_update)', false],
    ['payment_failed(subscription_update) antes de subscription.updated(pending_update)', true],
  ])('%s ⇒ sigue ACTIVE/EXPLORER con acceso; upgrade queda pendiente', async (_label, failedFirst) => {
    const h = harness({ status: 'TRIAL' });
    await activeExplorer(h);
    const t = h.now;
    const upd = { priceId: 'price_explorer', raw: { pending_update: pendingUpdate } };
    if (failedFirst) {
      await h.paymentFailed('active', t + 1, 'subscription_update', upd);
      await h.applySub('active', t, upd);
    } else {
      await h.applySub('active', t, upd);
      await h.paymentFailed('active', t + 1, 'subscription_update', upd);
    }
    expect(h.row.status).toBe(SubscriptionStatus.ACTIVE);
    expect(h.row.plan).toBe('EXPLORER');
    expect(h.row.qrEnabled).toBe(true);
    expect(h.row.graceEndsAt).toBeNull();
  });

  it('payment_failed(subscription_update) con la sub activa en Stripe NO escribe nada (no degrada a PAST_DUE)', async () => {
    const h = harness({ status: 'TRIAL' });
    await activeExplorer(h);
    h.mutate.mockClear();
    await h.paymentFailed('active', h.now + 1, 'subscription_update');
    expect(h.mutate).not.toHaveBeenCalled();
    expect(h.row.status).toBe(SubscriptionStatus.ACTIVE);
  });

  it('si Stripe SÍ marca la sub past_due por la factura del upgrade: PAST_DUE sin gracia (no es renovación)', async () => {
    const h = harness({ status: 'TRIAL' });
    await activeExplorer(h);
    await h.paymentFailed('past_due', h.now + 1, 'subscription_update');
    expect(h.row.status).toBe(SubscriptionStatus.PAST_DUE);
    expect(h.row.graceEndsAt).toBeNull();
  });
});

describe('Eventos antiguos no reactivan suscripciones canceladas', () => {
  it.each([true, false])('subscription.updated(active) antiguo tras cancelar (Redis listo=%s) → no muta', async (redisReady) => {
    const h = harness({ status: 'TRIAL' }, { redisReady });
    await startPaidActive(h, h.now - 500);
    await h.applySub('canceled', h.now);
    expect(h.row.status).toBe(SubscriptionStatus.CANCELED);
    h.mutate.mockClear();
    await h.applySub('active', h.now - 400); // snapshot viejo de la misma suscripción
    await h.applySub('past_due', h.now - 300);
    await h.paymentFailed('past_due', h.now - 300, 'subscription_cycle');
    expect(h.mutate).not.toHaveBeenCalled();
    expect(h.row.status).toBe(SubscriptionStatus.CANCELED);
    expect(h.row.qrEnabled).toBe(false);
  });

  it('una suscripción NUEVA (otro id) con reemplazo autorizado sí puede reemplazar a la cancelada', async () => {
    const h = harness({ status: 'TRIAL' });
    await startPaidActive(h, h.now - 500);
    await h.applySub('canceled', h.now);
    await h.service.applyStripeSubscription(
      { ...h.sub('active'), id: 'sub_NEW' } as any,
      { source: 'webhook', eventCreatedAt: h.now + 10, allowSubscriptionReplace: true, claimedBarId: BAR_A },
    );
    expect(h.row.status).toBe(SubscriptionStatus.ACTIVE);
    expect(h.row.stripeSubscriptionId).toBe('sub_NEW');
  });
});

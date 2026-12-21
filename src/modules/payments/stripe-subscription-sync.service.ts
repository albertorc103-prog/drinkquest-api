import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  BarSubscription,
  SubscriptionEventType,
  SubscriptionPlan,
  SubscriptionStatus,
} from '@prisma/client';
import Stripe from 'stripe';
import { RedisService } from '../../common/redis/redis.service';
import { resolveAppNow } from '../../common/time/app-clock.util';
import { PrismaService } from '../../database/prisma.service';
import { BarSubscriptionService } from '../subscriptions/bar-subscription.service';
import {
  normalizeSubscriptionPlan,
  promotionsEnabledForPlan,
} from '../subscriptions/subscription-plan.util';
import { isBarCommerciallyClosed } from './bar-commercial-state.util';
import {
  STRIPE_OWNERSHIP_DENIED_MESSAGE,
  StripeOwnershipError,
  resolveConsistentBarId,
  stripeMetadataValue,
  stripeRefId,
} from './stripe-ownership.util';
import { planForStripePriceId } from './stripe-plan.util';
import { BarTrialEligibilityService } from './bar-trial-eligibility.service';
import {
  commercialBenefitsDuringGrace,
  comparePlans,
  isGraceActive,
  resolveGraceDays,
  resolveSubscriptionPeriodEnd,
  shouldApplyPlanFromStripe,
  shouldStartGrace,
  stickyGraceWindow,
} from './stripe-commercial-policy.util';

const EVENT_WATERMARK_PREFIX = 'dq:stripe:evt:wm:v1:';
const EVENT_WATERMARK_TTL_SEC = 60 * 60 * 24 * 7;

/**
 * - `webhook`: evento firmado por Stripe; `claimedBarId` viene de la Checkout Session.
 * - `owner_sync`: BAR autenticado; `authorizedBarId` sale de PostgreSQL, nunca del cliente.
 * - `allowSubscriptionReplace`: solo checkout.session.completed / sync con session propia
 *   pueden sustituir `stripeSubscriptionId` local (SEC-7A-21 pin).
 * - `eventCreatedAt`: epoch seconds del Event Stripe (anti out-of-order misma sub).
 */
export type StripeSyncContext =
  | {
      source: 'webhook';
      claimedBarId?: string | null;
      allowSubscriptionReplace?: boolean;
      eventCreatedAt?: number;
    }
  | {
      source: 'owner_sync';
      authorizedBarId: string;
      allowSubscriptionReplace?: boolean;
      eventCreatedAt?: number;
    };

type OwnedSubscription = { barId: string; local: BarSubscription };

@Injectable()
export class StripeSubscriptionSyncService {
  private readonly logger = new Logger(StripeSubscriptionSyncService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly subscriptions: BarSubscriptionService,
    private readonly config: ConfigService,
    private readonly redis: RedisService,
    private readonly trialEligibility: BarTrialEligibilityService,
  ) {}

  async applyStripeSubscription(
    stripeSub: Stripe.Subscription,
    context: StripeSyncContext = { source: 'webhook' },
  ): Promise<void> {
    const owned = await this.resolveOwnedSubscription(stripeSub, context, 'throw');
    if (!owned) return;
    const { barId, local } = owned;

    if (await this.isStaleWebhookEvent(barId, stripeSub.id, context.eventCreatedAt)) {
      return;
    }

    // Cancelada = terminal en Stripe: un snapshot antiguo (updated/created) de la MISMA suscripción no la reactiva,
    // aunque el watermark de Redis no esté disponible. Una suscripción nueva (otro id) sí puede reemplazarla.
    if (
      context.source === 'webhook' &&
      local.status === SubscriptionStatus.CANCELED &&
      local.stripeSubscriptionId === stripeSub.id &&
      stripeSub.status !== 'canceled'
    ) {
      this.logger.warn(
        JSON.stringify({
          event: 'stripe_webhook_canceled_terminal_skip',
          barId,
          subscriptionId: stripeSub.id,
          eventStripeStatus: stripeSub.status,
        }),
      );
      return;
    }

    const priceId = stripeSub.items.data[0]?.price?.id;
    const planFromPrice = priceId ? planForStripePriceId(priceId, this.config) : null;
    // Si los Price ID de env no coinciden (test/live o typo), usar metadata del checkout.
    const planFromMeta = stripeSub.metadata?.plan
      ? normalizeSubscriptionPlan(stripeSub.metadata.plan)
      : null;
    const stripePlan = planFromPrice ?? planFromMeta ?? normalizeSubscriptionPlan(local.plan);
    const status = this.mapStripeStatus(stripeSub.status);
    const periodEnd =
      resolveSubscriptionPeriodEnd(stripeSub) ??
      (local.currentPeriodEnd ? new Date(local.currentPeriodEnd) : new Date());
    // TRIAL-05: trial_end Stripe es la fuente de vencimiento; no reiniciar con period end.
    const stripeTrialEnd =
      typeof stripeSub.trial_end === 'number' && stripeSub.trial_end > 0
        ? new Date(stripeSub.trial_end * 1000)
        : null;
    const canceledAt = stripeSub.canceled_at
      ? new Date(stripeSub.canceled_at * 1000)
      : null;

    const applyPlan = shouldApplyPlanFromStripe({
      pendingUpdate: stripeSub.pending_update,
      stripeStatus: stripeSub.status,
      localPendingPlanKind: local.pendingPlanKind,
    });
    const changeKind = comparePlans(local.plan, stripePlan);
    // DEC-02/05: conservar plan local ante upgrade pendiente/rechazado.
    const plan =
      applyPlan || changeKind !== 'upgrade'
        ? stripePlan
        : normalizeSubscriptionPlan(local.plan);

    const pendingCleared =
      applyPlan &&
      local.pendingPlan &&
      normalizeSubscriptionPlan(local.pendingPlan) === stripePlan;

    let accessAllowed =
      status === SubscriptionStatus.ACTIVE || status === SubscriptionStatus.TRIAL;
    let qrEnabled = accessAllowed;
    let promoEnabled = accessAllowed && promotionsEnabledForPlan(plan);
    let graceStartedAt: Date | null | undefined = local.graceStartedAt;
    let graceEndsAt: Date | null | undefined = local.graceEndsAt;

    const appNow = resolveAppNow();
    if (status === SubscriptionStatus.ACTIVE) {
      // Recuperación post-gracia / pago confirmado.
      graceStartedAt = null;
      graceEndsAt = null;
    } else if (status === SubscriptionStatus.PAST_DUE && isGraceActive(local.graceEndsAt, appNow)) {
      const benefits = commercialBenefitsDuringGrace(local.graceEndsAt, appNow);
      accessAllowed = benefits.withinGrace;
      qrEnabled = benefits.qrEnabled;
      promoEnabled = benefits.promoEnabled && promotionsEnabledForPlan(plan);
    }

    // DEF-05: reconciliación de Subscription Schedule sin borrar referencias activas.
    const hasScheduleField = Object.prototype.hasOwnProperty.call(stripeSub, 'schedule');
    const activeScheduleId = stripeRefId(
      (stripeSub as { schedule?: string | { id: string } | null }).schedule,
    );
    let schedulePatch: {
      stripeScheduleId?: string | null;
      pendingPlan?: null;
      pendingPlanEffectiveAt?: null;
      pendingPlanKind?: null;
    } = {};
    if (activeScheduleId) {
      schedulePatch = { stripeScheduleId: activeScheduleId };
    } else if (status === SubscriptionStatus.CANCELED) {
      schedulePatch = {
        stripeScheduleId: null,
        pendingPlan: null,
        pendingPlanEffectiveAt: null,
        pendingPlanKind: null,
      };
    } else if (pendingCleared) {
      schedulePatch = {
        stripeScheduleId: null,
        pendingPlan: null,
        pendingPlanEffectiveAt: null,
        pendingPlanKind: null,
      };
    } else if (
      hasScheduleField &&
      activeScheduleId === null &&
      local.stripeScheduleId &&
      local.pendingPlanKind === 'DOWNGRADE'
    ) {
      schedulePatch = {
        stripeScheduleId: null,
        pendingPlan: null,
        pendingPlanEffectiveAt: null,
        pendingPlanKind: null,
      };
    }

    const eventType = this.eventTypeForTransition(local.status, status);

    const applied = await this.mutateIfBarCommerciallyOpen(
      barId,
      context,
      local,
      {
        status,
        plan,
        currentPeriodEnd: periodEnd,
        canceledAt,
        cancelAtPeriodEnd: Boolean(stripeSub.cancel_at_period_end),
        stripeCustomerId: stripeRefId(stripeSub.customer),
        stripeSubscriptionId: stripeSub.id,
        qrEnabled,
        promoEnabled,
        trialEndsAt:
          status === SubscriptionStatus.TRIAL
            ? (stripeTrialEnd ?? local.trialEndsAt ?? periodEnd)
            : local.trialEndsAt,
        trialConsumedAt:
          status === SubscriptionStatus.TRIAL
            ? (local.trialConsumedAt ?? appNow)
            : local.trialConsumedAt,
        graceStartedAt: graceStartedAt ?? null,
        graceEndsAt: graceEndsAt ?? null,
        lastRenewalFailureAt:
          status === SubscriptionStatus.ACTIVE ? null : local.lastRenewalFailureAt,
        ...(pendingCleared
          ? {
              pendingPlan: null,
              pendingPlanEffectiveAt: null,
              pendingPlanKind: null,
            }
          : {}),
        ...schedulePatch,
        ...(!applyPlan && changeKind === 'upgrade'
          ? {
              pendingPlan: stripePlan,
              pendingPlanKind: 'UPGRADE',
              pendingPlanEffectiveAt: null,
            }
          : {}),
      },
      { eventType, statusChange: local.status !== status, payload: { stripeSubscriptionId: stripeSub.id } },
      `stripe:${stripeSub.status}`,
    );
    if (!applied) return;

    await this.rememberWebhookEvent(barId, stripeSub.id, context.eventCreatedAt);
  }

  /**
   * DEC-06: fallo de renovación → PAST_DUE + gracia sticky de N días (default 7).
   * No reinicia por duplicados. Beneficios comerciales se mantienen hasta graceEndsAt (reloj app).
   */
  async markPastDue(
    stripeSub: Stripe.Subscription,
    eventCreatedAt?: number,
    billingReason?: string | null,
  ): Promise<void> {
    const context: StripeSyncContext = { source: 'webhook', eventCreatedAt };
    const owned = await this.resolveOwnedSubscription(stripeSub, context, 'skip');
    if (!owned) return;
    const { barId, local } = owned;

    if (await this.isStaleWebhookEvent(barId, stripeSub.id, eventCreatedAt)) {
      return;
    }

    // Una suscripción cancelada es terminal: un invoice.payment_failed tardío/antiguo no la reactiva.
    if (
      local.status === SubscriptionStatus.CANCELED &&
      local.stripeSubscriptionId === stripeSub.id
    ) {
      this.logger.warn(
        JSON.stringify({
          event: 'stripe_payment_failed_ignored_canceled',
          barId,
          subscriptionId: stripeSub.id,
        }),
      );
      return;
    }

    // E.9.19.1: el estado ACTUAL de Stripe manda. Si la suscripción sigue activa/trial (p. ej. upgrade rechazado con
    // pending_if_incomplete: el periodo pagado y el plan anterior siguen vigentes) o ya está cancelada, un
    // invoice.payment_failed NO suspende ni degrada el acceso. Solo `past_due`/`incomplete`/`unpaid`… pasan a PAST_DUE.
    if (
      stripeSub.status === 'active' ||
      stripeSub.status === 'trialing' ||
      stripeSub.status === 'canceled'
    ) {
      this.logger.log(
        JSON.stringify({
          event: 'stripe_payment_failed_no_state_change',
          barId,
          subscriptionId: stripeSub.id,
          stripeStatus: stripeSub.status,
          billingReason: billingReason ?? null,
        }),
      );
      return;
    }

    const appNow = resolveAppNow();
    const failureAt =
      eventCreatedAt != null && Number.isFinite(eventCreatedAt)
        ? new Date(eventCreatedAt * 1000)
        : appNow;
    const graceDays = resolveGraceDays(
      this.config.get<string>('BAR_GRACE_DAYS') ??
        String(this.config.get<number>('subscription.barGraceDays') ?? 7),
    );

    // R1: si un customer.subscription.updated(past_due) ya dejó el local en PAST_DUE sin ventana, la evidencia de
    // periodo pagado previo (estado ACTIVE aplicado desde Stripe) decide si esta es una renovación fallida.
    const needsPaidEvidence =
      local.status === SubscriptionStatus.PAST_DUE && !local.graceEndsAt;
    const startGrace = shouldStartGrace({
      previousLocalStatus: local.status,
      billingReason,
      hasPriorPaidPeriod: needsPaidEvidence ? await this.hasPriorPaidPeriod(local.id) : null,
    });

    let graceStartedAt = local.graceStartedAt;
    let graceEndsAt = local.graceEndsAt;
    let qrEnabled = false;
    let promoEnabled = false;

    if (startGrace || (local.graceEndsAt && local.status === SubscriptionStatus.PAST_DUE)) {
      const window = stickyGraceWindow(
        graceStartedAt,
        graceEndsAt,
        failureAt,
        graceDays,
      );
      graceStartedAt = window.startedAt;
      graceEndsAt = window.endsAt;
      const benefits = commercialBenefitsDuringGrace(graceEndsAt, appNow);
      qrEnabled = benefits.qrEnabled;
      promoEnabled = benefits.promoEnabled && promotionsEnabledForPlan(local.plan);
    }

    const applied = await this.mutateIfBarCommerciallyOpen(
      barId,
      context,
      local,
      {
        status: SubscriptionStatus.PAST_DUE,
        stripeSubscriptionId: stripeSub.id,
        qrEnabled,
        promoEnabled,
        graceStartedAt: graceStartedAt ?? null,
        graceEndsAt: graceEndsAt ?? null,
        lastRenewalFailureAt: local.lastRenewalFailureAt ?? failureAt,
      },
      { eventType: SubscriptionEventType.STATUS_CHANGED, statusChange: true },
      'invoice.payment_failed',
    );
    if (!applied) return;

    await this.rememberWebhookEvent(barId, stripeSub.id, eventCreatedAt);
  }

  /**
   * ¿Hubo un periodo realmente pagado? = existe una transición a ACTIVE aplicada desde Stripe para esta suscripción.
   * El trial (incluida su factura de importe cero) mantiene el estado local en TRIAL, por lo que no cuenta.
   * `null` si no se puede determinar (error de lectura): nunca se asume pagado.
   */
  private async hasPriorPaidPeriod(subscriptionRowId: string): Promise<boolean | null> {
    try {
      const row = await this.prisma.barSubscriptionEvent.findFirst({
        where: {
          subscriptionId: subscriptionRowId,
          actorSource: 'stripe',
          newStatus: SubscriptionStatus.ACTIVE,
        },
        select: { id: true },
      });
      return row != null;
    } catch {
      return null;
    }
  }

  /** Cancela pending upgrade local tras pending_update_expired (DEC-05). */
  async clearPendingUpgrade(
    stripeSub: Stripe.Subscription,
    eventCreatedAt?: number,
  ): Promise<void> {
    const context: StripeSyncContext = { source: 'webhook', eventCreatedAt };
    const owned = await this.resolveOwnedSubscription(stripeSub, context, 'skip');
    if (!owned) return;
    const { barId, local } = owned;
    if (local.pendingPlanKind !== 'UPGRADE') return;

    await this.mutateIfBarCommerciallyOpen(
      barId,
      context,
      local,
      {
        pendingPlan: null,
        pendingPlanEffectiveAt: null,
        pendingPlanKind: null,
      },
      { eventType: SubscriptionEventType.STATUS_CHANGED, statusChange: false },
      'pending_update_expired',
    );
  }

  /**
   * SEC-7A-22: FOR UPDATE del BAR + reevaluación de cierre **después** del bloqueo.
   * Cierre definitivo ≠ suspensión temporal (`isActive` solo).
   * Mutación en la misma TX; side-effects (notify) solo post-commit.
   */
  private async mutateIfBarCommerciallyOpen(
    barId: string,
    context: StripeSyncContext,
    local: BarSubscription,
    data: {
      status?: SubscriptionStatus;
      plan?: SubscriptionPlan;
      currentPeriodEnd?: Date;
      canceledAt?: Date | null;
      cancelAtPeriodEnd?: boolean;
      pendingPlan?: SubscriptionPlan | null;
      pendingPlanEffectiveAt?: Date | null;
      pendingPlanKind?: string | null;
      stripeScheduleId?: string | null;
      graceStartedAt?: Date | null;
      graceEndsAt?: Date | null;
      lastRenewalFailureAt?: Date | null;
      stripeCustomerId?: string | null;
      stripeSubscriptionId?: string | null;
      qrEnabled?: boolean;
      promoEnabled?: boolean;
      trialEndsAt?: Date | null;
      trialConsumedAt?: Date | null;
    },
    event: {
      eventType: SubscriptionEventType;
      statusChange?: boolean;
      payload?: { stripeSubscriptionId: string };
    },
    reason: string,
  ): Promise<boolean> {
    type TxOutcome =
      | { kind: 'closed' }
      | { kind: 'applied'; updated: BarSubscription };

    const outcome = await this.prisma.$transaction(async (tx): Promise<TxOutcome> => {
      // Coordina con hard-delete BAR (UPDATE del row); sin advisory de user → sin deadlock cruzado.
      // `bars.id` es uuid: Prisma envía el parámetro como text → cast explícito (E.9.18.3, 42883).
      await tx.$executeRaw`SELECT id FROM bars WHERE id = ${barId}::uuid FOR UPDATE`;
      const bar = await tx.bar.findUnique({
        where: { id: barId },
        select: { deletedAt: true, isActive: true, ownerUserId: true },
      });

      // Reevaluación post-lock (anti-TOCTOU con eliminación concurrente).
      if (isBarCommerciallyClosed(bar)) {
        this.logger.warn(
          JSON.stringify({
            event: 'stripe_closed_bar_skip',
            source: context.source,
            barId,
            reason: 'bar_commercially_closed',
            hasDeletedAt: bar?.deletedAt != null,
            hasOwner: Boolean(bar?.ownerUserId),
            // Observación financiera sin mutar entitlements (refs locales intactas).
            observedStripeStatus: data.status ?? null,
          }),
        );
        return { kind: 'closed' };
      }

      const updated = await this.subscriptions.mutate(
        barId,
        data,
        { actorSource: 'stripe', reason },
        event,
        local,
        tx,
      );
      return { kind: 'applied', updated };
    });

    if (outcome.kind === 'closed') {
      if (context.source === 'owner_sync') {
        throw new ForbiddenException(STRIPE_OWNERSHIP_DENIED_MESSAGE);
      }
      // webhook: 200 sin escritura → sin reintentos innecesarios
      return false;
    }

    // Post-commit only: no puede reabrir BAR ni mutar fuera de la TX comercial.
    await this.subscriptions.notifyAfterPersisted(barId, local, outcome.updated);

    // Consumo definitivo de elegibilidad tras trial Stripe confirmado (idempotente).
    if (data.status === SubscriptionStatus.TRIAL) {
      try {
        const bar = await this.prisma.bar.findUnique({
          where: { id: barId },
          select: { googlePlaceId: true },
        });
        await this.trialEligibility.markConsumed({
          barId,
          googlePlaceId: bar?.googlePlaceId,
        });
      } catch (err) {
        this.logger.warn(
          JSON.stringify({
            event: 'stripe_trial_eligibility_consume_failed',
            barId,
            error: err instanceof Error ? err.message : 'unknown',
          }),
        );
      }
    }
    return true;
  }

  /** Descarta webhooks más viejos que el último aplicado para la misma sub. */
  private async isStaleWebhookEvent(
    barId: string,
    subscriptionId: string,
    eventCreatedAt?: number,
  ): Promise<boolean> {
    if (eventCreatedAt == null || !Number.isFinite(eventCreatedAt)) return false;
    const key = `${EVENT_WATERMARK_PREFIX}${barId}:${subscriptionId}`;
    try {
      const client = this.redis.client as { status?: string; get: (k: string) => Promise<string | null> };
      if (client.status && client.status !== 'ready') return false;
      const raw = await client.get(key);
      if (!raw) return false;
      const last = Number.parseInt(raw, 10);
      if (!Number.isFinite(last)) return false;
      if (eventCreatedAt < last) {
        this.logger.warn(
          JSON.stringify({
            event: 'stripe_webhook_stale_skipped',
            barId,
            subscriptionId,
            eventCreatedAt,
            lastApplied: last,
          }),
        );
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  private async rememberWebhookEvent(
    barId: string,
    subscriptionId: string,
    eventCreatedAt?: number,
  ): Promise<void> {
    if (eventCreatedAt == null || !Number.isFinite(eventCreatedAt)) return;
    const key = `${EVENT_WATERMARK_PREFIX}${barId}:${subscriptionId}`;
    try {
      const client = this.redis.client as {
        status?: string;
        set: (k: string, v: string, ...rest: unknown[]) => Promise<unknown>;
      };
      if (client.status && client.status !== 'ready') return;
      await client.set(key, String(eventCreatedAt), 'EX', EVENT_WATERMARK_TTL_SEC);
    } catch {
      // sin watermark no bloquea el flujo
    }
  }

  /**
   * Resuelve el bar dueño de la suscripción Stripe usando solo lecturas.
   * Reglas: referencias presentes (metadata, contexto, customer y subscription vinculados
   * en PostgreSQL) deben coincidir; el barId del contexto por sí solo no basta; el customer
   * debe coincidir con el vinculado localmente. Si algo falla, no se escribe nada.
   */
  private async resolveOwnedSubscription(
    stripeSub: Stripe.Subscription,
    context: StripeSyncContext,
    onMissingLocal: 'throw' | 'skip',
  ): Promise<OwnedSubscription | null> {
    const customerId = stripeRefId(stripeSub.customer);
    try {
      const metadataBarId = stripeMetadataValue(stripeSub.metadata, 'barId');
      const contextBarId =
        context.source === 'owner_sync'
          ? context.authorizedBarId
          : context.claimedBarId?.trim() || null;
      const [linkedByCustomer, linkedBySubscription] = await Promise.all([
        this.findBarIdByStripeCustomer(customerId),
        this.findBarIdByStripeSubscription(stripeSub.id),
      ]);

      const barId = resolveConsistentBarId(
        [metadataBarId, contextBarId, linkedByCustomer, linkedBySubscription],
        'subscription_bar_mismatch',
      );
      if (!barId) {
        this.logger.warn(
          JSON.stringify({
            event: 'stripe_subscription_orphan',
            subscriptionId: stripeSub.id,
            customerId,
          }),
        );
        return null;
      }

      const verifiable =
        metadataBarId === barId || linkedByCustomer === barId || linkedBySubscription === barId;
      if (!verifiable || !customerId) {
        throw new StripeOwnershipError('subscription_unverifiable');
      }

      const local = await this.prisma.barSubscription.findUnique({ where: { barId } });
      if (!local) {
        if (onMissingLocal === 'skip') return null;
        throw new NotFoundException(`Suscripción local no encontrada para bar ${barId}`);
      }
      if (local.stripeCustomerId && local.stripeCustomerId !== customerId) {
        throw new StripeOwnershipError('subscription_customer_mismatch');
      }

      // SEC-7A-21: anclar eventos a la suscripción local vigente.
      // Evita que sub antigua (mismo customer) sobrescriba plan/estado tras un cambio.
      if (
        local.stripeSubscriptionId &&
        local.stripeSubscriptionId !== stripeSub.id &&
        !context.allowSubscriptionReplace
      ) {
        this.logger.warn(
          JSON.stringify({
            event: 'stripe_subscription_pin_skip',
            source: context.source,
            barId,
            localSubscriptionId: local.stripeSubscriptionId,
            eventSubscriptionId: stripeSub.id,
          }),
        );
        return null;
      }

      return { barId, local };
    } catch (err) {
      if (!(err instanceof StripeOwnershipError)) throw err;
      this.logger.warn(
        JSON.stringify({
          event: 'stripe_ownership_rejected',
          source: context.source,
          reason: err.reason,
          subscriptionId: stripeSub.id,
          authorizedBarId: context.source === 'owner_sync' ? context.authorizedBarId : null,
        }),
      );
      if (context.source === 'owner_sync') {
        throw new ForbiddenException(STRIPE_OWNERSHIP_DENIED_MESSAGE);
      }
      return null;
    }
  }

  private async findBarIdByStripeCustomer(customerId: string | null): Promise<string | null> {
    if (!customerId) return null;
    const row = await this.prisma.barSubscription.findFirst({
      where: { stripeCustomerId: customerId },
      select: { barId: true },
    });
    return row?.barId ?? null;
  }

  private async findBarIdByStripeSubscription(subscriptionId: string): Promise<string | null> {
    if (!subscriptionId?.trim()) return null;
    const row = await this.prisma.barSubscription.findFirst({
      where: { stripeSubscriptionId: subscriptionId },
      select: { barId: true },
    });
    return row?.barId ?? null;
  }

  private mapStripeStatus(raw: Stripe.Subscription.Status): SubscriptionStatus {
    switch (raw) {
      case 'active':
        return SubscriptionStatus.ACTIVE;
      case 'trialing':
        return SubscriptionStatus.TRIAL;
      case 'past_due':
        return SubscriptionStatus.PAST_DUE;
      case 'canceled':
        return SubscriptionStatus.CANCELED;
      case 'unpaid':
      case 'paused':
      case 'incomplete_expired':
        return SubscriptionStatus.SUSPENDED;
      case 'incomplete':
      default:
        return SubscriptionStatus.PAST_DUE;
    }
  }

  private eventTypeForTransition(
    previous: SubscriptionStatus,
    next: SubscriptionStatus,
  ): SubscriptionEventType {
    if (next === SubscriptionStatus.ACTIVE && previous !== SubscriptionStatus.ACTIVE) {
      return SubscriptionEventType.ACTIVATED;
    }
    if (next === SubscriptionStatus.SUSPENDED) {
      return SubscriptionEventType.SUSPENDED;
    }
    if (next === SubscriptionStatus.ACTIVE && previous === SubscriptionStatus.SUSPENDED) {
      return SubscriptionEventType.REACTIVATED;
    }
    return SubscriptionEventType.STATUS_CHANGED;
  }
}

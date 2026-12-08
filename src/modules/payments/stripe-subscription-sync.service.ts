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

    const priceId = stripeSub.items.data[0]?.price?.id;
    const planFromPrice = priceId ? planForStripePriceId(priceId, this.config) : null;
    // Si los Price ID de env no coinciden (test/live o typo), usar metadata del checkout.
    const planFromMeta = stripeSub.metadata?.plan
      ? normalizeSubscriptionPlan(stripeSub.metadata.plan)
      : null;
    const plan = planFromPrice ?? planFromMeta ?? normalizeSubscriptionPlan(local.plan);
    const status = this.mapStripeStatus(stripeSub.status);
    const currentPeriodEnd = new Date(stripeSub.current_period_end * 1000);
    const canceledAt = stripeSub.canceled_at
      ? new Date(stripeSub.canceled_at * 1000)
      : null;
    const accessAllowed = status === SubscriptionStatus.ACTIVE || status === SubscriptionStatus.TRIAL;

    const eventType = this.eventTypeForTransition(local.status, status);

    const applied = await this.mutateIfBarCommerciallyOpen(
      barId,
      context,
      local,
      {
        status,
        plan,
        currentPeriodEnd,
        canceledAt,
        stripeCustomerId: stripeRefId(stripeSub.customer),
        stripeSubscriptionId: stripeSub.id,
        qrEnabled: accessAllowed,
        promoEnabled: accessAllowed && promotionsEnabledForPlan(plan),
        trialEndsAt:
          status === SubscriptionStatus.TRIAL ? currentPeriodEnd : local.trialEndsAt,
      },
      { eventType, statusChange: local.status !== status, payload: { stripeSubscriptionId: stripeSub.id } },
      `stripe:${stripeSub.status}`,
    );
    if (!applied) return;

    await this.rememberWebhookEvent(barId, stripeSub.id, context.eventCreatedAt);
  }

  async markPastDue(
    stripeSub: Stripe.Subscription,
    eventCreatedAt?: number,
  ): Promise<void> {
    const context: StripeSyncContext = { source: 'webhook', eventCreatedAt };
    const owned = await this.resolveOwnedSubscription(stripeSub, context, 'skip');
    if (!owned) return;
    const { barId, local } = owned;

    if (await this.isStaleWebhookEvent(barId, stripeSub.id, eventCreatedAt)) {
      return;
    }

    const applied = await this.mutateIfBarCommerciallyOpen(
      barId,
      context,
      local,
      {
        status: SubscriptionStatus.PAST_DUE,
        stripeSubscriptionId: stripeSub.id,
        qrEnabled: false,
        promoEnabled: false,
      },
      { eventType: SubscriptionEventType.STATUS_CHANGED, statusChange: true },
      'invoice.payment_failed',
    );
    if (!applied) return;

    await this.rememberWebhookEvent(barId, stripeSub.id, eventCreatedAt);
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
      stripeCustomerId?: string | null;
      stripeSubscriptionId?: string | null;
      qrEnabled?: boolean;
      promoEnabled?: boolean;
      trialEndsAt?: Date | null;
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
      await tx.$executeRaw`SELECT id FROM bars WHERE id = ${barId} FOR UPDATE`;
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

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import type Stripe from 'stripe';
import { sanitizeErrorForLog } from '../../common/logging/log-sanitize.util';
import { RedisService } from '../../common/redis/redis.service';
import { PrismaService } from '../../database/prisma.service';
import { BarAccessStateService } from '../subscriptions/bar-access-state.service';
import { normalizeSubscriptionPlan } from '../subscriptions/subscription-plan.util';
import {
  CheckoutSessionOwnerContext,
  STRIPE_OWNERSHIP_DENIED_MESSAGE,
  StripeOwnershipError,
  StripeOwnershipFailureReason,
  assertCheckoutSessionOwnership,
  normalizeCheckoutSessionId,
  stripeMetadataValue,
  stripeRefId,
} from './stripe-ownership.util';
import { stripePriceIdForPlan } from './stripe-plan.util';
import { StripeService } from './stripe.service';
import { StripeSubscriptionSyncService } from './stripe-subscription-sync.service';

/** Estados en los que es seguro actualizar el price in-place (sin nueva Subscription). */
const UPDATABLE_STRIPE_STATUSES = new Set<Stripe.Subscription.Status>([
  'active',
  'trialing',
  'past_due',
  'incomplete',
]);

const CHECKOUT_LOCK_PREFIX = 'dq:stripe:co:lock:v1:';
const CHECKOUT_LOCK_TTL_MS = 20_000;
const RELEASE_LOCK_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

@Injectable()
export class BarStripeCheckoutService {
  private readonly logger = new Logger(BarStripeCheckoutService.name);
  /** Serializa checkouts/cambios de plan por bar dentro del proceso. */
  private readonly barCheckoutGates = new Map<string, Promise<unknown>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: StripeService,
    private readonly config: ConfigService,
    private readonly sync: StripeSubscriptionSyncService,
    private readonly accessState: BarAccessStateService,
    private readonly redis: RedisService,
  ) {}

  async createCheckoutSession(ownerUserId: string, planInput: string) {
    const stripe = this.stripe.requireClient();
    const bar = await this.prisma.bar.findFirst({
      where: { ownerUserId, deletedAt: null },
    });
    if (!bar) throw new NotFoundException('Bar no encontrado');

    return this.withBarCheckoutGate(bar.id, async () => {
      const plan = normalizeSubscriptionPlan(planInput);
      const priceId = stripePriceIdForPlan(plan, this.config);

      const subscription = await this.prisma.barSubscription.findUnique({
        where: { barId: bar.id },
      });
      if (!subscription) {
        throw new BadRequestException('Este local no tiene suscripción registrada.');
      }

      let customerId = subscription.stripeCustomerId;
      if (!customerId) {
        const owner = await this.prisma.user.findUnique({
          where: { id: ownerUserId },
          select: { email: true, displayName: true },
        });
        const customer = await stripe.customers.create({
          email: owner?.email ?? undefined,
          name: bar.businessName || owner?.displayName || 'Bar DrinkQuest',
          metadata: { barId: bar.id, ownerUserId },
        });
        customerId = customer.id;
        await this.prisma.barSubscription.update({
          where: { barId: bar.id },
          data: { stripeCustomerId: customerId },
        });
      }

      // Adoptar sub Stripe ya existente (carrera 1ª contratación / checkout pendiente).
      let localSubscriptionId = subscription.stripeSubscriptionId;
      if (!localSubscriptionId) {
        localSubscriptionId = await this.findAdoptableSubscriptionId(
          stripe,
          bar.id,
          customerId,
        );
        if (localSubscriptionId) {
          await this.prisma.barSubscription.update({
            where: { barId: bar.id },
            data: { stripeSubscriptionId: localSubscriptionId, stripeCustomerId: customerId },
          });
        }
      }

      // SEC-7A-21: sub actualizable → update in-place (conserva subscriptionId).
      if (localSubscriptionId) {
        const updated = await this.tryUpdateExistingSubscription({
          stripe,
          barId: bar.id,
          customerId,
          localSubscriptionId,
          plan,
          priceId,
        });
        if (updated) {
          // Android 2.0.6: sessionId es String no-null en BarCheckoutSessionDto.
          return {
            checkoutUrl: this.planChangeReturnUrl(),
            sessionId: '',
            plan,
          };
        }
      }

      const session = await stripe.checkout.sessions.create({
        mode: 'subscription',
        customer: customerId,
        line_items: [{ price: priceId, quantity: 1 }],
        success_url: this.stripe.checkoutSuccessUrl(),
        cancel_url: this.stripe.checkoutCancelUrl(),
        client_reference_id: bar.id,
        metadata: {
          barId: bar.id,
          plan,
          ownerUserId,
        },
        subscription_data: {
          metadata: {
            barId: bar.id,
            plan,
          },
        },
        allow_promotion_codes: true,
        billing_address_collection: 'auto',
        locale: 'es',
      });

      if (!session.url) {
        throw new BadRequestException('Stripe no devolvió URL de checkout.');
      }

      return {
        checkoutUrl: session.url,
        sessionId: session.id,
        plan,
      };
    });
  }

  /**
   * Sincroniza la suscripción local con Stripe (por si el webhook aún no llegó).
   * Útil justo después del deep link de checkout exitoso.
   */
  async syncSubscriptionFromStripe(ownerUserId: string, checkoutSessionId?: string | null) {
    const stripe = this.stripe.requireClient();
    const bar = await this.prisma.bar.findFirst({
      where: { ownerUserId, deletedAt: null },
    });
    if (!bar) throw new NotFoundException('Bar no encontrado');

    const local = await this.prisma.barSubscription.findUnique({
      where: { barId: bar.id },
    });
    if (!local) {
      throw new BadRequestException('Este local no tiene suscripción registrada.');
    }

    let stripeSubId = local.stripeSubscriptionId ?? undefined;
    let sessionCustomerId: string | null = null;
    let allowSubscriptionReplace = false;

    const sessionId = normalizeCheckoutSessionId(checkoutSessionId);
    if (checkoutSessionId != null && checkoutSessionId !== '' && !sessionId) {
      this.logger.warn(
        JSON.stringify({ event: 'stripe_sync_session_id_ignored', barId: bar.id }),
      );
    }

    if (sessionId) {
      let session: Stripe.Checkout.Session | null = null;
      try {
        session = await stripe.checkout.sessions.retrieve(sessionId);
      } catch (err) {
        this.logger.warn(
          JSON.stringify({
            event: 'stripe_sync_session_unreadable',
            barId: bar.id,
            error: sanitizeErrorForLog(err).message,
          }),
        );
      }
      if (session) {
        this.assertSessionOwnedBy(session, {
          barId: bar.id,
          ownerUserId,
          stripeCustomerId: local.stripeCustomerId,
        });
        sessionCustomerId = stripeRefId(session.customer);
        const sessionSubId = stripeRefId(session.subscription);
        if (sessionSubId) {
          stripeSubId = sessionSubId;
          allowSubscriptionReplace = true;
        }
      }
    }

    // Sin sessionId: pin local (no listar “cualquier active” si ya hay id).
    if (!stripeSubId && local.stripeCustomerId && !local.stripeSubscriptionId) {
      stripeSubId =
        (await this.findAdoptableSubscriptionId(stripe, bar.id, local.stripeCustomerId)) ??
        undefined;
    }

    if (stripeSubId) {
      const sub = await stripe.subscriptions.retrieve(stripeSubId);
      if (sessionCustomerId && stripeRefId(sub.customer) !== sessionCustomerId) {
        this.rejectOwnership(bar.id, 'subscription_session_mismatch');
      }
      await this.sync.applyStripeSubscription(sub, {
        source: 'owner_sync',
        authorizedBarId: bar.id,
        allowSubscriptionReplace,
      });
    } else {
      this.logger.warn(
        JSON.stringify({
          event: 'stripe_sync_no_subscription',
          barId: bar.id,
          checkoutSessionId: checkoutSessionId ?? null,
        }),
      );
    }

    return this.accessState.getStateForOwner(ownerUserId);
  }

  /**
   * Detecta subs adoptables / duplicados preexistentes (solo lectura + log; no cancela).
   */
  private async findAdoptableSubscriptionId(
    stripe: Stripe,
    barId: string,
    customerId: string,
  ): Promise<string | null> {
    let listed: Stripe.ApiList<Stripe.Subscription>;
    try {
      listed = await stripe.subscriptions.list({
        customer: customerId,
        status: 'all',
        limit: 20,
      });
    } catch (err) {
      this.logger.warn(
        JSON.stringify({
          event: 'stripe_list_subscriptions_failed',
          barId,
          error: sanitizeErrorForLog(err).message,
        }),
      );
      return null;
    }

    const adoptable = listed.data.filter((s) => UPDATABLE_STRIPE_STATUSES.has(s.status));
    const live = adoptable.filter(
      (s) => s.status === 'active' || s.status === 'trialing' || s.status === 'past_due',
    );
    if (live.length > 1) {
      this.logger.warn(
        JSON.stringify({
          event: 'stripe_duplicate_subscriptions_detected',
          barId,
          count: live.length,
          // Solo ids; sin PII.
          subscriptionIds: live.map((s) => s.id).slice(0, 5),
        }),
      );
    }
    if (adoptable.length === 0) return null;
    // Preferir active/trialing/past_due; luego incomplete (checkout pendiente).
    const preferred =
      adoptable.find((s) => s.status === 'active' || s.status === 'trialing') ??
      adoptable.find((s) => s.status === 'past_due') ??
      adoptable.find((s) => s.status === 'incomplete') ??
      adoptable[0];
    return preferred.id;
  }

  /**
   * Actualiza price/metadata de la Subscription existente tras validar titularidad.
   * Sustituye el ítem existente (`items: [{ id, price }]`) — no agrega línea nueva.
   * No setea proration_behavior / payment_behavior / billing_cycle_anchor (default cuenta).
   * @returns true si se actualizó o ya estaba en el price; false → Checkout nuevo.
   */
  private async tryUpdateExistingSubscription(args: {
    stripe: Stripe;
    barId: string;
    customerId: string;
    localSubscriptionId: string;
    plan: string;
    priceId: string;
  }): Promise<boolean> {
    const { stripe, barId, customerId, localSubscriptionId, plan, priceId } = args;

    let existing: Stripe.Subscription;
    try {
      existing = await stripe.subscriptions.retrieve(localSubscriptionId);
    } catch (err) {
      this.logger.warn(
        JSON.stringify({
          event: 'stripe_plan_change_retrieve_failed',
          barId,
          error: sanitizeErrorForLog(err).message,
        }),
      );
      return false;
    }

    const existingCustomer = stripeRefId(existing.customer);
    if (!existingCustomer || existingCustomer !== customerId) {
      this.rejectOwnership(barId, 'subscription_customer_mismatch');
    }
    const metaBar = stripeMetadataValue(existing.metadata, 'barId');
    if (metaBar && metaBar !== barId) {
      this.rejectOwnership(barId, 'subscription_bar_mismatch');
    }

    if (!UPDATABLE_STRIPE_STATUSES.has(existing.status)) {
      this.logger.warn(
        JSON.stringify({
          event: 'stripe_plan_change_fallback_checkout',
          barId,
          stripeStatus: existing.status,
        }),
      );
      return false;
    }

    const itemId = existing.items?.data?.[0]?.id;
    const currentPriceId = existing.items?.data?.[0]?.price?.id;
    if (!itemId) {
      throw new BadRequestException('La suscripción Stripe no tiene ítems actualizables.');
    }

    let updated = existing;
    if (currentPriceId !== priceId) {
      try {
        updated = await stripe.subscriptions.update(
          localSubscriptionId,
          {
            items: [{ id: itemId, price: priceId }],
            metadata: {
              ...(existing.metadata ?? {}),
              barId,
              plan,
            },
            // Intencionalmente omitidos: proration_behavior, payment_behavior,
            // billing_cycle_anchor → defaults de la cuenta Stripe (pueden generar
            // cargos/prorrateos; no equivale a “sin cobro”).
          },
          {
            idempotencyKey: `dq-plan:${barId}:${localSubscriptionId}:${priceId}`,
          },
        );
      } catch (err) {
        this.logger.warn(
          JSON.stringify({
            event: 'stripe_plan_change_update_failed',
            barId,
            error: sanitizeErrorForLog(err).message,
          }),
        );
        throw new ConflictException(
          'No se pudo actualizar el plan en Stripe. Reintenta en unos segundos.',
        );
      }
    } else {
      // Mismo price: idempotente; solo refresca metadata/plan local.
      try {
        updated = await stripe.subscriptions.update(
          localSubscriptionId,
          {
            metadata: {
              ...(existing.metadata ?? {}),
              barId,
              plan,
            },
          },
          {
            idempotencyKey: `dq-plan-meta:${barId}:${localSubscriptionId}:${priceId}`,
          },
        );
      } catch {
        updated = existing;
      }
    }

    try {
      await this.sync.applyStripeSubscription(updated, {
        source: 'owner_sync',
        authorizedBarId: barId,
      });
    } catch (err) {
      // Stripe ya mutó; el cliente puede re-sync. No crear Checkout duplicado.
      this.logger.warn(
        JSON.stringify({
          event: 'stripe_plan_change_pg_sync_failed',
          barId,
          error: sanitizeErrorForLog(err).message,
        }),
      );
      throw new ConflictException(
        'Plan actualizado en Stripe; sincronización local pendiente. Reintenta sync.',
      );
    }

    this.logger.log(
      JSON.stringify({
        event: 'stripe_plan_change_updated_in_place',
        barId,
        plan,
        subscriptionId: localSubscriptionId,
      }),
    );
    return true;
  }

  /** Deep link de retorno compatible con Android (abre sync sin session_id). */
  private planChangeReturnUrl(): string {
    const configured = this.stripe.checkoutSuccessUrl();
    return configured
      .replace(/[?&]session_id=\{CHECKOUT_SESSION_ID\}/i, '')
      .replace(/\{CHECKOUT_SESSION_ID\}/gi, '')
      .replace(/\?$/, '');
  }

  private withBarCheckoutGate<T>(barId: string, fn: () => Promise<T>): Promise<T> {
    // Encadenar de forma síncrona para que dos awaits concurrentes no lean el mismo prev.
    const previous = this.barCheckoutGates.get(barId) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(async () => {
      const redisLock = await this.acquireDistributedLock(barId);
      try {
        return await fn();
      } finally {
        await this.releaseDistributedLock(barId, redisLock);
      }
    });
    this.barCheckoutGates.set(
      barId,
      current.then(
        () => undefined,
        () => undefined,
      ),
    );
    return current;
  }

  /**
   * Lock Redis multi-instancia. Si Redis no está ready → solo gate local.
   * Si el lock está ocupado → Conflict (evita doble Checkout).
   */
  private async acquireDistributedLock(
    barId: string,
  ): Promise<{ token: string } | 'skipped' | never> {
    const client = this.redis.client as {
      status?: string;
      set: (...args: unknown[]) => Promise<string | null>;
    };
    if (client?.status && client.status !== 'ready') {
      return 'skipped';
    }
    const token = randomUUID();
    const key = `${CHECKOUT_LOCK_PREFIX}${barId}`;
    try {
      const ok = await client.set(key, token, 'PX', CHECKOUT_LOCK_TTL_MS, 'NX');
      if (ok !== 'OK') {
        throw new ConflictException(
          'Ya hay un cambio de plan en curso. Reintenta en unos segundos.',
        );
      }
      return { token };
    } catch (err) {
      if (err instanceof ConflictException) throw err;
      this.logger.warn(
        JSON.stringify({
          event: 'stripe_checkout_lock_redis_unavailable',
          barId,
          error: sanitizeErrorForLog(err).message,
        }),
      );
      return 'skipped';
    }
  }

  private async releaseDistributedLock(
    barId: string,
    lock: { token: string } | 'skipped',
  ): Promise<void> {
    if (lock === 'skipped') return;
    const key = `${CHECKOUT_LOCK_PREFIX}${barId}`;
    try {
      await this.redis.client.eval(RELEASE_LOCK_LUA, 1, key, lock.token);
    } catch {
      // TTL libera; no bloquear respuesta.
    }
  }

  private assertSessionOwnedBy(
    session: Stripe.Checkout.Session,
    expected: CheckoutSessionOwnerContext,
  ): void {
    try {
      assertCheckoutSessionOwnership(session, expected);
    } catch (err) {
      if (err instanceof StripeOwnershipError) this.rejectOwnership(expected.barId, err.reason);
      throw err;
    }
  }

  private rejectOwnership(barId: string, reason: StripeOwnershipFailureReason): never {
    this.logger.warn(
      JSON.stringify({ event: 'stripe_ownership_rejected', source: 'owner_sync', reason, barId }),
    );
    throw new ForbiddenException(STRIPE_OWNERSHIP_DENIED_MESSAGE);
  }

  /** Evita que un usuario BAR pague por otro local (defensa en profundidad). */
  assertOwner(ownerUserId: string, barId: string) {
    return this.prisma.bar
      .findFirst({
        where: { id: barId, ownerUserId, deletedAt: null },
        select: { id: true },
      })
      .then((row) => {
        if (!row) throw new ForbiddenException('Sin permisos sobre este local.');
      });
  }
}

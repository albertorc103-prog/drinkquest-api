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
import { SubscriptionPlan } from '@prisma/client';
import type Stripe from 'stripe';
import { sanitizeErrorForLog } from '../../common/logging/log-sanitize.util';
import { RedisService } from '../../common/redis/redis.service';
import { PrismaService } from '../../database/prisma.service';
import { BarAccessStateService } from '../subscriptions/bar-access-state.service';
import { normalizeSubscriptionPlan } from '../subscriptions/subscription-plan.util';
import {
  comparePlans,
  isStripeCheckoutTrialEnabled,
  resolveSubscriptionPeriodEnd,
  resolveTrialDays,
} from './stripe-commercial-policy.util';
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
import { BarTrialEligibilityService } from './bar-trial-eligibility.service';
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
    private readonly trialEligibility: BarTrialEligibilityService,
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

      // TRIAL-01..03: trial Stripe solo si BAR_TRIAL_ENABLED=true (nunca on en prod sin auth).
      const trialEnabled =
        this.config.get<boolean>('subscription.barTrialEnabled') === true ||
        isStripeCheckoutTrialEnabled(this.config.get<string>('BAR_TRIAL_ENABLED'));
      const trialDays = resolveTrialDays(
        this.config.get<string>('BAR_TRIAL_DAYS') ??
          String(this.config.get<number>('subscription.barTrialDays') ?? 30),
      );

      const subscriptionData: Stripe.Checkout.SessionCreateParams.SubscriptionData = {
        metadata: {
          barId: bar.id,
          plan,
        },
      };

      let useTrial = false;
      if (trialEnabled && !localSubscriptionId && !subscription.trialConsumedAt) {
        await this.trialEligibility.assertEligibleOrThrow({
          barId: bar.id,
          googlePlaceId: bar.googlePlaceId,
        });
        subscriptionData.trial_period_days = trialDays;
        // Sin cobro de suscripción al inicio; PM obligatorio (TRIAL-03).
        subscriptionData.trial_settings = {
          end_behavior: { missing_payment_method: 'cancel' },
        };
        useTrial = true;
      }

      const sessionParams: Stripe.Checkout.SessionCreateParams = {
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
          ...(useTrial ? { dq_trial: '1' } : {}),
        },
        subscription_data: subscriptionData,
        allow_promotion_codes: true,
        billing_address_collection: 'auto',
        locale: 'es',
      };
      if (useTrial) {
        // Recopilar PM sin cobrar la suscripción (auth bancaria ≠ cargo recurrente).
        sessionParams.payment_method_collection = 'always';
      }

      const session = await stripe.checkout.sessions.create(sessionParams);

      if (!session.url) {
        throw new BadRequestException('Stripe no devolvió URL de checkout.');
      }

      if (useTrial) {
        // Reserva: Checkout abandonado no consume elegibilidad (TTL).
        await this.trialEligibility.reserveForCheckout(
          { barId: bar.id, googlePlaceId: bar.googlePlaceId },
          session.id,
        );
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
   * DEC-04: cancelación voluntaria al final del periodo pagado.
   * TRIAL-07: durante trial → cancelación inmediata sin cobro de suscripción.
   * No reembolsa. Distinto de eliminación BAR (DEC-07).
   */
  async cancelAtPeriodEnd(ownerUserId: string) {
    const stripe = this.stripe.requireClient();
    const bar = await this.prisma.bar.findFirst({
      where: { ownerUserId, deletedAt: null },
    });
    if (!bar) throw new NotFoundException('Bar no encontrado');

    return this.withBarCheckoutGate(bar.id, async () => {
      const local = await this.prisma.barSubscription.findUnique({ where: { barId: bar.id } });
      if (!local?.stripeSubscriptionId) {
        throw new BadRequestException('No hay suscripción Stripe vinculada.');
      }

      const existing = await stripe.subscriptions.retrieve(local.stripeSubscriptionId);
      let updated: Stripe.Subscription;

      // DEC-03 + DEC-04: si hay Subscription Schedule (p. ej. downgrade pendiente),
      // Stripe bloquea updates directos (HTTP 400). Liberar schedule sin cancelar la sub.
      if (existing.schedule) {
        const scheduleId =
          typeof existing.schedule === 'string' ? existing.schedule : existing.schedule.id;
        if (scheduleId) {
          try {
            await stripe.subscriptionSchedules.release(scheduleId, undefined, {
              idempotencyKey: `dq-cancel-release-sched:${bar.id}:${scheduleId}`,
            });
          } catch (err) {
            this.logger.warn(
              JSON.stringify({
                event: 'stripe_cancel_schedule_release_failed',
                barId: bar.id,
                error: sanitizeErrorForLog(err).message,
              }),
            );
            throw new ConflictException(
              'Hay un cambio de plan programado. No se pudo liberar antes de cancelar. Reintenta.',
            );
          }
          await this.prisma.barSubscription.update({
            where: { barId: bar.id },
            data: {
              pendingPlan: null,
              pendingPlanKind: null,
              pendingPlanEffectiveAt: null,
              stripeScheduleId: null,
            },
          });
        }
      }

      if (existing.status === 'trialing' || local.status === 'TRIAL') {
        // TRIAL-07: cancela ya; no invoice ni prorrateo.
        updated = await stripe.subscriptions.cancel(
          local.stripeSubscriptionId,
          { invoice_now: false, prorate: false },
          { idempotencyKey: `dq-cancel-trial:${bar.id}:${local.stripeSubscriptionId}` },
        );
        await this.prisma.barSubscription.update({
          where: { barId: bar.id },
          data: { cancelAtPeriodEnd: false, canceledAt: new Date() },
        });
      } else {
        updated = await stripe.subscriptions.update(
          local.stripeSubscriptionId,
          { cancel_at_period_end: true },
          { idempotencyKey: `dq-cancel-period-end:${bar.id}:${local.stripeSubscriptionId}` },
        );
        await this.prisma.barSubscription.update({
          where: { barId: bar.id },
          data: { cancelAtPeriodEnd: true },
        });
      }

      await this.sync.applyStripeSubscription(updated, {
        source: 'owner_sync',
        authorizedBarId: bar.id,
      });

      return this.accessState.getStateForOwner(ownerUserId);
    });
  }

  /**
   * Actualiza price/metadata de la Subscription existente tras validar titularidad.
   * DEC-02 upgrade: proration_behavior=always_invoice + payment_behavior=pending_if_incomplete.
   * DEC-03 downgrade: Subscription Schedule a fin de periodo (sin crédito inmediato).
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
    const targetPlan = normalizeSubscriptionPlan(plan);

    let existing: Stripe.Subscription;
    try {
      existing = await stripe.subscriptions.retrieve(localSubscriptionId, {
        expand: ['latest_invoice'],
      });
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

    const local = await this.prisma.barSubscription.findUnique({ where: { barId } });
    if (!local) {
      throw new BadRequestException('Este local no tiene suscripción registrada.');
    }

    // Conflicto: cancelación programada + cambio de plan
    if (existing.cancel_at_period_end || local.cancelAtPeriodEnd) {
      throw new ConflictException(
        'Hay una cancelación programada. Revócala antes de cambiar de plan.',
      );
    }

    const itemId = existing.items?.data?.[0]?.id;
    const currentPriceId = existing.items?.data?.[0]?.price?.id;
    if (!itemId) {
      throw new BadRequestException('La suscripción Stripe no tiene ítems actualizables.');
    }

    const changeKind = comparePlans(local.plan, targetPlan);

    if (currentPriceId === priceId || changeKind === 'same') {
      try {
        const updated = await stripe.subscriptions.update(
          localSubscriptionId,
          {
            metadata: {
              ...(existing.metadata ?? {}),
              barId,
              plan: targetPlan,
            },
          },
          {
            idempotencyKey: `dq-plan-meta:${barId}:${localSubscriptionId}:${priceId}`,
          },
        );
        await this.sync.applyStripeSubscription(updated, {
          source: 'owner_sync',
          authorizedBarId: barId,
        });
      } catch {
        // idempotente
      }
      return true;
    }

    // TRIAL-05: durante trial — cambio de plan sin cobro ni reinicio de trial_end.
    if (existing.status === 'trialing') {
      let updated: Stripe.Subscription;
      try {
        updated = await stripe.subscriptions.update(
          localSubscriptionId,
          {
            items: [{ id: itemId, price: priceId }],
            metadata: {
              ...(existing.metadata ?? {}),
              barId,
              plan: targetPlan,
            },
            proration_behavior: 'none',
            // No tocar trial_end: Stripe conserva el original.
          },
          {
            idempotencyKey: `dq-trial-plan:${barId}:${localSubscriptionId}:${priceId}`,
          },
        );
      } catch (err) {
        this.logger.warn(
          JSON.stringify({
            event: 'stripe_trial_plan_change_failed',
            barId,
            error: sanitizeErrorForLog(err).message,
          }),
        );
        throw new ConflictException(
          'No se pudo cambiar el plan durante la prueba. Reintenta en unos segundos.',
        );
      }
      await this.sync.applyStripeSubscription(updated, {
        source: 'owner_sync',
        authorizedBarId: barId,
      });
      this.logger.log(
        JSON.stringify({
          event: 'stripe_trial_plan_changed',
          barId,
          plan: targetPlan,
          trialEndPreserved: true,
          subscriptionId: localSubscriptionId,
        }),
      );
      return true;
    }

    if (changeKind === 'downgrade') {
      await this.scheduleDowngrade({
        stripe,
        barId,
        existing,
        localSubscriptionId,
        itemId,
        priceId,
        targetPlan,
        localPlan: local.plan,
      });
      return true;
    }

    // DEC-02 upgrade inmediato con factura proporcional + pending si incompleto.
    let updated: Stripe.Subscription;
    try {
      updated = await stripe.subscriptions.update(
        localSubscriptionId,
        {
          items: [{ id: itemId, price: priceId }],
          metadata: {
            ...(existing.metadata ?? {}),
            barId,
            plan: targetPlan,
          },
          proration_behavior: 'always_invoice',
          payment_behavior: 'pending_if_incomplete',
        },
        {
          idempotencyKey: `dq-upgrade:${barId}:${localSubscriptionId}:${priceId}`,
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

    const pending =
      updated.pending_update != null ||
      updated.status === 'incomplete' ||
      updated.status === 'past_due';

    if (pending) {
      // Conservar beneficios del plan anterior hasta pago confirmado (DEC-02/05).
      await this.prisma.barSubscription.update({
        where: { barId },
        data: {
          pendingPlan: targetPlan,
          pendingPlanKind: 'UPGRADE',
          pendingPlanEffectiveAt: null,
        },
      });
      this.logger.log(
        JSON.stringify({
          event: 'stripe_upgrade_pending_payment',
          barId,
          plan: targetPlan,
          subscriptionId: localSubscriptionId,
          stripeStatus: updated.status,
          hasPendingUpdate: updated.pending_update != null,
        }),
      );
    } else {
      try {
        await this.sync.applyStripeSubscription(updated, {
          source: 'owner_sync',
          authorizedBarId: barId,
        });
      } catch (err) {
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
    }

    this.logger.log(
      JSON.stringify({
        event: 'stripe_plan_change_updated_in_place',
        barId,
        plan: targetPlan,
        kind: 'upgrade',
        subscriptionId: localSubscriptionId,
      }),
    );
    return true;
  }

  /**
   * DEC-03: downgrade efectivo en la siguiente renovación vía Subscription Schedule.
   * No reduce beneficios ni genera créditos inmediatos.
   */
  private async scheduleDowngrade(args: {
    stripe: Stripe;
    barId: string;
    existing: Stripe.Subscription;
    localSubscriptionId: string;
    itemId: string;
    priceId: string;
    targetPlan: SubscriptionPlan;
    localPlan: SubscriptionPlan;
  }): Promise<void> {
    const {
      stripe,
      barId,
      existing,
      localSubscriptionId,
      itemId,
      priceId,
      targetPlan,
      localPlan,
    } = args;

    const periodEnd = resolveSubscriptionPeriodEnd(existing);
    if (!periodEnd) {
      throw new BadRequestException(
        'No se pudo determinar el fin del periodo para programar el downgrade.',
      );
    }
    const periodEndUnix = Math.floor(periodEnd.getTime() / 1000);
    const currentPriceId = existing.items.data[0]?.price?.id;
    if (!currentPriceId) {
      throw new BadRequestException('La suscripción Stripe no tiene precio actual.');
    }

    // Liberar schedule previo del mismo fixture/bar si existiera.
    if (existing.schedule) {
      const scheduleId =
        typeof existing.schedule === 'string' ? existing.schedule : existing.schedule.id;
      try {
        await stripe.subscriptionSchedules.release(scheduleId, undefined, {
          idempotencyKey: `dq-sched-release:${barId}:${scheduleId}`,
        });
      } catch (err) {
        this.logger.warn(
          JSON.stringify({
            event: 'stripe_schedule_release_failed',
            barId,
            error: sanitizeErrorForLog(err).message,
          }),
        );
      }
    }

    let schedule: Stripe.SubscriptionSchedule;
    try {
      const fromSub = await stripe.subscriptionSchedules.create(
        { from_subscription: localSubscriptionId },
        { idempotencyKey: `dq-sched-from:${barId}:${localSubscriptionId}:${priceId}` },
      );
      schedule = await stripe.subscriptionSchedules.update(
        fromSub.id,
        {
          end_behavior: 'release',
          phases: [
            {
              start_date: fromSub.phases[0]?.start_date,
              end_date: periodEndUnix,
              items: [{ price: currentPriceId, quantity: 1 }],
            },
            {
              start_date: periodEndUnix,
              items: [{ price: priceId, quantity: 1 }],
              metadata: { barId, plan: targetPlan, kind: 'DOWNGRADE' },
            },
          ],
          metadata: {
            barId,
            pendingPlan: targetPlan,
            kind: 'DOWNGRADE',
          },
        },
        { idempotencyKey: `dq-sched-upd:${barId}:${fromSub.id}:${priceId}` },
      );
    } catch (err) {
      this.logger.warn(
        JSON.stringify({
          event: 'stripe_downgrade_schedule_failed',
          barId,
          error: sanitizeErrorForLog(err).message,
        }),
      );
      throw new ConflictException(
        'No se pudo programar el downgrade. Reintenta en unos segundos.',
      );
    }

    await this.prisma.barSubscription.update({
      where: { barId },
      data: {
        pendingPlan: targetPlan,
        pendingPlanKind: 'DOWNGRADE',
        pendingPlanEffectiveAt: periodEnd,
        stripeScheduleId: schedule.id,
        // Conservar plan actual (localPlan) hasta renovación.
        plan: localPlan,
      },
    });

    this.logger.log(
      JSON.stringify({
        event: 'stripe_downgrade_scheduled',
        barId,
        fromPlan: localPlan,
        toPlan: targetPlan,
        effectiveAt: periodEnd.toISOString(),
        scheduleId: schedule.id,
        // itemId retenido solo para diagnóstico; no se muta el ítem ahora.
        currentItemId: itemId,
      }),
    );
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

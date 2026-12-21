import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import { sanitizeErrorForLog } from '../../common/logging/log-sanitize.util';

export type ProviderCancelInput = {
  barId: string;
  stripeSubscriptionId: string | null;
  stripeCustomerId: string | null;
};

export type ProviderCancelResult =
  | 'noop_local_only'
  | 'canceled'
  | 'blocked_awaiting_policy';

/**
 * E.9.18.7 — Resultado de la verificación de SOLO LECTURA de una suscripción previamente cancelada.
 * Únicamente `confirmed_canceled` puede autorizar el hard-delete BAR; todo lo demás lo deja cerrado.
 */
export type ProviderCancellationVerification =
  | { outcome: 'confirmed_canceled' }
  | { outcome: 'not_canceled'; reason: 'status_not_canceled' | 'schedule_present' }
  | {
      outcome: 'identity_mismatch';
      reason: 'subscription_id' | 'customer_id' | 'bar_metadata';
    }
  | {
      outcome: 'unverifiable';
      reason: 'missing_identity' | 'no_secret' | 'not_found' | 'provider_error';
    };

/**
 * Puerto de cancelación en proveedor de pagos.
 * DEC-07: eliminación BAR cancela futuras renovaciones de inmediato (cancel, no refund).
 * Requiere STRIPE_CANCEL_ENABLED / payments.stripeCancelEnabled=true.
 * DEC-08: sin Refunds Write.
 */
@Injectable()
export class SubscriptionProviderCancellationPort {
  private readonly logger = new Logger(SubscriptionProviderCancellationPort.name);

  constructor(private readonly config: ConfigService) {}

  /** True únicamente cuando la política de cancelación Stripe y la credencial están configuradas. */
  isCancellationConfigured(): boolean {
    const enabled =
      this.config.get<string>('STRIPE_CANCEL_ENABLED') === 'true' ||
      this.config.get<boolean>('payments.stripeCancelEnabled') === true;
    const secret = this.config.get<string>('STRIPE_SECRET_KEY')?.trim();
    return Boolean(enabled && secret);
  }

  /**
   * E.9.18.7 — Verificación de SOLO LECTURA (una única llamada `subscriptions.retrieve`).
   * No depende de STRIPE_CANCEL_ENABLED ni del worker de cancelación: solo necesita la credencial.
   * No cancela, no libera schedules, no muta nada en Stripe.
   *
   * Devuelve `confirmed_canceled` únicamente si Stripe confirma TODO lo siguiente:
   *  - el id devuelto coincide con la suscripción vinculada,
   *  - el customer coincide con el customer vinculado esperado (obligatorio),
   *  - si la suscripción trae `metadata.barId`, coincide con el BAR,
   *  - status === 'canceled',
   *  - no hay schedule asociado (cualquier schedule, expandido o no, bloquea).
   * Cualquier error (incluido HTTP 404 / resource_missing) es `unverifiable`: un 404 por sí solo
   * NO prueba una cancelación segura (fail-closed).
   */
  async verifySubscriptionAlreadyCanceled(input: {
    barId: string;
    stripeSubscriptionId: string | null;
    stripeCustomerId: string | null;
  }): Promise<ProviderCancellationVerification> {
    const expectedSubId = input.stripeSubscriptionId?.trim();
    const expectedCustomerId = input.stripeCustomerId?.trim();
    if (!expectedSubId || !expectedCustomerId) {
      return { outcome: 'unverifiable', reason: 'missing_identity' };
    }
    const secret = this.config.get<string>('STRIPE_SECRET_KEY')?.trim();
    if (!secret) {
      return { outcome: 'unverifiable', reason: 'no_secret' };
    }

    let sub: Stripe.Subscription;
    try {
      const client = new Stripe(secret);
      sub = await client.subscriptions.retrieve(expectedSubId);
    } catch (err) {
      const e = err as { statusCode?: number; code?: string } | null;
      const notFound = e?.statusCode === 404 || e?.code === 'resource_missing';
      this.logger.warn(
        JSON.stringify({
          event: 'stripe_verify_canceled_failed',
          barId: input.barId,
          reason: notFound ? 'not_found' : 'provider_error',
          error: sanitizeErrorForLog(err).message,
        }),
      );
      return { outcome: 'unverifiable', reason: notFound ? 'not_found' : 'provider_error' };
    }

    if (!sub || sub.id !== expectedSubId) {
      return { outcome: 'identity_mismatch', reason: 'subscription_id' };
    }
    const customerRaw = sub.customer as string | { id?: string } | null | undefined;
    const remoteCustomerId =
      typeof customerRaw === 'string' ? customerRaw.trim() : customerRaw?.id?.trim();
    if (!remoteCustomerId || remoteCustomerId !== expectedCustomerId) {
      return { outcome: 'identity_mismatch', reason: 'customer_id' };
    }
    const metaBarId = sub.metadata?.barId?.trim();
    if (metaBarId && metaBarId !== input.barId) {
      return { outcome: 'identity_mismatch', reason: 'bar_metadata' };
    }
    if (sub.status !== 'canceled') {
      return { outcome: 'not_canceled', reason: 'status_not_canceled' };
    }
    if (sub.schedule) {
      return { outcome: 'not_canceled', reason: 'schedule_present' };
    }
    return { outcome: 'confirmed_canceled' };
  }

  async requestCancel(input: ProviderCancelInput): Promise<ProviderCancelResult> {
    if (!input.stripeSubscriptionId) {
      return 'noop_local_only';
    }

    const enabled =
      this.config.get<string>('STRIPE_CANCEL_ENABLED') === 'true' ||
      this.config.get<boolean>('payments.stripeCancelEnabled') === true;
    if (!enabled) {
      this.logger.warn(
        JSON.stringify({
          event: 'stripe_cancel_skipped_policy',
          barId: input.barId,
          stripeSubscriptionId: input.stripeSubscriptionId,
        }),
      );
      return 'blocked_awaiting_policy';
    }

    const secret = this.config.get<string>('STRIPE_SECRET_KEY')?.trim();
    if (!secret) {
      this.logger.warn(
        JSON.stringify({
          event: 'stripe_cancel_skipped_no_secret',
          barId: input.barId,
        }),
      );
      return 'blocked_awaiting_policy';
    }

    try {
      const client = new Stripe(secret);
      // Si hay schedule activo (downgrade pendiente), liberar antes; si no, cancel directo.
      // DEC-07: cierre inmediato → cancel ahora (no period_end). Sin reembolso (DEC-08).
      // E.9.16.1: fail-closed si retrieve falla — no asumir ausencia de schedule activo.
      const sub = await client.subscriptions.retrieve(input.stripeSubscriptionId);
      const scheduleId = this.extractActiveScheduleId(sub.schedule);

      if (sub.status === 'canceled' && !scheduleId) {
        this.logger.log(
          JSON.stringify({
            event: 'stripe_subscription_already_canceled_on_bar_delete',
            barId: input.barId,
            stripeSubscriptionId: input.stripeSubscriptionId,
          }),
        );
        return 'canceled';
      }

      if (scheduleId) {
        try {
          const released = await client.subscriptionSchedules.release(scheduleId, undefined, {
            idempotencyKey: `dq-bar-delete-release:${input.barId}:${scheduleId}`,
          });
          if (released?.status !== 'released') {
            throw new Error(`stripe_schedule_release_unconfirmed:${released?.status ?? 'unknown'}`);
          }
        } catch (relErr) {
          // Alternativa: cancelar el schedule (también cancela la suscripción).
          const canceledSchedule = await client.subscriptionSchedules.cancel(
            scheduleId,
            undefined,
            {
              idempotencyKey: `dq-bar-delete-sched-cancel:${input.barId}:${scheduleId}`,
            },
          );
          if (canceledSchedule?.status !== 'canceled') {
            throw new Error(
              `stripe_schedule_cancel_unconfirmed:${canceledSchedule?.status ?? 'unknown'}`,
            );
          }
          const schedSub = canceledSchedule.subscription;
          if (
            typeof schedSub === 'object' &&
            schedSub !== null &&
            'status' in schedSub &&
            schedSub.status !== 'canceled'
          ) {
            throw new Error(`stripe_schedule_subscription_not_canceled:${schedSub.status}`);
          }
          this.logger.log(
            JSON.stringify({
              event: 'stripe_schedule_canceled_on_bar_delete',
              barId: input.barId,
              scheduleId,
              stripeSubscriptionId: input.stripeSubscriptionId,
              releaseError: sanitizeErrorForLog(relErr).message,
            }),
          );
          return 'canceled';
        }
        if (sub.status === 'canceled') {
          this.logger.log(
            JSON.stringify({
              event: 'stripe_subscription_already_canceled_schedule_released_on_bar_delete',
              barId: input.barId,
              scheduleId,
              stripeSubscriptionId: input.stripeSubscriptionId,
            }),
          );
          return 'canceled';
        }
      }

      const canceledSub = await client.subscriptions.cancel(
        input.stripeSubscriptionId,
        { invoice_now: false, prorate: false },
        { idempotencyKey: `dq-bar-delete-cancel:${input.barId}:${input.stripeSubscriptionId}` },
      );
      if (
        canceledSub?.status !== 'canceled' ||
        this.extractActiveScheduleId(canceledSub.schedule)
      ) {
        throw new Error(
          `stripe_subscription_cancel_unconfirmed:${canceledSub?.status ?? 'unknown'}`,
        );
      }
      this.logger.log(
        JSON.stringify({
          event: 'stripe_subscription_canceled_on_bar_delete',
          barId: input.barId,
          stripeSubscriptionId: input.stripeSubscriptionId,
          scheduleReleased: Boolean(scheduleId),
        }),
      );
      return 'canceled';
    } catch (err) {
      this.logger.error(
        JSON.stringify({
          event: 'stripe_cancel_failed',
          barId: input.barId,
          error: sanitizeErrorForLog(err).message,
        }),
      );
      throw err;
    }
  }

  private extractActiveScheduleId(
    schedule: string | Stripe.SubscriptionSchedule | null | undefined,
  ): string | null {
    if (!schedule) return null;
    if (typeof schedule === 'string') return schedule.trim() || null;
    if (
      schedule.status === 'canceled' ||
      schedule.status === 'released' ||
      schedule.status === 'completed'
    ) {
      return null;
    }
    return schedule.id?.trim() || null;
  }
}

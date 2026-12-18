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

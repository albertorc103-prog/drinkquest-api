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
      let scheduleId: string | null = null;
      try {
        const sub = await client.subscriptions.retrieve(input.stripeSubscriptionId);
        if (sub.status === 'canceled') {
          this.logger.log(
            JSON.stringify({
              event: 'stripe_subscription_already_canceled_on_bar_delete',
              barId: input.barId,
              stripeSubscriptionId: input.stripeSubscriptionId,
            }),
          );
          return 'canceled';
        }
        if (sub.schedule) {
          scheduleId =
            typeof sub.schedule === 'string' ? sub.schedule : sub.schedule.id || null;
        }
      } catch {
        scheduleId = null;
      }
      if (scheduleId) {
        try {
          await client.subscriptionSchedules.release(scheduleId, undefined, {
            idempotencyKey: `dq-bar-delete-release:${input.barId}:${scheduleId}`,
          });
        } catch (relErr) {
          // Alternativa: cancelar el schedule (también cancela la suscripción).
          await client.subscriptionSchedules.cancel(scheduleId, undefined, {
            idempotencyKey: `dq-bar-delete-sched-cancel:${input.barId}:${scheduleId}`,
          });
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
      }
      await client.subscriptions.cancel(
        input.stripeSubscriptionId,
        { invoice_now: false, prorate: false },
        { idempotencyKey: `dq-bar-delete-cancel:${input.barId}:${input.stripeSubscriptionId}` },
      );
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
}

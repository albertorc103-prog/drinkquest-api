import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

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
 * Fase 2.2: NO ejecuta cancelaciones reales en Stripe.
 * `payments.stripeCancelEnabled=true` queda reservado a autorización comercial futura.
 */
@Injectable()
export class SubscriptionProviderCancellationPort {
  private readonly logger = new Logger(SubscriptionProviderCancellationPort.name);

  constructor(private readonly config: ConfigService) {}

  async requestCancel(input: ProviderCancelInput): Promise<ProviderCancelResult> {
    if (!input.stripeSubscriptionId) {
      return 'noop_local_only';
    }

    // Default false: Fase 2.2 no autoriza cancelaciones reales.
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

    // Intencionalmente no implementado: requiere autorización comercial + política de reembolso.
    this.logger.error(
      JSON.stringify({
        event: 'stripe_cancel_not_implemented',
        barId: input.barId,
        message:
          'stripeCancelEnabled=true pero no hay implementación de cancelación saliente autorizada.',
      }),
    );
    return 'blocked_awaiting_policy';
  }
}

import {
  Controller,
  Headers,
  HttpCode,
  Logger,
  Post,
  Req,
  RawBodyRequest,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Request } from 'express';
import Stripe from 'stripe';
import { sanitizeErrorForLog } from '../../common/logging/log-sanitize.util';
import {
  StripeOwnershipError,
  claimedBarIdFromCheckoutSession,
  resolveInvoiceSubscriptionId,
  stripeRefId,
} from './stripe-ownership.util';
import { StripeService } from './stripe.service';
import { StripeSubscriptionSyncService } from './stripe-subscription-sync.service';
import { StripeWebhookDedupService } from './stripe-webhook-dedup.service';

/** Eventos obligatorios E.9.3 (Dashboard webhook E9 — actualizar manualmente). */
export const STRIPE_WEBHOOK_EVENTS_REQUIRED = [
  'checkout.session.completed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'customer.subscription.pending_update_applied',
  'customer.subscription.pending_update_expired',
  'invoice.paid',
  'invoice.payment_failed',
] as const;

/** Eventos opcionales recomendados (trial, schedules). */
export const STRIPE_WEBHOOK_EVENTS_OPTIONAL = [
  'customer.subscription.trial_will_end',
  'subscription_schedule.created',
  'subscription_schedule.updated',
  'subscription_schedule.completed',
  'subscription_schedule.canceled',
  'subscription_schedule.released',
] as const;

@ApiExcludeController()
@Controller('webhooks/stripe')
export class StripeWebhookController {
  private readonly logger = new Logger(StripeWebhookController.name);

  constructor(
    private readonly stripe: StripeService,
    private readonly sync: StripeSubscriptionSyncService,
    private readonly dedup: StripeWebhookDedupService,
  ) {}

  @Post()
  @HttpCode(200)
  async handle(
    @Req() req: RawBodyRequest<Request>,
    @Headers('stripe-signature') signature?: string,
  ) {
    const client = this.stripe.requireClient();
    const secret = this.stripe.webhookSecret();
    const rawBody = req.rawBody;
    if (!rawBody || !signature) {
      this.logger.warn('Webhook Stripe sin rawBody o firma');
      return { received: false };
    }

    let event: Stripe.Event;
    try {
      event = client.webhooks.constructEvent(rawBody, signature, secret);
    } catch (err) {
      this.logger.warn(`Firma webhook inválida: ${sanitizeErrorForLog(err).message}`);
      return { received: false };
    }

    const claim = await this.dedup.claim(event.id, event.type, event.created);
    if (claim === 'already_processed' || claim === 'in_flight') {
      this.logger.log(
        JSON.stringify({
          event: 'stripe_webhook_dedup_skip',
          eventId: event.id,
          type: event.type,
          claim,
        }),
      );
      return { received: true };
    }

    try {
      await this.dispatch(client, event);
      await this.dedup.markProcessed(event.id);
    } catch (err) {
      await this.dedup.markFailed(event.id, err);
      this.logger.warn(
        JSON.stringify({
          event: 'stripe_webhook_handler_failed',
          eventId: event.id,
          type: event.type,
          error: sanitizeErrorForLog(err).message,
        }),
      );
      // 200 para evitar storms; dedup permite reintento en reentrega tras failedAt.
      return { received: true };
    }

    return { received: true };
  }

  private async dispatch(client: Stripe, event: Stripe.Event): Promise<void> {
    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object as Stripe.Checkout.Session;
        const subscriptionId = stripeRefId(session.subscription);
        if (session.mode === 'subscription' && subscriptionId) {
          let claimedBarId: string | null;
          try {
            claimedBarId = claimedBarIdFromCheckoutSession(session);
          } catch (err) {
            if (!(err instanceof StripeOwnershipError)) throw err;
            this.logger.warn(
              JSON.stringify({
                event: 'stripe_ownership_rejected',
                source: 'webhook',
                reason: err.reason,
                subscriptionId,
              }),
            );
            break;
          }
          const sub = await client.subscriptions.retrieve(subscriptionId);
          await this.sync.applyStripeSubscription(sub, {
            source: 'webhook',
            claimedBarId,
            allowSubscriptionReplace: true,
            eventCreatedAt: event.created,
          });
        }
        break;
      }
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.pending_update_applied': {
        const sub = event.data.object as Stripe.Subscription;
        await this.sync.applyStripeSubscription(sub, {
          source: 'webhook',
          eventCreatedAt: event.created,
        });
        break;
      }
      case 'customer.subscription.pending_update_expired': {
        const sub = event.data.object as Stripe.Subscription;
        await this.sync.clearPendingUpgrade(sub, event.created);
        await this.sync.applyStripeSubscription(sub, {
          source: 'webhook',
          eventCreatedAt: event.created,
        });
        break;
      }
      case 'customer.subscription.deleted': {
        const sub = event.data.object as Stripe.Subscription;
        await this.sync.applyStripeSubscription(sub, {
          source: 'webhook',
          eventCreatedAt: event.created,
        });
        break;
      }
      case 'customer.subscription.trial_will_end': {
        // Observacional: sync refresca trialEndsAt; no asume política comercial pendiente.
        const sub = event.data.object as Stripe.Subscription;
        await this.sync.applyStripeSubscription(sub, {
          source: 'webhook',
          eventCreatedAt: event.created,
        });
        break;
      }
      case 'invoice.payment_failed': {
        const invoice = event.data.object as Stripe.Invoice;
        const failedSubId = resolveInvoiceSubscriptionId(invoice);
        if (!failedSubId) {
          this.logger.warn(
            JSON.stringify({
              event: 'stripe_invoice_subscription_missing',
              eventId: event.id,
              type: event.type,
              invoiceId: stripeRefId(invoice.id) ?? null,
            }),
          );
          break;
        }
        const failedSub = await client.subscriptions.retrieve(failedSubId);
        await this.sync.markPastDue(failedSub, event.created, invoice.billing_reason);
        break;
      }
      case 'invoice.paid': {
        const invoice = event.data.object as Stripe.Invoice;
        const paidSubId = resolveInvoiceSubscriptionId(invoice);
        if (!paidSubId) {
          this.logger.warn(
            JSON.stringify({
              event: 'stripe_invoice_subscription_missing',
              eventId: event.id,
              type: event.type,
              invoiceId: stripeRefId(invoice.id) ?? null,
            }),
          );
          break;
        }
        const paidSub = await client.subscriptions.retrieve(paidSubId);
        await this.sync.applyStripeSubscription(paidSub, {
          source: 'webhook',
          eventCreatedAt: event.created,
        });
        break;
      }
      case 'subscription_schedule.completed':
      case 'subscription_schedule.updated':
      case 'subscription_schedule.released':
      case 'subscription_schedule.canceled': {
        const schedule = event.data.object as Stripe.SubscriptionSchedule;
        const subId = stripeRefId(schedule.subscription);
        if (subId) {
          const sub = await client.subscriptions.retrieve(subId);
          await this.sync.applyStripeSubscription(sub, {
            source: 'webhook',
            eventCreatedAt: event.created,
          });
        }
        break;
      }
      default:
        break;
    }
  }
}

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
  stripeRefId,
} from './stripe-ownership.util';
import { StripeService } from './stripe.service';
import { StripeSubscriptionSyncService } from './stripe-subscription-sync.service';

@ApiExcludeController()
@Controller('webhooks/stripe')
export class StripeWebhookController {
  private readonly logger = new Logger(StripeWebhookController.name);

  constructor(
    private readonly stripe: StripeService,
    private readonly sync: StripeSubscriptionSyncService,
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
          // SEC-7A-21: solo el checkout completado puede reemplazar el id local.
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
      case 'customer.subscription.updated': {
        const sub = event.data.object as Stripe.Subscription;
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
      case 'invoice.payment_failed': {
        const invoice = event.data.object as Stripe.Invoice;
        if (invoice.subscription) {
          const sub = await client.subscriptions.retrieve(String(invoice.subscription));
          await this.sync.markPastDue(sub, event.created);
        }
        break;
      }
      case 'invoice.paid': {
        const invoice = event.data.object as Stripe.Invoice;
        if (invoice.subscription) {
          const sub = await client.subscriptions.retrieve(String(invoice.subscription));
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

    return { received: true };
  }
}

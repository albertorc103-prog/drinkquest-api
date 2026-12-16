import { Module } from '@nestjs/common';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { BarStripeCheckoutService } from './bar-stripe-checkout.service';
import { BarTrialEligibilityService } from './bar-trial-eligibility.service';
import { StripeService } from './stripe.service';
import { StripeSubscriptionSyncService } from './stripe-subscription-sync.service';
import { StripeWebhookController } from './stripe-webhook.controller';
import { StripeWebhookDedupService } from './stripe-webhook-dedup.service';

@Module({
  imports: [SubscriptionsModule],
  controllers: [StripeWebhookController],
  providers: [
    StripeService,
    BarStripeCheckoutService,
    StripeSubscriptionSyncService,
    StripeWebhookDedupService,
    BarTrialEligibilityService,
  ],
  exports: [
    StripeService,
    BarStripeCheckoutService,
    StripeSubscriptionSyncService,
    BarTrialEligibilityService,
  ],
})
export class PaymentsModule {}

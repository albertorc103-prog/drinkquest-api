-- E.9.3 — Políticas comerciales Stripe (aditivo; backward-compatible)
-- DEC-01 trial parametrizable / elegibilidad hash
-- DEC-02..06 pending plan, grace, cancel_at_period_end
-- Webhook dedup por event.id

ALTER TABLE "bar_subscriptions" ADD COLUMN "cancel_at_period_end" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "bar_subscriptions" ADD COLUMN "pending_plan" "SubscriptionPlan";
ALTER TABLE "bar_subscriptions" ADD COLUMN "pending_plan_effective_at" TIMESTAMP(3);
ALTER TABLE "bar_subscriptions" ADD COLUMN "pending_plan_kind" TEXT;
ALTER TABLE "bar_subscriptions" ADD COLUMN "stripe_schedule_id" TEXT;
ALTER TABLE "bar_subscriptions" ADD COLUMN "grace_started_at" TIMESTAMP(3);
ALTER TABLE "bar_subscriptions" ADD COLUMN "grace_ends_at" TIMESTAMP(3);
ALTER TABLE "bar_subscriptions" ADD COLUMN "last_renewal_failure_at" TIMESTAMP(3);
ALTER TABLE "bar_subscriptions" ADD COLUMN "trial_consumed_at" TIMESTAMP(3);

CREATE INDEX "bar_subscriptions_grace_ends_at_idx"
  ON "bar_subscriptions"("grace_ends_at");

CREATE INDEX "bar_subscriptions_pending_plan_effective_at_idx"
  ON "bar_subscriptions"("pending_plan_effective_at");

CREATE TABLE "stripe_webhook_events" (
  "id" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "created_at_stripe" INTEGER NOT NULL,
  "claimed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "processed_at" TIMESTAMP(3),
  "failed_at" TIMESTAMP(3),
  "last_error" VARCHAR(500),
  CONSTRAINT "stripe_webhook_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "stripe_webhook_events_processed_at_idx"
  ON "stripe_webhook_events"("processed_at");

CREATE INDEX "stripe_webhook_events_type_created_at_stripe_idx"
  ON "stripe_webhook_events"("type", "created_at_stripe");

CREATE TABLE "bar_trial_eligibility" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "eligibility_key" TEXT NOT NULL,
  "trial_consumed_at" TIMESTAMP(3) NOT NULL,
  "source_bar_id_hash" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "bar_trial_eligibility_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "bar_trial_eligibility_eligibility_key_key"
  ON "bar_trial_eligibility"("eligibility_key");

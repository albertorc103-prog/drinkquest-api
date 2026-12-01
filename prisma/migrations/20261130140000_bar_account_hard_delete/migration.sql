-- DrinkQuest Fase 2.2 / 3.2: hard delete BAR — outbox suscripción, auditoría ampliada.
-- Adaptada sobre B2: owner_user_id nullable ya aplicado en 20260924180000.
-- NO aplicar a producción sin autorización explícita.
-- NO cancela suscripciones reales en Stripe.

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_enum e
    JOIN pg_type t ON e.enumtypid = t.oid
    WHERE t.typname = 'AccountDeletionStatus' AND e.enumlabel = 'SUBSCRIPTION_PENDING'
  ) THEN
    ALTER TYPE "AccountDeletionStatus" ADD VALUE 'SUBSCRIPTION_PENDING';
  END IF;
END $$;

DO $$ BEGIN
  CREATE TYPE "SubscriptionCancellationJobStatus" AS ENUM (
    'PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'ABANDONED', 'BLOCKED_AWAITING_POLICY'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "account_deletion_audits"
  ADD COLUMN IF NOT EXISTS "account_role" "Role" NOT NULL DEFAULT 'USER';
ALTER TABLE "account_deletion_audits"
  ADD COLUMN IF NOT EXISTS "former_bar_id" UUID;
CREATE INDEX IF NOT EXISTS "account_deletion_audits_former_bar_id_idx"
  ON "account_deletion_audits"("former_bar_id");

CREATE TABLE IF NOT EXISTS "subscription_cancellation_jobs" (
  "id" UUID NOT NULL,
  "bar_id" UUID NOT NULL,
  "former_user_id" UUID,
  "stripe_subscription_id" TEXT,
  "stripe_customer_id" TEXT,
  "status" "SubscriptionCancellationJobStatus" NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "last_error" TEXT,
  "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completed_at" TIMESTAMP(3),
  CONSTRAINT "subscription_cancellation_jobs_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "subscription_cancellation_jobs_bar_id_key"
  ON "subscription_cancellation_jobs"("bar_id");
CREATE INDEX IF NOT EXISTS "subscription_cancellation_jobs_status_next_attempt_at_idx"
  ON "subscription_cancellation_jobs"("status", "next_attempt_at");
CREATE INDEX IF NOT EXISTS "subscription_cancellation_jobs_former_user_id_idx"
  ON "subscription_cancellation_jobs"("former_user_id");

-- DrinkQuest Fase 6.1: solicitud asistida de cierre BAR (bloqueo seguro Stripe).
-- NO aplicar a producción sin autorización explícita.
-- NO cancela suscripciones reales.

DO $$ BEGIN
  CREATE TYPE "BarDeletionAssistanceStatus" AS ENUM (
    'OPEN', 'IN_REVIEW', 'RESOLVED', 'REJECTED'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "bar_deletion_assistance_requests" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "bar_id" UUID NOT NULL,
  "contact_email" TEXT NOT NULL,
  "business_name" TEXT NOT NULL,
  "stripe_subscription_id" TEXT,
  "stripe_customer_id" TEXT,
  "subscription_status" TEXT,
  "note" TEXT,
  "status" "BarDeletionAssistanceStatus" NOT NULL DEFAULT 'OPEN',
  "notified_at" TIMESTAMP(3),
  "notify_error" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolved_at" TIMESTAMP(3),
  CONSTRAINT "bar_deletion_assistance_requests_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "bar_deletion_assistance_requests_user_id_created_at_idx"
  ON "bar_deletion_assistance_requests"("user_id", "created_at");
CREATE INDEX IF NOT EXISTS "bar_deletion_assistance_requests_bar_id_status_idx"
  ON "bar_deletion_assistance_requests"("bar_id", "status");
CREATE INDEX IF NOT EXISTS "bar_deletion_assistance_requests_status_created_at_idx"
  ON "bar_deletion_assistance_requests"("status", "created_at");

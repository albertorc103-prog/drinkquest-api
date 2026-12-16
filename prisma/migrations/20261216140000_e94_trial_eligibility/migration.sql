-- E.9.4 — Trial comercial: reserva no definitiva + excepciones admin (expand-only)
-- No edita 20261216120000. Aplicar después de E.9.3.

CREATE TYPE "BarTrialEligibilityStatus" AS ENUM ('RESERVED', 'CONSUMED');

ALTER TABLE "bar_trial_eligibility" ALTER COLUMN "trial_consumed_at" DROP NOT NULL;

ALTER TABLE "bar_trial_eligibility"
  ADD COLUMN "status" "BarTrialEligibilityStatus" NOT NULL DEFAULT 'RESERVED';

ALTER TABLE "bar_trial_eligibility" ADD COLUMN "reserved_until" TIMESTAMP(3);
ALTER TABLE "bar_trial_eligibility" ADD COLUMN "reservation_token" TEXT;
ALTER TABLE "bar_trial_eligibility" ADD COLUMN "stripe_checkout_session_id" TEXT;
ALTER TABLE "bar_trial_eligibility" ADD COLUMN "exception_id" UUID;

UPDATE "bar_trial_eligibility"
SET "status" = 'CONSUMED'
WHERE "trial_consumed_at" IS NOT NULL;

CREATE TABLE "bar_trial_admin_exceptions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "eligibility_key" TEXT NOT NULL,
  "beneficiary_bar_id_hash" TEXT NOT NULL,
  "authorized_by_admin_id" UUID NOT NULL,
  "reason" TEXT NOT NULL,
  "expires_at" TIMESTAMP(3) NOT NULL,
  "consumed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "bar_trial_admin_exceptions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "bar_trial_admin_exceptions_eligibility_key_consumed_at_idx"
  ON "bar_trial_admin_exceptions"("eligibility_key", "consumed_at");

CREATE INDEX "bar_trial_admin_exceptions_authorized_by_admin_id_idx"
  ON "bar_trial_admin_exceptions"("authorized_by_admin_id");

CREATE INDEX "bar_trial_eligibility_status_reserved_until_idx"
  ON "bar_trial_eligibility"("status", "reserved_until");

ALTER TABLE "bar_trial_eligibility"
  ADD CONSTRAINT "bar_trial_eligibility_exception_id_fkey"
  FOREIGN KEY ("exception_id") REFERENCES "bar_trial_admin_exceptions"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

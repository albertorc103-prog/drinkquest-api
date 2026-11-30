-- DrinkQuest Fase 4.1: solicitudes comerciales desde la web.
-- NO crear usuarios BAR / establecimientos / suscripciones.
-- NO aplicar a producción sin autorización explícita.

CREATE TYPE "CommercialLeadStatus" AS ENUM (
  'NEW', 'CONTACTED', 'IN_NEGOTIATION', 'CONVERTED', 'REJECTED'
);

CREATE TYPE "CommercialLeadPlanInterest" AS ENUM (
  'EXPLORER', 'MIXOLOGIST', 'LEGEND', 'ADVISORY'
);

CREATE TYPE "CommercialLeadNotifyStatus" AS ENUM (
  'PENDING', 'SENT', 'SKIPPED', 'FAILED'
);

CREATE TABLE "commercial_leads" (
  "id" UUID NOT NULL,
  "establishment_name" TEXT NOT NULL,
  "contact_name" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "phone" TEXT NOT NULL,
  "city_state" TEXT NOT NULL,
  "plan_interest" "CommercialLeadPlanInterest" NOT NULL,
  "establishment_type" TEXT,
  "social_links" TEXT,
  "comments" TEXT,
  "privacy_accepted" BOOLEAN NOT NULL,
  "privacy_policy_version" TEXT NOT NULL,
  "privacy_accepted_at" TIMESTAMP(3) NOT NULL,
  "status" "CommercialLeadStatus" NOT NULL DEFAULT 'NEW',
  "notify_status" "CommercialLeadNotifyStatus" NOT NULL DEFAULT 'PENDING',
  "notify_attempts" INTEGER NOT NULL DEFAULT 0,
  "notify_last_error" TEXT,
  "notified_at" TIMESTAMP(3),
  "last_contacted_at" TIMESTAMP(3),
  "idempotency_key" TEXT NOT NULL,
  "dedupe_key" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "commercial_leads_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "commercial_leads_idempotency_key_key" ON "commercial_leads"("idempotency_key");
CREATE UNIQUE INDEX "commercial_leads_dedupe_key_key" ON "commercial_leads"("dedupe_key");
CREATE INDEX "commercial_leads_status_created_at_idx" ON "commercial_leads"("status", "created_at");
CREATE INDEX "commercial_leads_plan_interest_created_at_idx" ON "commercial_leads"("plan_interest", "created_at");
CREATE INDEX "commercial_leads_email_idx" ON "commercial_leads"("email");
CREATE INDEX "commercial_leads_notify_status_created_at_idx" ON "commercial_leads"("notify_status", "created_at");

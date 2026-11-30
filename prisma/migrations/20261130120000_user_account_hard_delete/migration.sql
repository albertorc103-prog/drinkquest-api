-- DrinkQuest Fase 2.1 / 3.2: hard delete USER — outbox storage, auditoría, chat sender SetNull.
-- Adaptada sobre B2 (f0ef74e): FKs de bars/reservations/qr/reports ya aplicadas en 20260924180000.
-- NO aplicar a producción sin autorización explícita.

CREATE TYPE "StorageDeletionJobStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'ABANDONED');
CREATE TYPE "AccountDeletionStatus" AS ENUM ('DB_COMPLETED', 'STORAGE_PENDING', 'COMPLETED');

-- Chat messages: anonimizar remitente sin borrar historial de terceros / salas.
ALTER TABLE "chat_messages" ALTER COLUMN "sender_id" DROP NOT NULL;
ALTER TABLE "chat_messages" DROP CONSTRAINT IF EXISTS "chat_messages_sender_id_fkey";
ALTER TABLE "chat_messages"
  ADD CONSTRAINT "chat_messages_sender_id_fkey"
  FOREIGN KEY ("sender_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "account_deletion_audits" (
  "id" UUID NOT NULL,
  "former_user_id" UUID NOT NULL,
  "status" "AccountDeletionStatus" NOT NULL DEFAULT 'DB_COMPLETED',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completed_at" TIMESTAMP(3),
  CONSTRAINT "account_deletion_audits_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "account_deletion_audits_former_user_id_idx" ON "account_deletion_audits"("former_user_id");
CREATE INDEX "account_deletion_audits_status_idx" ON "account_deletion_audits"("status");

CREATE TABLE "storage_deletion_jobs" (
  "id" UUID NOT NULL,
  "object_key" TEXT NOT NULL,
  "reason" TEXT NOT NULL DEFAULT 'user_account_deletion',
  "former_user_id" UUID,
  "status" "StorageDeletionJobStatus" NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "last_error" TEXT,
  "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completed_at" TIMESTAMP(3),
  CONSTRAINT "storage_deletion_jobs_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "storage_deletion_jobs_object_key_reason_key" ON "storage_deletion_jobs"("object_key", "reason");
CREATE INDEX "storage_deletion_jobs_status_next_attempt_at_idx" ON "storage_deletion_jobs"("status", "next_attempt_at");
CREATE INDEX "storage_deletion_jobs_former_user_id_idx" ON "storage_deletion_jobs"("former_user_id");

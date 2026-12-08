-- SEC-7A-09 / FASE 6.3.7D.12.2 — Lifecycle R2 (aditivo; no destructivo)
-- NO reutiliza objectKey tras DELETED. Sin PII en tombstones.
-- Expand-only: no modifica migraciones FCM ni tablas previas.

CREATE TYPE "StorageObjectLifecycleStatus" AS ENUM (
  'ACTIVE',
  'PENDING_DELETE',
  'DELETING',
  'DELETED'
);

ALTER TYPE "StorageDeletionJobStatus" ADD VALUE 'DEFERRED';

CREATE TABLE "storage_object_lifecycles" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "object_key" TEXT NOT NULL,
  "status" "StorageObjectLifecycleStatus" NOT NULL DEFAULT 'ACTIVE',
  "owner_user_id" UUID,
  "folder" TEXT NOT NULL,
  "pending_delete_at" TIMESTAMP(3),
  "deleting_at" TIMESTAMP(3),
  "deleted_at" TIMESTAMP(3),
  "last_job_id" UUID,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "storage_object_lifecycles_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "storage_object_lifecycles_object_key_key"
  ON "storage_object_lifecycles"("object_key");

CREATE INDEX "storage_object_lifecycles_status_updated_at_idx"
  ON "storage_object_lifecycles"("status", "updated_at");

CREATE INDEX "storage_object_lifecycles_owner_user_id_status_idx"
  ON "storage_object_lifecycles"("owner_user_id", "status");

-- Backfill SQL documentado para ops post-migrate (NO ejecutar automáticamente aquí
-- por restricción D.12.2 "No realizar backfill real" en esta fase de código):
-- INSERT INTO "storage_object_lifecycles" ("id","object_key","status","owner_user_id","folder")
-- SELECT gen_random_uuid(), ua."object_key", 'ACTIVE', ua."owner_user_id",
--        split_part(ua."object_key", '/', 1)
-- FROM "upload_assets" ua
-- ON CONFLICT ("object_key") DO NOTHING;

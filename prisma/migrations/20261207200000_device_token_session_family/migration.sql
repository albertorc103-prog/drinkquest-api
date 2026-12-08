-- FASE 6.3.7C.3.2 / SEC-7A-09 FCM: vinculación DeviceToken ↔ familia de sesión (fid).
-- Aditivo y reversible. No backfill: filas existentes quedan con family_id NULL.
-- No ejecutar contra bases reales en esta fase (solo versionado).

ALTER TABLE "device_tokens" ADD COLUMN IF NOT EXISTS "family_id" UUID;

CREATE INDEX IF NOT EXISTS "device_tokens_family_id_idx" ON "device_tokens"("family_id");

CREATE INDEX IF NOT EXISTS "device_tokens_user_id_family_id_idx" ON "device_tokens"("user_id", "family_id");

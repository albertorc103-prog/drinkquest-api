#!/usr/bin/env node
/**
 * Guard de entorno Cloud IT (E.4.7).
 * Verifica aislamiento antes de arrancar API o harness.
 * No imprime secretos.
 */
import { assertPostgresItIdentity, PINNED_IT_PG_DB } from './fase6-3-7e4-7-it-pg-identity.mjs';
import {
  assertRedisItIdentity,
  PINNED_REDIS_IT_PRIVATE_HOST,
} from './fase6-3-7e4-3-redis-it-identity.mjs';

function truthy(v) {
  return ['1', 'true', 'yes', 'on'].includes(String(v || '').toLowerCase());
}

function falsyOrUnset(v) {
  if (v == null || v === '') return true;
  return ['0', 'false', 'no', 'off'].includes(String(v).toLowerCase());
}

/**
 * @returns {{ ok: true, report: object } | never}
 */
export function assertCloudItEnvironment(env = process.env) {
  const report = { checks: [] };
  const fail = (code) => {
    throw new Error(code);
  };

  if (!truthy(env.DRINKQUEST_IT_ENV)) fail('it_env_required');
  report.checks.push('DRINKQUEST_IT_ENV=1');

  const instanceId = String(env.DRINKQUEST_IT_INSTANCE_ID || '').trim();
  if (!/^it-0[12]$/.test(instanceId)) fail('it_instance_id_invalid');
  report.checks.push(`instance=${instanceId}`);

  // Side effects off
  if (!truthy(env.SKIP_DB_SEED)) fail('skip_db_seed_required');
  if (!truthy(env.SKIP_CATALOG_SYNC)) fail('skip_catalog_sync_required');
  if (truthy(env.DRINKQUEST_IT_MIGRATE_ON_BOOT)) fail('migrate_on_boot_must_be_off');
  if (truthy(env.SEED_ADMIN_RESET_PASSWORD)) fail('seed_admin_reset_blocked');
  if (!falsyOrUnset(env.MAIL_ENABLED) && truthy(env.MAIL_ENABLED)) {
    fail('mail_must_be_disabled');
  }
  report.checks.push('seed_catalog_migrate_mail_safe');

  // No prod bootstrap repair
  if (truthy(env.RENDER_BOOTSTRAP_REPAIR_SAAS)) fail('bootstrap_repair_saas_blocked');

  // Stripe live markers (secret o restricted). IT admite sk_test_ / rk_test_ vía E.9.
  const stripeKey = String(env.STRIPE_SECRET_KEY || env.STRIPE_API_KEY || '');
  if (stripeKey.startsWith('sk_live_') || stripeKey.startsWith('rk_live_')) {
    fail('stripe_live_key_blocked');
  }

  // JWT must exist (values not logged)
  if (!env.JWT_ACCESS_SECRET || String(env.JWT_ACCESS_SECRET).length < 16) {
    fail('jwt_access_secret_required');
  }
  if (!env.JWT_REFRESH_SECRET || String(env.JWT_REFRESH_SECRET).length < 16) {
    fail('jwt_refresh_secret_required');
  }
  report.checks.push('jwt_present');

  // PostgreSQL IT
  const pgHostPin = String(env.DRINKQUEST_IT_PG_HOST_PIN || '').trim().toLowerCase();
  if (!pgHostPin) fail('pg_host_pin_required');
  const pgUserPin = String(env.DRINKQUEST_IT_PG_USER_PIN || '').trim();
  const pg = assertPostgresItIdentity(env.DATABASE_URL, {
    expectedHost: pgHostPin,
    expectedDb: env.DRINKQUEST_IT_PG_DB_PIN || PINNED_IT_PG_DB,
    // Opcional: IT-01 E.9.6 fija drinkquest_test_v2; IT-02 SHA antiguo puede omitir el pin.
    expectedUser: pgUserPin || undefined,
  });
  report.checks.push(`pg_ok host_fp=${pg.hostFp} db=${pg.db} user_fp=${pg.userFp}`);

  // Redis IT private
  const mode = String(env.DRINKQUEST_IT_REDIS_MODE || 'private').trim().toLowerCase();
  if (mode !== 'private') fail('redis_mode_must_be_private_on_cloud_it');
  const redisHostPin = String(
    env.DRINKQUEST_IT_REDIS_HOST_PIN || PINNED_REDIS_IT_PRIVATE_HOST,
  ).trim().toLowerCase();
  const redisServiceId = String(
    env.DRINKQUEST_IT_REDIS_SERVICE_ID || PINNED_REDIS_IT_PRIVATE_HOST,
  ).trim();
  const redisUrl = env.DRINKQUEST_REDIS_IT_URL || env.REDIS_URL;
  const redis = assertRedisItIdentity(redisUrl, {
    mode: 'private',
    expectedHost: redisHostPin,
    expectedServiceId: redisServiceId,
  });
  report.checks.push(`redis_ok host=${redis.host} service_fp=${redis.serviceIdFp} tls=${redis.tlsRequired}`);

  // Workers de outbox — ambos obligatorios off en Cloud IT
  requireWorkerDisabled(
    env,
    'DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER',
    'storage_deletion_worker_disable_flag',
    fail,
  );
  requireWorkerDisabled(
    env,
    'DRINKQUEST_IT_DISABLE_SUBSCRIPTION_CANCELLATION_WORKER',
    'subscription_cancellation_worker_disable_flag',
    fail,
  );
  report.checks.push('storage_deletion_worker_disabled');
  report.checks.push('subscription_cancellation_worker_disabled');

  report.instanceId = instanceId;
  report.ok = true;
  return report;
}

function requireWorkerDisabled(env, key, prefix, fail) {
  const disableRaw = String(env[key] ?? '').trim();
  if (!disableRaw) fail(`${prefix}_required`);
  const disableNorm = disableRaw.toLowerCase();
  if (!['1', 'true', 'yes', 'on'].includes(disableNorm)) {
    fail(`${prefix}_must_be_truthy`);
  }
}

export function isHarnessRunAuthorized(env = process.env) {
  return truthy(env.DRINKQUEST_IT_REDIS_TEST_AUTHORIZED)
    && truthy(env.DRINKQUEST_IT_RUN_REDIS_HARNESS);
}

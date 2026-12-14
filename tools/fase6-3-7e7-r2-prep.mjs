#!/usr/bin/env node
/**
 * Preparación E.7 Cloudflare R2 IT. Offline por defecto.
 * No crea buckets, no crea tokens, no conecta R2 y no imprime secretos.
 */
import { pathToFileURL } from 'node:url';

export const IT_BUCKET = 'drinkquest-integration-test';
export const FIXTURE_EMAIL_DOMAIN = 'it.drinkquest.invalid';
export const FIXTURE_PREFIX = 'e7.';
export const HISTORICAL_PENDING_EXPECTED = 6;
export const HISTORICAL_PENDING_PREFIX = 'avatars/it-';
export const PROD_BUCKET_DENY = Object.freeze(['drinkquest', 'drinkquest-prod', 'drinkquest-production']);

export const REQUIRED_IT_STORAGE_ENV = Object.freeze([
  'MINIO_ENDPOINT',
  'MINIO_PORT',
  'MINIO_USE_SSL',
  'MINIO_REGION',
  'MINIO_BUCKET',
  'MINIO_PUBLIC_URL',
  'MINIO_ROOT_USER',
  'MINIO_ROOT_PASSWORD',
  'STORAGE_LIFECYCLE_ENFORCE',
  'DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER',
]);

export const E7_CASES = Object.freeze([
  { id: 'E7-UP', case: 'upload_and_read' },
  { id: 'E7-LIFE', case: 'lifecycle_active_pending_delete_deleting_deleted' },
  { id: 'E7-PHYS', case: 'physical_deletion' },
  { id: 'E7-REF', case: 'referenced_object_protection' },
  { id: 'E7-DEF', case: 'deferred_still_referenced' },
  { id: 'E7-RACE', case: 'attach_delete_concurrency' },
  { id: 'E7-RETRY', case: 'worker_failure_and_retry' },
  { id: 'E7-ISO', case: 'third_party_object_isolation' },
  { id: 'E7-CLEAN', case: 'fixture_only_cleanup' },
  { id: 'E7-PEND', case: 'preserve_six_historical_pending_jobs' },
]);

function info(msg) {
  console.log(`[e7-r2-prep] ${msg}`);
}

export function assertItBucket(name) {
  const bucket = String(name || '').trim();
  if (bucket !== IT_BUCKET) {
    throw new Error('bucket_identity_rejected');
  }
  if (PROD_BUCKET_DENY.includes(bucket)) {
    throw new Error('prod_bucket_rejected');
  }
  return bucket;
}

export function isFixtureEmail(email) {
  return new RegExp(`^${FIXTURE_PREFIX.replace('.', '\\.')}[a-z0-9-]+\\.[a-z0-9-]+@${FIXTURE_EMAIL_DOMAIN.replace('.', '\\.')}$`).test(
    String(email || ''),
  );
}

export function buildFixtureEmail(runId, slot) {
  const email = `${FIXTURE_PREFIX}${runId}.${slot}@${FIXTURE_EMAIL_DOMAIN}`;
  if (!isFixtureEmail(email)) throw new Error('fixture_email_invalid');
  return email;
}

export function isHistoricalPendingJob(job) {
  const key = String(job?.objectKey || '');
  return String(job?.status || '') === 'PENDING' && key.startsWith(HISTORICAL_PENDING_PREFIX);
}

export function assertHistoricalPendingPreserved(before, after) {
  const histBefore = before.filter(isHistoricalPendingJob);
  const histAfter = after.filter(isHistoricalPendingJob);
  if (histBefore.length !== HISTORICAL_PENDING_EXPECTED) {
    throw new Error('historical_pending_count_unexpected');
  }
  if (histAfter.length !== HISTORICAL_PENDING_EXPECTED) {
    throw new Error('historical_pending_not_preserved');
  }
  const beforeIds = histBefore.map((j) => j.id).sort().join(',');
  const afterIds = histAfter.map((j) => j.id).sort().join(',');
  if (beforeIds !== afterIds) throw new Error('historical_pending_ids_changed');
  return true;
}

export function canCleanupObject(objectKey, fixtureOwnerIds) {
  const key = String(objectKey || '');
  if (!key || key.includes('..') || key.startsWith(HISTORICAL_PENDING_PREFIX)) return false;
  const owner = key.split('/')[1] || '';
  return fixtureOwnerIds.has(owner);
}

export function assertStorageEnvShape(env) {
  assertItBucket(env.MINIO_BUCKET);
  if (String(env.DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER || '') !== '1') {
    throw new Error('storage_worker_must_stay_disabled');
  }
  if (String(env.STORAGE_LIFECYCLE_ENFORCE || '1') === '0') {
    throw new Error('lifecycle_enforce_required');
  }
  const endpoint = String(env.MINIO_ENDPOINT || '');
  if (endpoint && !endpoint.endsWith('.r2.cloudflarestorage.com')) {
    throw new Error('endpoint_must_be_r2');
  }
  return true;
}

export function plannedBucketCreate() {
  return {
    method: 'POST',
    url: 'https://api.cloudflare.com/client/v4/accounts/{account_id}/r2/buckets',
    body: { name: IT_BUCKET, storageClass: 'Standard' },
    permission: 'Workers R2 Storage Write',
    creates: false,
    note: 'La creación queda bloqueada en esta fase. El token de objetos no puede crear buckets.',
  };
}

export function plannedObjectToken() {
  return {
    permission: 'Object Read & Write',
    permissionGroup: 'Workers R2 Storage Bucket Item Write',
    resource: `com.cloudflare.edge.r2.bucket.{account_id}_default_${IT_BUCKET}`,
    scope: 'exclusively this bucket',
    mapsTo: ['MINIO_ROOT_USER', 'MINIO_ROOT_PASSWORD'],
    creates: false,
  };
}

export function assertCreateNotAuthorized(env = process.env) {
  if (String(env.DRINKQUEST_IT_R2_CREATE_AUTHORIZED || '') === '1') {
    throw new Error('create_not_allowed_in_preparation');
  }
  return true;
}

export function runOffline() {
  assertItBucket(IT_BUCKET);
  let rejected = false;
  try {
    assertItBucket('drinkquest');
  } catch {
    rejected = true;
  }
  if (!rejected) throw new Error('prod_bucket_must_fail');

  const email = buildFixtureEmail('run1', 'a');
  if (!isFixtureEmail(email)) throw new Error('fixture_email');
  if (isFixtureEmail('user@example.com')) throw new Error('foreign_email_accepted');

  const owners = new Set(['fixture-owner']);
  if (!canCleanupObject('avatars/fixture-owner/abc.png', owners)) throw new Error('fixture_cleanup_rejected');
  if (canCleanupObject('avatars/other-owner/abc.png', owners)) throw new Error('foreign_cleanup_allowed');
  if (canCleanupObject('avatars/it-legacy/avatar.png', owners)) throw new Error('historical_cleanup_allowed');

  const historical = Array.from({ length: 6 }, (_, i) => ({
    id: `hist-${i}`,
    status: 'PENDING',
    objectKey: `avatars/it-${i}/avatar.png`,
  }));
  assertHistoricalPendingPreserved(historical, historical.map((j) => ({ ...j })));

  assertStorageEnvShape({
    MINIO_BUCKET: IT_BUCKET,
    MINIO_ENDPOINT: 'example.r2.cloudflarestorage.com',
    DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER: '1',
    STORAGE_LIFECYCLE_ENFORCE: '1',
  });

  let workerRejected = false;
  try {
    assertStorageEnvShape({
      MINIO_BUCKET: IT_BUCKET,
      DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER: '0',
      STORAGE_LIFECYCLE_ENFORCE: '1',
    });
  } catch {
    workerRejected = true;
  }
  if (!workerRejected) throw new Error('enabled_worker_must_fail');

  assertCreateNotAuthorized({});
  const plan = plannedBucketCreate();
  if (plan.body.name !== IT_BUCKET || plan.creates !== false) throw new Error('create_plan');
  const token = plannedObjectToken();
  if (!token.resource.endsWith(IT_BUCKET) || token.creates !== false) throw new Error('token_plan');
  if (E7_CASES.length !== 10) throw new Error('case_count');
  if (REQUIRED_IT_STORAGE_ENV.length < 8) throw new Error('env_list');

  info('bucket_identity=PASS');
  info('fixture_guards=PASS');
  info('historical_pending_preserve=PASS');
  info('cleanup_isolation=PASS');
  info('worker_stays_disabled=PASS');
  info('create_blocked=PASS');
  info(`cases=${E7_CASES.map((c) => c.id).join(',')}`);
  info('OFFLINE_E7_R2_PREP=PASS');
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  try {
    if (process.argv.includes('--live')) {
      console.error('[e7-r2-prep] FAIL: live_not_authorized_in_preparation');
      process.exit(1);
    }
    runOffline();
  } catch (err) {
    console.error(`[e7-r2-prep] FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

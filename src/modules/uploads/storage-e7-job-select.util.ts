const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const E7_HISTORICAL_PENDING_PREFIX = 'avatars/it-';
export const E7_MAX_AUTHORIZED_JOBS = 25;
export const E7_IT_BUCKET = 'drinkquest-integration-test';
export const E7_FIXTURE_ATTEST_REASON = 'e7_fixture_attestation';
export const E7_FIXTURE_DISPLAY_NAME = 'E7 Fixture';
export const E7_FIXTURE_EMAIL_RE =
  /^e7\.[a-z0-9-]+\.[a-z0-9-]+@it\.drinkquest\.invalid$/;

export function isE7FixtureEmail(email: string): boolean {
  return E7_FIXTURE_EMAIL_RE.test(String(email || '').trim().toLowerCase());
}

export function isE7FixtureIdentity(user: {
  email?: string | null;
  displayName?: string | null;
  role?: string | null;
}): boolean {
  return (
    isE7FixtureEmail(String(user.email || '')) &&
    String(user.displayName || '') === E7_FIXTURE_DISPLAY_NAME &&
    String(user.role || '') === 'USER'
  );
}

export function e7FixtureMarkerKey(ownerId: string): string {
  return `avatars/${String(ownerId || '').trim().toLowerCase()}/e7-fixture`;
}

export function isE7FixtureMarkerJob(job: { objectKey?: string; reason?: string }): boolean {
  return (
    String(job.reason || '') === E7_FIXTURE_ATTEST_REASON ||
    String(job.objectKey || '').replace(/^\//, '').endsWith('/e7-fixture')
  );
}

export function normalizeFixtureOwnerIds(ids: string[]): string[] {
  const unique = [...new Set((ids || []).map((id) => String(id || '').trim().toLowerCase()))];
  if (unique.length === 0) throw new Error('fixture_owner_ids_required');
  if (unique.length > E7_MAX_AUTHORIZED_JOBS) throw new Error('fixture_owner_ids_limit');
  if (unique.some((id) => !isE7Uuid(id))) throw new Error('fixture_owner_id_invalid');
  return unique;
}

export type E7JobCandidate = {
  id: string;
  objectKey: string;
  formerUserId: string | null;
  status: string;
};

export function isE7Uuid(value: string): boolean {
  return UUID_RE.test(String(value || '').trim());
}

export function normalizeAuthorizedJobIds(ids: string[]): string[] {
  const unique = [...new Set((ids || []).map((id) => String(id || '').trim().toLowerCase()))];
  if (unique.length === 0) throw new Error('authorized_job_ids_required');
  if (unique.length > E7_MAX_AUTHORIZED_JOBS) throw new Error('authorized_job_ids_limit');
  if (unique.some((id) => !isE7Uuid(id))) throw new Error('authorized_job_id_invalid');
  return unique;
}

export function isHistoricalStorageJob(objectKey: string): boolean {
  return String(objectKey || '').replace(/^\//, '').startsWith(E7_HISTORICAL_PENDING_PREFIX);
}

export function assertJobSelectableForE7(
  job: E7JobCandidate | null | undefined,
  fixtureOwnerIds: Set<string>,
): void {
  if (!job) throw new Error('authorized_job_missing');
  if (isHistoricalStorageJob(job.objectKey)) throw new Error('historical_job_rejected');
  const owner = String(job.formerUserId || '').toLowerCase();
  if (!owner || !fixtureOwnerIds.has(owner)) throw new Error('foreign_job_rejected');
  const segment = job.objectKey.replace(/^\//, '').split('/').filter(Boolean)[1] || '';
  if (segment && segment.toLowerCase() !== owner) throw new Error('job_owner_scope_mismatch');
  if (!['PENDING', 'FAILED', 'DEFERRED'].includes(job.status)) {
    throw new Error('authorized_job_status_rejected');
  }
}

export function assertE7ProcessGate(env: NodeJS.ProcessEnv = process.env): void {
  if (String(env.DRINKQUEST_IT_ENV || '') !== '1') throw new Error('e7_process_not_it');
  if (String(env.DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER || '') !== '1') {
    throw new Error('e7_process_requires_worker_disabled');
  }
  const token = String(env.DRINKQUEST_IT_E7_PROCESS_TOKEN || '');
  if (!token) throw new Error('e7_process_token_absent');
  if (token.length < 32) throw new Error('e7_process_token_weak');
  if (String(env.MINIO_BUCKET || '') !== E7_IT_BUCKET) throw new Error('e7_bucket_required');
}

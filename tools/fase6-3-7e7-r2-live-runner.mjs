#!/usr/bin/env node
/**
 * Runner live E.7. No imprime secretos. No procesa jobs PENDING históricos.
 * El worker global permanece apagado. Solo procesa IDs E.7 autorizados.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import {
  E7_CASES,
  IT_BUCKET,
  assertItBucket,
  buildFixtureEmail,
  canCleanupObject,
} from './fase6-3-7e7-r2-prep.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASES = Object.freeze({
  'it-01': 'https://drinkquest-api-integration-test-01.onrender.com',
  'it-02': 'https://drinkquest-api-integration-test-02.onrender.com',
});

function info(msg) {
  console.log(`[e7-r2-live] ${msg}`);
}
function fail(msg) {
  console.error(`[e7-r2-live] FAIL: ${msg}`);
  process.exit(1);
}

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function passwordFor(runId) {
  const h = createHash('sha256').update(`e7:${runId}:${randomBytes(8).toString('hex')}`).digest('hex');
  return `It${h.slice(0, 18)}!a`;
}

async function requestJson(base, method, path, opts = {}) {
  const started = Date.now();
  const headers = { ...(opts.headers || {}) };
  let body = opts.body;
  if (body && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  const res = await fetch(`${base}${path}`, { method, headers, body });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, ms: Date.now() - started };
}

function tokenOf(res) {
  const body = res?.json || {};
  return {
    access: body.accessToken || body.access_token || body.data?.accessToken || '',
    id: body.user?.id || body.data?.user?.id || body.id || '',
  };
}

function s3() {
  assertItBucket(process.env.MINIO_BUCKET);
  return new S3Client({
    region: 'auto',
    endpoint: `https://${process.env.MINIO_ENDPOINT}`,
    forcePathStyle: true,
    credentials: {
      accessKeyId: process.env.MINIO_ROOT_USER,
      secretAccessKey: process.env.MINIO_ROOT_PASSWORD,
    },
  });
}

async function objectExists(client, key) {
  try {
    await client.send(new HeadObjectCommand({ Bucket: IT_BUCKET, Key: key }));
    return true;
  } catch (err) {
    const status = err?.$metadata?.httpStatusCode;
    if (status === 404 || err?.name === 'NotFound' || err?.name === 'NoSuchKey') return false;
    throw err;
  }
}

async function processTokenHeaders() {
  return {
    'x-drinkquest-e7-process': String(process.env.DRINKQUEST_IT_E7_PROCESS_TOKEN || ''),
    'Content-Type': 'application/json',
  };
}

async function resolveJobs(base, objectKeys, fixtureOwnerIds) {
  const res = await requestJson(base, 'POST', '/api/v1/internal/e7/storage-jobs/resolve', {
    headers: await processTokenHeaders(),
    body: { objectKeys, fixtureOwnerIds },
  });
  return { status: res.status, jobIds: res.json?.jobIds || [] };
}

async function processJobs(base, jobIds, fixtureOwnerIds) {
  return requestJson(base, 'POST', '/api/v1/internal/e7/storage-jobs/process', {
    headers: await processTokenHeaders(),
    body: { jobIds, fixtureOwnerIds },
  });
}

async function jobStatus(base, objectKey, fixtureOwnerIds) {
  return requestJson(base, 'POST', '/api/v1/internal/e7/storage-jobs/status', {
    headers: await processTokenHeaders(),
    body: { objectKey, fixtureOwnerIds },
  });
}

async function preservation(base, fixtureOwnerIds) {
  return requestJson(base, 'POST', '/api/v1/internal/e7/storage-jobs/preservation', {
    headers: await processTokenHeaders(),
    body: { fixtureOwnerIds },
  });
}

async function resolveOwnerJobs(base, fixtureOwnerIds) {
  return requestJson(base, 'POST', '/api/v1/internal/e7/storage-jobs/resolve-owners', {
    headers: await processTokenHeaders(),
    body: { fixtureOwnerIds },
  });
}

async function uploadAvatar(base, access) {
  const form = new FormData();
  form.append('folder', 'avatars');
  form.append('file', new Blob([PNG], { type: 'image/png' }), 'e7.png');
  return requestJson(base, 'POST', '/api/v1/uploads/direct', {
    headers: { Authorization: `Bearer ${access}` },
    body: form,
  });
}

async function register(base, email, password) {
  return requestJson(base, 'POST', '/api/v1/auth/register', {
    body: {
      email,
      password,
      displayName: 'E7 Fixture',
      role: 'USER',
      birthDate: '1990-06-18',
    },
  });
}

async function prepareFixture(base, userId) {
  if (!userId) return false;
  const headers = await processTokenHeaders();
  const verified = await requestJson(base, 'POST', '/api/v1/internal/e7/storage-jobs/verify-fixture', {
    headers,
    body: { userId },
  });
  if (verified.status !== 200 && verified.status !== 201) return false;
  const attested = await requestJson(base, 'POST', '/api/v1/internal/e7/storage-jobs/attest', {
    headers,
    body: { fixtureOwnerIds: [userId] },
  });
  return attested.status === 200 || attested.status === 201;
}

async function meId(base, access) {
  const me = await requestJson(base, 'GET', '/api/v1/users/me', {
    headers: { Authorization: `Bearer ${access}` },
  });
  const body = me.json || {};
  return body.id || body.data?.id || body.user?.id || '';
}

export function assertLiveGates(env = process.env) {
  if (String(env.DRINKQUEST_IT_R2_E7_AUTHORIZED || '') !== '1') {
    throw new Error('DRINKQUEST_IT_R2_E7_AUTHORIZED=1 requerido');
  }
  if (String(env.DRINKQUEST_IT_R2_E7_EXECUTE || '') !== '1') {
    throw new Error('DRINKQUEST_IT_R2_E7_EXECUTE=1 requerido');
  }
  assertItBucket(env.MINIO_BUCKET || '');
  if (String(env.DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER || '') !== '1') {
    throw new Error('storage_worker_must_stay_disabled');
  }
  if (!env.DRINKQUEST_IT_E7_PROCESS_TOKEN) throw new Error('e7_process_token_absent');
  return E7_CASES;
}

async function runLive() {
  assertLiveGates(process.env);
  const runId = `r${Date.now().toString(36)}`;
  const results = [];
  const created = [];
  const owners = new Set();
  const client = s3();
  const push = (row) => {
    results.push(row);
    info(`${row.id} verdict=${row.ok ? 'PASS' : row.blocked ? 'BLOCKED' : 'FAIL'} status=${row.status ?? ''}`);
  };
  let beforeSnap = null;

  try {
    const snap = await preservation(BASES['it-01'], []);
    beforeSnap = snap.json || null;
    if (snap.status >= 400 || !beforeSnap) {
      push({ id: 'E7-PEND', ok: false, status: snap.status, reason: 'preservation_snapshot_unavailable' });
    }
    const emailA = buildFixtureEmail(runId, 'a');
    const emailB = buildFixtureEmail(runId, 'b');
    const passA = passwordFor(`${runId}-a`);
    const passB = passwordFor(`${runId}-b`);
    const regA = await register(BASES['it-01'], emailA, passA);
    const regB = await register(BASES['it-02'], emailB, passB);
    created.push({ email: emailA, password: passA, base: BASES['it-01'] });
    created.push({ email: emailB, password: passB, base: BASES['it-02'] });
    const a = tokenOf(regA);
    const b = tokenOf(regB);
    const idA = a.id || (a.access ? await meId(BASES['it-01'], a.access) : '');
    const idB = b.id || (b.access ? await meId(BASES['it-02'], b.access) : '');
    if (idA) owners.add(idA);
    if (idB) owners.add(idB);
    if (idA) await prepareFixture(BASES['it-01'], idA);
    if (idB) await prepareFixture(BASES['it-02'], idB);

    const up = a.access ? await uploadAvatar(BASES['it-01'], a.access) : { status: 0, json: null, ms: 0 };
    if (up.status === 403) {
      push({ id: 'E7-UP', ok: false, blocked: true, status: up.status, reason: 'email_not_verified_or_forbidden' });
    } else {
      const key = up.json?.key || '';
      const exists = key ? await objectExists(client, key) : false;
      let readOk = false;
      if (exists) {
        const got = await client.send(new GetObjectCommand({ Bucket: IT_BUCKET, Key: key }));
        readOk = Boolean(got.Body);
      }
      const life = key ? await jobStatus(BASES['it-01'], key, [idA]) : { json: null };
      push({
        id: 'E7-UP',
        status: up.status,
        ms: up.ms,
        exists,
        readOk,
        lifecycle: life.json?.lifecycleStatus || null,
        ok: (up.status === 200 || up.status === 201) && exists && readOk,
      });
      push({
        id: 'E7-LIFE',
        lifecycle: life.json?.lifecycleStatus || null,
        ok: life.json?.lifecycleStatus === 'ACTIVE',
      });

      const iso = b.access && up.json?.id
        ? await requestJson(BASES['it-02'], 'DELETE', `/api/v1/uploads/${up.json.id}`, {
            headers: { Authorization: `Bearer ${b.access}` },
          })
        : { status: 0 };
      const stillThere = key ? await objectExists(client, key) : false;
      push({
        id: 'E7-ISO',
        status: iso.status,
        ok: (iso.status === 403 || iso.status === 404) && stillThere,
      });

      if (key && up.json?.publicUrl && idA) {
        const attached = await requestJson(BASES['it-01'], 'PATCH', '/api/v1/users/me', {
          headers: { Authorization: `Bearer ${a.access}` },
          body: { avatarUrl: up.json.publicUrl },
        });
        const delRef = await requestJson(BASES['it-01'], 'DELETE', `/api/v1/uploads/${up.json.id}`, {
          headers: { Authorization: `Bearer ${a.access}` },
        });
        const resolvedRef = await resolveJobs(BASES['it-01'], [key], [idA]);
        const processedRef = resolvedRef.jobIds.length
          ? await processJobs(BASES['it-01'], resolvedRef.jobIds, [idA])
          : { status: 0, json: null };
        const refState = await jobStatus(BASES['it-01'], key, [idA]);
        const refExists = await objectExists(client, key);
        push({
          id: 'E7-REF',
          attachStatus: attached.status,
          deleteStatus: delRef.status,
          processStatus: processedRef.status,
          selected: processedRef.json?.selected || [],
          exists: refExists,
          ok: refExists && (processedRef.json?.selected || []).every((id) => resolvedRef.jobIds.includes(id)),
        });
        push({
          id: 'E7-DEF',
          jobStatus: refState.json?.jobStatus || null,
          lastError: refState.json?.lastError || null,
          lifecycle: refState.json?.lifecycleStatus || null,
          ok:
            refExists &&
            (refState.json?.jobStatus === 'DEFERRED' ||
              String(refState.json?.lastError || '').startsWith('still_referenced')),
        });

        await requestJson(BASES['it-01'], 'PATCH', '/api/v1/users/me', {
          headers: { Authorization: `Bearer ${a.access}` },
          body: { avatarUrl: null },
        });
        const deferredId = resolvedRef.jobIds[0];
        if (deferredId && refState.json?.jobStatus === 'DEFERRED') {
          const requeue = await requestJson(BASES['it-01'], 'POST', '/api/v1/internal/e7/storage-jobs/requeue', {
            headers: await processTokenHeaders(),
            body: { jobId: deferredId, fixtureOwnerIds: [idA] },
          });
          const retried = requeue.status === 200 || requeue.status === 201
            ? await processJobs(BASES['it-01'], [deferredId], [idA])
            : { status: requeue.status, json: null };
          const afterRetry = await jobStatus(BASES['it-01'], key, [idA]);
          const goneAfterRetry = !(await objectExists(client, key));
          push({
            id: 'E7-RETRY',
            status: requeue.status,
            processStatus: retried.status,
            selected: retried.json?.selected || [],
            lifecycle: afterRetry.json?.lifecycleStatus || null,
            gone: goneAfterRetry,
            ok:
              (requeue.status === 200 || requeue.status === 201) &&
              goneAfterRetry &&
              afterRetry.json?.lifecycleStatus === 'DELETED' &&
              (retried.json?.selected || []).every((id) => id === deferredId),
          });
        } else {
          push({ id: 'E7-RETRY', ok: false, reason: 'deferred_authorized_job_absent' });
        }
      }

      const emailC = buildFixtureEmail(runId, 'c');
      const passC = passwordFor(`${runId}-c`);
      const regC = await register(BASES['it-01'], emailC, passC);
      created.push({ email: emailC, password: passC, base: BASES['it-01'] });
      const c = tokenOf(regC);
      const idC = c.id || (c.access ? await meId(BASES['it-01'], c.access) : '');
      if (idC) owners.add(idC);
      if (idC) await prepareFixture(BASES['it-01'], idC);
      const upC = c.access ? await uploadAvatar(BASES['it-01'], c.access) : { status: 0, json: null };
      const keyC = upC.json?.key || '';
      if (keyC && upC.json?.id) {
        const race = await Promise.all([
          requestJson(BASES['it-01'], 'PATCH', '/api/v1/users/me', {
            headers: { Authorization: `Bearer ${c.access}` },
            body: { avatarUrl: upC.json.publicUrl },
          }),
          requestJson(BASES['it-01'], 'DELETE', `/api/v1/uploads/${upC.json.id}`, {
            headers: { Authorization: `Bearer ${c.access}` },
          }),
        ]);
        const resolvedC = await resolveJobs(BASES['it-01'], [keyC], [idC]);
        if (resolvedC.jobIds.length) await processJobs(BASES['it-01'], resolvedC.jobIds, [idC]);
        const stateC = await jobStatus(BASES['it-01'], keyC, [idC]);
        const existsC = await objectExists(client, keyC);
        const protectedOrDeleted =
          (existsC && stateC.json?.lifecycleStatus !== 'DELETED') ||
          (!existsC && stateC.json?.lifecycleStatus === 'DELETED');
        push({
          id: 'E7-RACE',
          statuses: race.map((r) => r.status),
          lifecycle: stateC.json?.lifecycleStatus || null,
          exists: existsC,
          ok: protectedOrDeleted && stateC.json?.lifecycleStatus !== 'ACTIVE',
        });
      } else {
        push({ id: 'E7-RACE', ok: false, status: upC.status });
      }

      const emailD = buildFixtureEmail(runId, 'd');
      const passD = passwordFor(`${runId}-d`);
      const regD = await register(BASES['it-02'], emailD, passD);
      created.push({ email: emailD, password: passD, base: BASES['it-02'] });
      const d = tokenOf(regD);
      const idD = d.id || (d.access ? await meId(BASES['it-02'], d.access) : '');
      if (idD) owners.add(idD);
      if (idD) await prepareFixture(BASES['it-02'], idD);
      const upD = d.access ? await uploadAvatar(BASES['it-02'], d.access) : { status: 0, json: null };
      const keyD = upD.json?.key || '';
      if (keyD && upD.json?.id) {
        const before = await jobStatus(BASES['it-02'], keyD, [idD]);
        await requestJson(BASES['it-02'], 'DELETE', `/api/v1/uploads/${upD.json.id}`, {
          headers: { Authorization: `Bearer ${d.access}` },
        });
        const pending = await jobStatus(BASES['it-02'], keyD, [idD]);
        const resolvedD = await resolveJobs(BASES['it-02'], [keyD], [idD]);
        const foreignAttempt = resolvedD.jobIds.length
          ? await processJobs(BASES['it-02'], resolvedD.jobIds, [idA || '00000000-0000-4000-8000-000000000000'])
          : { status: 0 };
        const processedD = resolvedD.jobIds.length
          ? await processJobs(BASES['it-02'], resolvedD.jobIds, [idD])
          : { status: 0, json: null };
        const after = await jobStatus(BASES['it-02'], keyD, [idD]);
        const gone = !(await objectExists(client, keyD));
        push({
          id: 'E7-PHYS',
          before: before.json?.lifecycleStatus || null,
          pending: pending.json?.lifecycleStatus || null,
          after: after.json?.lifecycleStatus || null,
          gone,
          selected: processedD.json?.selected || [],
          foreignRejected: foreignAttempt.status === 400 || foreignAttempt.status === 403,
          ok: gone && after.json?.lifecycleStatus === 'DELETED' && (processedD.json?.selected || []).length === resolvedD.jobIds.length,
        });

        if (resolvedD.jobIds[0]) {
          const completedRequeue = await requestJson(BASES['it-02'], 'POST', '/api/v1/internal/e7/storage-jobs/requeue', {
            headers: await processTokenHeaders(),
            body: { jobId: resolvedD.jobIds[0], fixtureOwnerIds: [idD] },
          });
          if (completedRequeue.status !== 400) {
            push({ id: 'E7-RETRY', ok: false, status: completedRequeue.status, reason: 'completed_job_requeued' });
          }
        }
      } else {
        push({ id: 'E7-PHYS', ok: false, status: upD.status });
      }
    }

    if (!results.some((row) => row.id === 'E7-RETRY')) {
      push({ id: 'E7-RETRY', ok: false, reason: 'retry_not_exercised' });
    }
  } finally {
    for (const fx of created) {
      try {
        const login = await requestJson(fx.base, 'POST', '/api/v1/auth/login', {
          body: { email: fx.email, password: fx.password },
        });
        const tok = tokenOf(login);
        if (tok.access) {
          await requestJson(fx.base, 'POST', '/api/v1/users/me/delete', {
            headers: { Authorization: `Bearer ${tok.access}` },
            body: { password: fx.password },
          });
        }
      } catch {
        // La limpieza de cuenta no debe ampliarse a objetos ajenos.
      }
    }
    const listedOwners = [...owners];
    let cleaned = 0;
    if (listedOwners.length) {
      const owned = await resolveOwnerJobs(BASES['it-01'], listedOwners);
      const ids = (owned.json?.jobIds || []).filter(Boolean);
      if (ids.length) {
        const processed = await processJobs(BASES['it-01'], ids.slice(0, 25), listedOwners);
        cleaned = (processed.json?.selected || []).length;
      }
    }
    if (listedOwners.length) {
      await requestJson(BASES['it-01'], 'POST', '/api/v1/internal/e7/storage-jobs/cleanup-markers', {
        headers: await processTokenHeaders(),
        body: { fixtureOwnerIds: listedOwners },
      });
    }
    const afterSnap = (await preservation(BASES['it-01'], listedOwners)).json || null;
    const preserved =
      Boolean(beforeSnap) &&
      Boolean(afterSnap) &&
      beforeSnap.historicalPendingCount === 6 &&
      afterSnap.historicalPendingCount === 6 &&
      beforeSnap.historicalFingerprint === afterSnap.historicalFingerprint &&
      beforeSnap.foreignFingerprint === afterSnap.foreignFingerprint;
    push({
      id: 'E7-PEND',
      historicalPendingBefore: beforeSnap?.historicalPendingCount ?? null,
      historicalPendingAfter: afterSnap?.historicalPendingCount ?? null,
      foreignUnchanged: beforeSnap?.foreignFingerprint === afterSnap?.foreignFingerprint,
      ok: preserved,
    });
    push({
      id: 'E7-CLEAN',
      ok: listedOwners.every((id) => canCleanupObject(`avatars/${id}/x.png`, owners)),
      owners: listedOwners.length,
      cleaned,
    });
    client.destroy();
  }

  const counts = { PASS: 0, FAIL: 0, BLOCKED: 0 };
  for (const row of results) {
    if (row.blocked) counts.BLOCKED += 1;
    else if (row.ok) counts.PASS += 1;
    else counts.FAIL += 1;
  }
  const dir = join(ROOT, 'logs');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'e7-r2-live-results.json'),
    JSON.stringify({ runId, results, counts, finishedAt: new Date().toISOString() }, null, 2),
  );
  info(`LIVE_DONE pass=${counts.PASS} fail=${counts.FAIL} blocked=${counts.BLOCKED}`);
  if (counts.FAIL || counts.BLOCKED) process.exit(2);
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  if (!process.argv.includes('--live')) {
    console.log('[e7-r2-live] mode=prepared live_not_executed=PASS');
    console.log(`[e7-r2-live] cases=${E7_CASES.map((c) => c.id).join(',')}`);
    process.exit(0);
  }
  runLive().catch((err) => fail(err instanceof Error ? err.message : String(err)));
}

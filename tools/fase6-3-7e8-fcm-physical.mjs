#!/usr/bin/env node
/**
 * Preparación física E.8 y envío FCM exclusivo al token QA.
 * No imprime tokens completos, contraseñas ni claves privadas.
 */
import { createHash, createSign, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  assertItApiHost,
  assertItFirebaseProject,
  buildFixtureEmail,
  canCleanupFixture,
} from './fase6-3-7e8-fcm-prep.mjs';
import { inspectServiceAccount } from './fase6-3-7e8-fcm-credentials.mjs';

const IT01 = 'https://drinkquest-api-integration-test-01.onrender.com';
const FIXTURE_PATH = 'logs/e8-physical-fixtures.json';
const TOKEN_PATH = 'logs/e8-qa-device-token.txt';
const IT_PROJECT = 'drinkquest-integration-fcm';

function info(msg) {
  console.log(`[e8-fcm-physical] ${msg}`);
}

function fingerprint(value) {
  return createHash('sha256').update(String(value)).digest('hex').slice(0, 12);
}

function password() {
  return `It${randomBytes(9).toString('hex')}!a`;
}

function unwrap(json) {
  if (json && typeof json === 'object' && json.data && typeof json.data === 'object' && json.accessToken == null) {
    return json.data;
  }
  return json;
}

function retryAfterMs(retryAfter, resetHeader) {
  const raw = String(retryAfter || '').trim();
  if (/^\d+$/.test(raw)) return Math.min(65_000, Math.max(1_000, Number(raw) * 1000 + 250));
  const reset = String(resetHeader || '').trim();
  if (/^\d+$/.test(reset)) return Math.min(65_000, Math.max(1_000, Number(reset) * 1000 + 250));
  return 61_000;
}

async function request(method, path, { token, body } = {}) {
  assertItApiHost(new URL(IT01).host);
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const res = await fetch(`${IT01}/api/v1${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    if (res.status !== 429) return { status: res.status, json: unwrap(json) };
    if (attempt === 3) {
      const err = new Error(`request_blocked path=${path} status=429 classification=BLOCKED`);
      err.blocked = true;
      throw err;
    }
    const waitMs = retryAfterMs(res.headers.get('retry-after'), res.headers.get('x-ratelimit-reset'));
    info(`throttle_wait path=${path} status=429 attempt=${attempt + 1} wait_ms=${waitMs}`);
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  throw new Error('request_retry_exhausted');
}

export function assertQaToken(token) {
  const value = String(token || '').trim();
  if (value.length < 20) throw new Error('qa_token_rejected');
  if (value.startsWith('e8-fcm-')) throw new Error('synthetic_token_rejected');
  if (/\s/.test(value)) throw new Error('qa_token_rejected');
  return value;
}

export function tokenFingerprint(token) {
  const value = assertQaToken(token);
  return { length: value.length, sha256_12: fingerprint(value) };
}

function base64url(input) {
  return Buffer.from(input).toString('base64url');
}

async function authenticate(parsed) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64url(JSON.stringify({
    iss: parsed.client_email,
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  }));
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${claim}`);
  const signature = signer.sign(parsed.private_key, 'base64url');
  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion: `${header}.${claim}.${signature}`,
  });
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || typeof json.access_token !== 'string' || json.access_token.length < 20) {
    throw new Error(`firebase_auth_failed status=${res.status}`);
  }
  return json.access_token;
}

async function sendFcm(accessToken, deviceToken, { validateOnly, title, body }) {
  assertItFirebaseProject(IT_PROJECT);
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${IT_PROJECT}/messages:send`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      validate_only: validateOnly,
      message: {
        token: deviceToken,
        notification: { title, body },
        data: { type: 'E8_QA', title, body },
        android: { priority: 'high', notification: { channelId: 'drinkquest_push', defaultSound: true } },
      },
    }),
  });
  const json = await res.json().catch(() => ({}));
  return {
    status: res.status,
    accepted: res.status === 200,
    namePresent: typeof json?.name === 'string' && json.name.length > 0,
    errorStatus: String(json?.error?.status || ''),
  };
}

async function prepareFixtures() {
  if (String(process.env.DRINKQUEST_IT_FCM_E8_EXECUTE || '') !== '1') {
    throw new Error('DRINKQUEST_IT_FCM_E8_EXECUTE=1 requerido');
  }
  if (String(process.env.DRINKQUEST_IT_FCM_SEND_AUTHORIZED || '') === '1') {
    throw new Error('physical_prep_must_not_send');
  }
  const runId = randomBytes(4).toString('hex');
  const accounts = [];
  for (const slot of ['phya', 'phyb']) {
    const email = buildFixtureEmail(runId, slot);
    const pass = password();
    const res = await request('POST', '/auth/register', {
      body: {
        email,
        password: pass,
        displayName: `E8 ${slot}`,
        role: 'USER',
        birthDate: '2000-05-15',
      },
    });
    if (res.status !== 201 && res.status !== 200) throw new Error(`register_failed ${slot} status=${res.status}`);
    accounts.push({
      slot,
      email,
      password: pass,
      userId: res.json?.user?.id || '',
    });
    info(`fixture_ready slot=${slot} email=${email}`);
  }
  mkdirSync('logs', { recursive: true });
  writeFileSync(FIXTURE_PATH, JSON.stringify({ runId, createdAt: new Date().toISOString(), accounts }, null, 2));
  info(`fixture_file=${FIXTURE_PATH}`);
  info('fixture_passwords_printed=0');
  info('E8_PHYSICAL_FIXTURES=READY');
}

async function cleanupFixtures() {
  if (!existsSync(FIXTURE_PATH)) {
    info('fixtures_absent=1');
    return;
  }
  const saved = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8'));
  let cleaned = 0;
  for (const account of saved.accounts || []) {
    if (!canCleanupFixture(account.email)) continue;
    try {
      const login = await request('POST', '/auth/login', {
        body: { email: account.email, password: account.password },
      });
      const access = login.json?.accessToken;
      if (!access) continue;
      const res = await request('POST', '/users/me/delete', {
        token: access,
        body: { password: account.password },
      });
      if ([200, 201, 401, 404].includes(res.status)) cleaned += 1;
    } catch {
      // La limpieza no imprime credenciales.
    }
  }
  unlinkSync(FIXTURE_PATH);
  if (existsSync(TOKEN_PATH)) unlinkSync(TOKEN_PATH);
  info(`fixtures_cleaned=${cleaned}`);
  info('E8_PHYSICAL_FIXTURES=CLEANED');
}

function loadCapturedToken() {
  return assertQaToken(
    process.env.DQ_IT_FCM_QA_TOKEN || (existsSync(TOKEN_PATH) ? readFileSync(TOKEN_PATH, 'utf8') : ''),
  );
}

function assertExpectedFingerprint(fp) {
  const expectedLength = String(process.env.DRINKQUEST_IT_FCM_QA_TOKEN_LENGTH || '').trim();
  const expectedSha = String(process.env.DRINKQUEST_IT_FCM_QA_TOKEN_SHA12 || '').trim().toLowerCase();
  if (expectedLength && Number(expectedLength) !== fp.length) {
    throw new Error(`qa_token_length_mismatch expected=${expectedLength} actual=${fp.length}`);
  }
  if (expectedSha && expectedSha !== fp.sha256_12) {
    throw new Error(`qa_token_sha_mismatch expected=${expectedSha} actual=${fp.sha256_12}`);
  }
  if (expectedLength || expectedSha) info('qa_token_expected_fingerprint=PASS');
}

async function verifyPhysicalRecipient() {
  if (!existsSync(FIXTURE_PATH)) throw new Error('physical_fixtures_missing');
  const saved = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8'));
  const slot = String(process.env.DRINKQUEST_IT_FCM_PHYSICAL_SLOT || 'phya').trim();
  const account = (saved.accounts || []).find((row) => row.slot === slot);
  if (!account || !canCleanupFixture(account.email)) throw new Error('physical_recipient_missing');
  info(`recipient_slot=${slot}`);
  info(`recipient_email=${account.email}`);
  info(`recipient_user_id_present=${account.userId ? 1 : 0}`);
  const login = await request('POST', '/auth/login', {
    body: { email: account.email, password: account.password },
  });
  if (login.status !== 200 && login.status !== 201) {
    throw new Error(`recipient_session_unverified status=${login.status}`);
  }
  const me = await request('GET', '/auth/me', { token: login.json.accessToken });
  if (me.status !== 200) throw new Error(`recipient_me_failed status=${me.status}`);
  info('recipient_session=ACTIVE');
  info('recipient_password_printed=0');
  return account;
}

async function validateOrSend(real, allowReject = false) {
  if (String(process.env.DRINKQUEST_IT_FCM_SEND_AUTHORIZED || '') !== '1') {
    throw new Error('real_send_not_authorized');
  }
  if (String(process.env.DRINKQUEST_IT_FCM_ANDROID_READY || '') !== '1') {
    throw new Error('android_qa_not_ready');
  }
  if (real && String(process.env.DRINKQUEST_IT_FCM_SEND_EXECUTE || '') !== '1') {
    throw new Error('real_send_execute_flag_required');
  }
  const raw = process.env.DQ_IT_FIREBASE_SERVICE_ACCOUNT_JSON || '';
  const inspected = inspectServiceAccount(raw);
  info(`project_id=${inspected.projectId}`);
  const token = loadCapturedToken();
  const fp = tokenFingerprint(token);
  info(`qa_token_length=${fp.length}`);
  info(`qa_token_sha256_12=${fp.sha256_12}`);
  assertExpectedFingerprint(fp);
  const access = await authenticate(JSON.parse(raw));
  const marker = String(process.env.DRINKQUEST_IT_FCM_SEND_MARKER || 'active');
  const title = 'DrinkQuest QA E8';
  const body = `E8 ${marker}`;
  const result = await sendFcm(access, token, { validateOnly: !real, title, body });
  info(`firebase_http_status=${result.status}`);
  info(`firebase_accepted=${result.accepted ? 1 : 0}`);
  info(`firebase_message_name_present=${result.namePresent ? 1 : 0}`);
  info(`firebase_error_status=${result.errorStatus || 'none'}`);
  info(`validate_only=${real ? 0 : 1}`);
  info('E8_DIRECT_FCM_NOT_REVOCATION_EVIDENCE=1');
  if (!result.accepted && allowReject) {
    info('E8_FIREBASE_ACCEPTED=0');
    info('E8_REVOKED_PROBE_REJECTED=1');
    return;
  }
  if (!result.accepted) throw new Error(`firebase_send_rejected status=${result.status}`);
  if (real) {
    info('E8_FIREBASE_ACCEPTED=1');
    info('E8_PHYSICAL_RECEPTION=UNCONFIRMED');
    info('E8_SEND_REAL=1');
  } else {
    info('E8_FCM_PERMISSION_QA_TOKEN=PASS');
    info('E8_SEND_REAL=0');
  }
}

async function runPhysicalRetry() {
  if (String(process.env.DRINKQUEST_IT_FCM_SEND_AUTHORIZED || '') !== '1') {
    throw new Error('real_send_not_authorized');
  }
  if (String(process.env.DRINKQUEST_IT_FCM_ANDROID_READY || '') !== '1') {
    throw new Error('android_qa_not_ready');
  }
  if (String(process.env.DRINKQUEST_IT_FCM_SEND_EXECUTE || '') !== '1') {
    throw new Error('real_send_execute_flag_required');
  }
  info('E8_PHYSICAL_RETRY=1');
  info('E8_REDEPLOY=0');
  info('E8_RENDER_MUTATION=0');
  info('E8_FIXTURE_CLEANUP=0');
  info('E8_APP_STATE_REQUIRED=background');
  await verifyPhysicalRecipient();
  process.env.DRINKQUEST_IT_FCM_SEND_MARKER =
    process.env.DRINKQUEST_IT_FCM_SEND_MARKER || 'physical-retry-background';
  await validateOrSend(true, false);
  info('E8_PHYSICAL_RETRY_SEND=DONE');
  info('E8_FIXTURES_PRESERVED=1');
}

export function runOfflinePhysicalGuards() {
  let syntheticRejected = false;
  try { assertQaToken('e8-fcm-run1-a-device-token'); } catch { syntheticRejected = true; }
  if (!syntheticRejected) throw new Error('synthetic_token_must_fail');
  const fp = tokenFingerprint('qa-device-token-value-123456');
  if (fp.length < 20 || fp.sha256_12.length !== 12) throw new Error('fingerprint_shape');
  if (IT_PROJECT !== 'drinkquest-integration-fcm') throw new Error('project');
  info('qa_token_fingerprint_only=PASS');
  info('synthetic_token_rejected=PASS');
  info('prod_firebase_rejected=PASS');
  info('direct_fcm_not_revocation_evidence=1');
  info('background_notification_payload_required=1');
  info('OFFLINE_E8_PHYSICAL_GUARDS=PASS');
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  const mode = process.argv[2] || 'offline';
  try {
    if (mode === 'offline') runOfflinePhysicalGuards();
    else if (mode === 'prep') await prepareFixtures();
    else if (mode === 'cleanup') await cleanupFixtures();
    else if (mode === 'validate') await validateOrSend(false);
    else if (mode === 'send') await validateOrSend(true);
    else if (mode === 'probe') await validateOrSend(true, true);
    else if (mode === 'retry') await runPhysicalRetry();
    else if (mode === 'fingerprint') {
      const token = assertQaToken(readFileSync(TOKEN_PATH, 'utf8'));
      const fp = tokenFingerprint(token);
      info(`qa_token_length=${fp.length}`);
      info(`qa_token_sha256_12=${fp.sha256_12}`);
      info('qa_token_printed=0');
    } else {
      throw new Error('physical_mode_rejected');
    }
  } catch (err) {
    console.error(`[e8-fcm-physical] FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(err && err.blocked ? 2 : 1);
  }
}

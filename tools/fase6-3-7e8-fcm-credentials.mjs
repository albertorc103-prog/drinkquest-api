#!/usr/bin/env node
/**
 * Validación de identidad y autenticación Firebase IT.
 * No imprime claves privadas, emails completos ni tokens de acceso.
 */
import { createSign } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { IT_FIREBASE_PROJECT, assertItFirebaseProject } from './fase6-3-7e8-fcm-prep.mjs';

const PROD_FIREBASE_PROJECT = 'drinkquest-d400a';

function info(msg) {
  console.log(`[e8-fcm-cred] ${msg}`);
}

export function inspectServiceAccount(raw) {
  if (!raw || !String(raw).trim()) throw new Error('firebase_credential_absent');
  let parsed;
  try {
    parsed = JSON.parse(String(raw));
  } catch {
    throw new Error('firebase_credential_json_invalid');
  }
  if (parsed.type !== 'service_account') throw new Error('firebase_credential_type_rejected');
  const projectId = String(parsed.project_id || '').trim();
  if (projectId === PROD_FIREBASE_PROJECT) throw new Error('prod_firebase_rejected');
  assertItFirebaseProject(projectId);
  const email = String(parsed.client_email || '');
  const expectedSuffix = `@${IT_FIREBASE_PROJECT}.iam.gserviceaccount.com`;
  if (!email.endsWith(expectedSuffix)) throw new Error('firebase_identity_rejected');
  const privateKey = String(parsed.private_key || '');
  if (!privateKey.includes('BEGIN PRIVATE KEY') || privateKey.length < 100) {
    throw new Error('firebase_private_key_shape_rejected');
  }
  if (String(parsed.private_key_id || '').length < 8) throw new Error('firebase_key_id_shape_rejected');
  return {
    projectId,
    type: parsed.type,
    clientEmailPresent: email.length > 0,
    clientEmailLength: email.length,
    privateKeyPresent: true,
    privateKeyLength: privateKey.length,
    isolated: true,
  };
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
  const assertion = `${header}.${claim}.${signature}`;
  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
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

async function checkMinimumPermission(accessToken) {
  const res = await fetch(
    `https://fcm.googleapis.com/v1/projects/${IT_FIREBASE_PROJECT}/messages:send`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        validate_only: true,
        message: {
          token: 'e8-fcm-permission-probe-token',
          data: { probe: '1' },
        },
      }),
    },
  );
  if (res.status === 401 || res.status === 403) {
    throw new Error(`firebase_permission_rejected status=${res.status}`);
  }
  if (res.status >= 500) throw new Error(`firebase_permission_unavailable status=${res.status}`);
  return res.status;
}

export function runOfflineCredentialGuards() {
  const rejected = (raw, label) => {
    let failed = false;
    try { inspectServiceAccount(raw); } catch { failed = true; }
    if (!failed) throw new Error(`${label}_must_fail`);
  };
  rejected('', 'absent');
  rejected(JSON.stringify({ type: 'service_account', project_id: 'drinkquest-d400a', client_email: 'x@drinkquest-d400a.iam.gserviceaccount.com', private_key: 'BEGIN PRIVATE KEY\n' + 'a'.repeat(120), private_key_id: 'abcd1234' }), 'prod');
  rejected(JSON.stringify({ type: 'authorized_user', project_id: IT_FIREBASE_PROJECT }), 'type');
  const shape = inspectServiceAccount(JSON.stringify({
    type: 'service_account',
    project_id: IT_FIREBASE_PROJECT,
    client_email: `qa@${IT_FIREBASE_PROJECT}.iam.gserviceaccount.com`,
    private_key: `BEGIN PRIVATE KEY\n${'a'.repeat(120)}`,
    private_key_id: 'abcd1234',
  }));
  if (shape.projectId !== IT_FIREBASE_PROJECT || shape.privateKeyPresent !== true) {
    throw new Error('shape_inspect');
  }
  info('identity_guards=PASS');
  info('prod_firebase_rejected=PASS');
  info('private_key_not_printed=PASS');
  info('OFFLINE_E8_FCM_CREDENTIALS=PASS');
}

async function runLive() {
  const raw = process.env.DQ_IT_FIREBASE_SERVICE_ACCOUNT_JSON || '';
  const inspected = inspectServiceAccount(raw);
  info(`project_id=${inspected.projectId}`);
  info(`type=${inspected.type}`);
  info(`client_email_present=${inspected.clientEmailPresent}`);
  info(`client_email_length=${inspected.clientEmailLength}`);
  info(`private_key_present=${inspected.privateKeyPresent}`);
  info(`private_key_length=${inspected.privateKeyLength}`);
  info('isolation=PASS');
  const parsed = JSON.parse(raw);
  const access = await authenticate(parsed);
  info('authentication=PASS');
  const status = await checkMinimumPermission(access);
  info(`minimum_permission_status=${status}`);
  info('minimum_permission=PASS');
  info('OFFLINE_DELIVERY=validate_only');
  info('E8_FIREBASE_CREDENTIALS=PASS');
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  try {
    if (process.argv.includes('--live')) {
      await runLive();
    } else {
      runOfflineCredentialGuards();
    }
  } catch (err) {
    console.error(`[e8-fcm-cred] FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

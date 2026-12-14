#!/usr/bin/env node
/**
 * Preparación E.8 Firebase FCM IT. Offline por defecto.
 * No crea proyectos, no crea credenciales y no envía notificaciones.
 */
import { pathToFileURL } from 'node:url';

export const IT_FIREBASE_PROJECT = 'drinkquest-integration-fcm';
export const IT_ANDROID_PACKAGE = 'com.drinkquest.app.it';
export const FIXTURE_EMAIL_DOMAIN = 'it.drinkquest.invalid';
export const FIXTURE_PREFIX = 'e8.';
export const SYNTHETIC_TOKEN_PREFIX = 'e8-fcm-';
export const PROD_FIREBASE_DENY = Object.freeze([
  'drinkquest',
  'drinkquest-prod',
  'drinkquest-production',
  'drinkquest-placeholder',
]);
export const PROD_API_HOST = 'drinkquest-api.onrender.com';
export const IT_API_HOSTS = Object.freeze([
  'drinkquest-api-integration-test-01.onrender.com',
  'drinkquest-api-integration-test-02.onrender.com',
]);

export const E8_CASES = Object.freeze([
  { id: 'E8-REG', layer: 'backend', case: 'register_and_update_fcm_token' },
  { id: 'E8-BIND', layer: 'backend', case: 'bind_user_and_session_family' },
  { id: 'E8-LO', layer: 'backend', case: 'individual_logout_clears_family_token' },
  { id: 'E8-LOA', layer: 'backend', case: 'logout_all_clears_user_tokens' },
  { id: 'E8-PWD', layer: 'backend', case: 'password_change_and_reset_clear_tokens' },
  { id: 'E8-DEL', layer: 'backend', case: 'account_deletion_clears_tokens' },
  { id: 'E8-SW', layer: 'backend', case: 'same_device_user_switch_reassigns_token' },
  { id: 'E8-BAD', layer: 'backend', case: 'invalid_and_expired_tokens_rejected' },
  { id: 'E8-PRIV', layer: 'backend', case: 'private_notification_protection' },
  { id: 'E8-DIST', layer: 'backend', case: 'distributed_revocation_it01_it02' },
  { id: 'E8-SEND', layer: 'fcm', case: 'real_fcm_send_to_qa_fixture_only' },
  { id: 'E8-AND', layer: 'android', case: 'physical_android_reception' },
  { id: 'E8-FAIL', layer: 'backend', case: 'transient_failure_and_cleanup' },
]);

function info(msg) {
  console.log(`[e8-fcm-prep] ${msg}`);
}

export function assertItFirebaseProject(projectId) {
  const id = String(projectId || '').trim();
  if (id !== IT_FIREBASE_PROJECT) throw new Error('firebase_project_rejected');
  if (PROD_FIREBASE_DENY.includes(id)) throw new Error('prod_firebase_rejected');
  return id;
}

export function assertItApiHost(host) {
  const value = String(host || '').trim().toLowerCase();
  if (value === PROD_API_HOST || value.includes('drinkquest-api.onrender.com')) {
    throw new Error('prod_api_rejected');
  }
  if (!IT_API_HOSTS.includes(value)) throw new Error('api_host_rejected');
  return value;
}

export function isFixtureEmail(email) {
  return /^e8\.[a-z0-9-]+\.[a-z0-9-]+@it\.drinkquest\.invalid$/.test(String(email || ''));
}

export function buildFixtureEmail(runId, slot) {
  const email = `${FIXTURE_PREFIX}${runId}.${slot}@${FIXTURE_EMAIL_DOMAIN}`;
  if (!isFixtureEmail(email)) throw new Error('fixture_email_invalid');
  return email;
}

export function buildSyntheticToken(runId, slot) {
  const token = `${SYNTHETIC_TOKEN_PREFIX}${runId}-${slot}-device-token`;
  if (token.length < 20) throw new Error('synthetic_token_short');
  return token;
}

export function canCleanupFixture(email) {
  return isFixtureEmail(email);
}

export function assertCreateNotAuthorized(env = process.env) {
  if (String(env.DRINKQUEST_IT_FCM_CREATE_AUTHORIZED || '') === '1') {
    throw new Error('create_not_allowed_in_preparation');
  }
  return true;
}

export function assertSendNotAuthorized(env = process.env) {
  if (String(env.DRINKQUEST_IT_FCM_SEND_AUTHORIZED || '') === '1') {
    throw new Error('send_not_allowed_in_preparation');
  }
  return true;
}

export function plannedFirebaseProject() {
  return {
    projectId: IT_FIREBASE_PROJECT,
    androidPackage: IT_ANDROID_PACKAGE,
    plan: 'Spark',
    creates: false,
    productionSeparated: true,
  };
}

export function runOffline() {
  assertItFirebaseProject(IT_FIREBASE_PROJECT);
  let prodRejected = false;
  try {
    assertItFirebaseProject('drinkquest-production');
  } catch {
    prodRejected = true;
  }
  if (!prodRejected) throw new Error('prod_firebase_must_fail');

  assertItApiHost(IT_API_HOSTS[0]);
  let apiRejected = false;
  try {
    assertItApiHost(PROD_API_HOST);
  } catch {
    apiRejected = true;
  }
  if (!apiRejected) throw new Error('prod_api_must_fail');

  const email = buildFixtureEmail('run1', 'a');
  if (!isFixtureEmail(email)) throw new Error('fixture_email');
  if (isFixtureEmail('user@example.com')) throw new Error('foreign_email_accepted');
  if (!canCleanupFixture(email)) throw new Error('fixture_cleanup_rejected');
  if (canCleanupFixture('user@example.com')) throw new Error('foreign_cleanup_allowed');

  const token = buildSyntheticToken('run1', 'a');
  if (!token.startsWith(SYNTHETIC_TOKEN_PREFIX)) throw new Error('synthetic_token');

  assertCreateNotAuthorized({});
  assertSendNotAuthorized({});
  const plan = plannedFirebaseProject();
  if (plan.creates !== false || plan.projectId !== IT_FIREBASE_PROJECT) throw new Error('create_plan');
  if (E8_CASES.length !== 13) throw new Error('case_count');
  if (!E8_CASES.some((c) => c.layer === 'backend')) throw new Error('backend_layer');
  if (!E8_CASES.some((c) => c.layer === 'fcm')) throw new Error('fcm_layer');
  if (!E8_CASES.some((c) => c.layer === 'android')) throw new Error('android_layer');

  info('firebase_project_guard=PASS');
  info('prod_api_guard=PASS');
  info('fixture_guards=PASS');
  info('synthetic_token_guard=PASS');
  info('create_blocked=PASS');
  info('send_blocked=PASS');
  info(`cases=${E8_CASES.map((c) => c.id).join(',')}`);
  info('OFFLINE_E8_FCM_PREP=PASS');
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  try {
    if (process.argv.includes('--live')) {
      console.error('[e8-fcm-prep] FAIL: live_not_authorized_in_preparation');
      process.exit(1);
    }
    runOffline();
  } catch (err) {
    console.error(`[e8-fcm-prep] FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

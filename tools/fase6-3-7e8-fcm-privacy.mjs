#!/usr/bin/env node
/**
 * Privacidad FCM E.8 vía FcmService real del backend (probe IT).
 * No usa envío directo Firebase como evidencia de revocación.
 * No imprime tokens, contraseñas ni claves.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  assertItApiHost,
  canCleanupFixture,
  isFixtureEmail,
} from './fase6-3-7e8-fcm-prep.mjs';

const IT01 = 'https://drinkquest-api-integration-test-01.onrender.com';
const FIXTURE_PATH = 'logs/e8-physical-fixtures.json';
const TOKEN_PATH = 'logs/e8-qa-device-token.txt';
const RESULT_PATH = 'logs/e8-privacy-final-results.json';
const PROBE_PREFIX = '/internal/e8/fcm-privacy';

function info(msg) {
  console.log(`[e8-fcm-privacy] ${msg}`);
}

function fingerprint(value) {
  return createHash('sha256').update(String(value)).digest('hex').slice(0, 12);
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

function privacyToken() {
  const token = String(process.env.DRINKQUEST_IT_E8_PRIVACY_PROCESS_TOKEN || '').trim();
  if (token.length < 32) throw new Error('privacy_process_token_absent');
  return token;
}

function loadFixtures() {
  if (!existsSync(FIXTURE_PATH)) throw new Error('physical_fixtures_missing');
  const saved = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8'));
  if (!saved?.runId || !Array.isArray(saved.accounts) || saved.accounts.length < 2) {
    throw new Error('physical_fixtures_incomplete');
  }
  for (const account of saved.accounts) {
    if (!canCleanupFixture(account.email) || !isFixtureEmail(account.email)) {
      throw new Error('foreign_fixture_rejected');
    }
    if (!account.userId || !account.slot) throw new Error('fixture_fields_missing');
  }
  return saved;
}

function accountBySlot(saved, slot) {
  const account = (saved.accounts || []).find((row) => row.slot === slot);
  if (!account) throw new Error(`fixture_slot_missing slot=${slot}`);
  return account;
}

async function request(method, path, { token, body, privacy } = {}) {
  assertItApiHost(new URL(IT01).host);
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  if (privacy) headers['x-drinkquest-e8-privacy-process'] = privacyToken();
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
    if (attempt === 3) throw new Error(`request_blocked path=${path} status=429`);
    const waitMs = retryAfterMs(res.headers.get('retry-after'), res.headers.get('x-ratelimit-reset'));
    info(`throttle_wait path=${path} status=429 attempt=${attempt + 1} wait_ms=${waitMs}`);
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  throw new Error('request_retry_exhausted');
}

function buildMessageId(caseId) {
  const suffix = randomBytes(4).toString('hex');
  return `${caseId}-${suffix}`;
}

function appendResult(entry) {
  mkdirSync('logs', { recursive: true });
  let current = { cases: [] };
  if (existsSync(RESULT_PATH)) {
    try { current = JSON.parse(readFileSync(RESULT_PATH, 'utf8')); } catch { current = { cases: [] }; }
  }
  if (!Array.isArray(current.cases)) current.cases = [];
  current.cases.push({ ...entry, at: new Date().toISOString() });
  current.updatedAt = new Date().toISOString();
  writeFileSync(RESULT_PATH, JSON.stringify(current, null, 2));
}

export function runOfflinePrivacyGuards() {
  if (!isFixtureEmail('e8.run1.phya@it.drinkquest.invalid')) throw new Error('fixture_email_shape');
  if (isFixtureEmail('user@example.com')) throw new Error('foreign_email_accepted');
  const id = buildMessageId('E8-P1');
  if (!/^E8-P1-[a-z0-9]{8}$/i.test(id)) throw new Error('message_id_shape');
  info('probe_path=/api/v1/internal/e8/fcm-privacy');
  info('invocation=FcmService.sendToUserReported');
  info('direct_fcm_revocation_evidence=0');
  info('negative_results_invoke_fcmservice=1');
  info('fixture_uuid_allowlist_required=1');
  info('negative_results_not_simulated=1');
  info('unique_message_ids=1');
  info('firebase_acceptance_separated=1');
  info('physical_reception_separated=1');
  info('recipient_exclusion_separated=1');
  info('absence_confirmation_separated=1');
  info('OFFLINE_E8_PRIVACY_GUARDS=PASS');
}

async function runIdentity() {
  const saved = loadFixtures();
  info(`fixture_run_id=${saved.runId}`);
  info(`fixture_count=${saved.accounts.length}`);
  for (const account of saved.accounts) {
    info(`fixture_slot=${account.slot}`);
    info(`fixture_email=${account.email}`);
    info(`fixture_user_id_present=${account.userId ? 1 : 0}`);
    const verified = await request('POST', `${PROBE_PREFIX}/verify-fixture`, {
      privacy: true,
      body: { userId: account.userId },
    });
    if (verified.status !== 200 && verified.status !== 201) {
      throw new Error(`verify_fixture_failed slot=${account.slot} status=${verified.status}`);
    }
    if (!verified.json?.authorized) throw new Error(`fixture_not_authorized slot=${account.slot}`);
    info(`fixture_authorized slot=${account.slot} email_fp=${verified.json.emailFingerprint}`);
  }
  info('E8_PRIVACY_FIXTURE_IDENTITY=PASS');
}

async function runAssociate(slot) {
  const saved = loadFixtures();
  const account = accountBySlot(saved, slot);
  const login = await request('POST', '/auth/login', {
    body: { email: account.email, password: account.password },
  });
  if (login.status !== 200 && login.status !== 201) {
    throw new Error(`associate_login_failed slot=${slot} status=${login.status}`);
  }
  info(`associate_slot=${slot}`);
  info(`associate_session=ACTIVE`);
  const inspect = await request('POST', `${PROBE_PREFIX}/inspect`, {
    privacy: true,
    body: { userId: account.userId },
  });
  if (inspect.status !== 200 && inspect.status !== 201) {
    throw new Error(`associate_inspect_failed status=${inspect.status}`);
  }
  info(`fcm_enabled=${inspect.json?.enabled ? 1 : 0}`);
  info(`selected_count=${inspect.json?.selectedCount ?? 'na'}`);
  info(`token_fp=${(inspect.json?.tokenFingerprints || []).join(',') || 'none'}`);
  info(`family_fp=${(inspect.json?.familyFingerprints || []).join(',') || 'none'}`);
  info(`path=${inspect.json?.path || 'unknown'}`);
  if (!inspect.json?.enabled) throw new Error('fcm_not_enabled_on_process');
  if (Number(inspect.json?.selectedCount) < 1) throw new Error('active_token_not_associated');
  const expectedSha = String(process.env.DRINKQUEST_IT_FCM_QA_TOKEN_SHA12 || '').trim().toLowerCase();
  if (expectedSha) {
    const fps = inspect.json.tokenFingerprints || [];
    if (!fps.includes(expectedSha)) {
      throw new Error(`token_fp_mismatch expected=${expectedSha} actual=${fps.join(',')}`);
    }
    info('token_fp_matches_captured=PASS');
  }
  if (existsSync(TOKEN_PATH)) {
    const captured = readFileSync(TOKEN_PATH, 'utf8').trim();
    if (captured.length >= 20) {
      info(`captured_token_length=${captured.length}`);
      info(`captured_token_sha256_12=${fingerprint(captured)}`);
    }
  }
  info('E8_PRIVACY_TOKEN_ASSOCIATION=PASS');
  appendResult({
    step: 'associate',
    slot,
    selectedCount: inspect.json.selectedCount,
    tokenFingerprints: inspect.json.tokenFingerprints,
    familyFingerprints: inspect.json.familyFingerprints,
  });
  return inspect.json;
}

async function runInvoke(slot, caseId, { expectExclusion = false } = {}) {
  const saved = loadFixtures();
  const account = accountBySlot(saved, slot);
  const messageId = buildMessageId(caseId);
  info(`invoke_slot=${slot}`);
  info(`invoke_case=${caseId}`);
  info(`invoke_message_id=${messageId}`);
  info('invoke_path=FcmService.sendToUserReported');
  info('invoke_direct_fcm=0');
  const send = await request('POST', `${PROBE_PREFIX}/send`, {
    privacy: true,
    body: {
      userId: account.userId,
      messageId,
      title: `DrinkQuest QA ${caseId}`,
      text: messageId,
    },
  });
  if (send.status !== 200 && send.status !== 201) {
    throw new Error(`invoke_failed status=${send.status}`);
  }
  const report = send.json || {};
  info(`selected_count=${report.selectedCount ?? 'na'}`);
  info(`send_invoked=${report.sendInvoked ? 1 : 0}`);
  info(`success_count=${report.successCount ?? 0}`);
  info(`failure_count=${report.failureCount ?? 0}`);
  info(`token_fp=${(report.tokenFingerprints || []).join(',') || 'none'}`);
  info(`exclusion=${report.exclusion || 'none'}`);
  info(`path=${report.path || 'unknown'}`);
  if (expectExclusion) {
    if (Number(report.selectedCount) !== 0 || report.sendInvoked) {
      throw new Error(`exclusion_failed selected=${report.selectedCount} sendInvoked=${report.sendInvoked}`);
    }
    info('E8_FIREBASE_ACCEPTED=na');
    info('E8_RECIPIENT_EXCLUSION=PASS');
    info('E8_BACKEND_SEND_OMITTED_BY_SCRIPT=0');
  } else {
    if (Number(report.selectedCount) < 1 || !report.sendInvoked) {
      throw new Error(`delivery_selection_failed selected=${report.selectedCount} sendInvoked=${report.sendInvoked}`);
    }
    if (Number(report.successCount) < 1) {
      throw new Error(`firebase_accept_failed success=${report.successCount}`);
    }
    info('E8_FIREBASE_ACCEPTED=1');
    info('E8_PHYSICAL_RECEPTION=UNCONFIRMED');
  }
  appendResult({
    step: expectExclusion ? 'exclude' : 'send',
    slot,
    caseId,
    messageId,
    selectedCount: report.selectedCount,
    sendInvoked: report.sendInvoked,
    successCount: report.successCount,
    failureCount: report.failureCount,
    tokenFingerprints: report.tokenFingerprints,
    exclusion: report.exclusion,
  });
  return { messageId, report };
}

async function runInspectExpectZero(slot) {
  const saved = loadFixtures();
  const account = accountBySlot(saved, slot);
  const inspect = await request('POST', `${PROBE_PREFIX}/inspect`, {
    privacy: true,
    body: { userId: account.userId },
  });
  if (inspect.status !== 200 && inspect.status !== 201) {
    throw new Error(`inspect_failed status=${inspect.status}`);
  }
  info(`inspect_slot=${slot}`);
  info(`selected_count=${inspect.json?.selectedCount ?? 'na'}`);
  if (Number(inspect.json?.selectedCount) !== 0) {
    throw new Error(`revoked_token_still_selected count=${inspect.json?.selectedCount}`);
  }
  info('E8_FAMILY_SELECTION_EMPTY=PASS');
  appendResult({ step: 'inspect_zero', slot, selectedCount: 0 });
}

export function clearPrivacyResultFile() {
  if (existsSync(RESULT_PATH)) unlinkSync(RESULT_PATH);
  info('privacy_results_cleared=1');
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  const mode = process.argv[2] || 'offline';
  const slot = process.argv[3] || 'phya';
  const caseId = process.argv[4] || 'E8-P1';
  try {
    if (mode === 'offline') runOfflinePrivacyGuards();
    else if (mode === 'identity') await runIdentity();
    else if (mode === 'associate') await runAssociate(slot);
    else if (mode === 'send') await runInvoke(slot, caseId, { expectExclusion: false });
    else if (mode === 'exclude') await runInvoke(slot, caseId, { expectExclusion: true });
    else if (mode === 'inspect-zero') await runInspectExpectZero(slot);
    else if (mode === 'clear-results') clearPrivacyResultFile();
    else throw new Error('privacy_mode_rejected');
  } catch (err) {
    console.error(`[e8-fcm-privacy] FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

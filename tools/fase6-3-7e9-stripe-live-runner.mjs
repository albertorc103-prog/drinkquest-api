#!/usr/bin/env node
/**
 * Runner E.9 Stripe IT. Offline declara el plan.
 * --live queda bloqueado salvo autorización explícita posterior.
 * No cancela ni modifica customers/subs históricos (solo metadata e9.* de la corrida).
 */
import { pathToFileURL } from 'node:url';
import {
  AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID,
  AUTHORIZED_SHA_IT01,
  AUTHORIZED_SHA_IT02,
  AUTHORIZED_STRIPE_ACCOUNT_FP,
  AUTHORIZED_STRIPE_ACCOUNT_ID,
  COMMERCIAL_DECISIONS_OPEN,
  E9_CASES,
  E9_WEBHOOK_EVENT_GAP,
  E9_WEBHOOK_EVENTS_REQUIRED,
  FIXTURE_METADATA_RUN_KEY,
  FIXTURE_METADATA_SLOT_KEY,
  assertAuthorizedE9WebhookEndpointId,
  assertAuthorizedStripeAccountId,
  assertExecuteNotAuthorized,
  assertHistoricalResourceProtected,
  assertItApiHost,
  assertMutationsNotAuthorized,
  buildFixtureEmail,
  canCleanupFixture,
  isFixtureEmail,
} from './fase6-3-7e9-stripe-prep.mjs';

const BASES = Object.freeze({
  'it-01': 'https://drinkquest-api-integration-test-01.onrender.com',
  'it-02': 'https://drinkquest-api-integration-test-02.onrender.com',
});

function info(msg) {
  console.log(`[e9-stripe-live] ${msg}`);
}

export function assertLiveGates(env = process.env) {
  if (String(env.DRINKQUEST_IT_STRIPE_E9_AUTHORIZED || '') !== '1') {
    throw new Error('DRINKQUEST_IT_STRIPE_E9_AUTHORIZED=1 requerido');
  }
  if (String(env.DRINKQUEST_IT_STRIPE_E9_EXECUTE || '') !== '1') {
    throw new Error('DRINKQUEST_IT_STRIPE_E9_EXECUTE=1 requerido');
  }
  if (String(env.DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED || '') !== '1') {
    throw new Error('DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED=1 requerido');
  }
  assertItApiHost(new URL(BASES['it-01']).host);
  assertItApiHost(new URL(BASES['it-02']).host);
  return E9_CASES;
}

export function buildFixtureMetadata(runId, slot) {
  return {
    [FIXTURE_METADATA_RUN_KEY]: String(runId),
    [FIXTURE_METADATA_SLOT_KEY]: String(slot),
    dq_e9_fixture: '1',
  };
}

export function assertCleanupAllowed(resource, runId) {
  assertHistoricalResourceProtected(resource, runId);
  const email = String(resource?.email || resource?.metadata?.dq_e9_email || '');
  if (email && !canCleanupFixture(email) && !isFixtureEmail(email)) {
    throw new Error('cleanup_foreign_email_blocked');
  }
  return true;
}

export function runOfflineLiveGuards() {
  assertExecuteNotAuthorized({});
  assertMutationsNotAuthorized({});
  const meta = buildFixtureMetadata('abcd1234', 'bara');
  assertCleanupAllowed({ metadata: meta, email: buildFixtureEmail('abcd1234', 'bara') }, 'abcd1234');
  let blocked = false;
  try {
    assertCleanupAllowed({ metadata: { legacy: '1' } }, 'abcd1234');
  } catch {
    blocked = true;
  }
  if (!blocked) throw new Error('historical_cleanup_must_fail');

  assertAuthorizedStripeAccountId(AUTHORIZED_STRIPE_ACCOUNT_ID);
  assertAuthorizedE9WebhookEndpointId(AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID);
  if (E9_WEBHOOK_EVENTS_REQUIRED.length !== 8) throw new Error('live_runner_events_count');
  if (E9_WEBHOOK_EVENT_GAP.length !== 0) throw new Error('live_runner_event_gap_must_be_empty');

  info(`mode=prepared live_not_executed=PASS`);
  info(`cases=${E9_CASES.map((c) => c.id).join(',')}`);
  info(`commercial_decisions=${COMMERCIAL_DECISIONS_OPEN.map((d) => d.id).join(',')}`);
  info(`authorized_stripe_account_id=${AUTHORIZED_STRIPE_ACCOUNT_ID}`);
  info(`authorized_stripe_account_fp=${AUTHORIZED_STRIPE_ACCOUNT_FP}`);
  info(`authorized_e9_webhook_endpoint_id=${AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID}`);
  info(`webhook_events_required_count=${E9_WEBHOOK_EVENTS_REQUIRED.length}`);
  info('webhook_event_gap=none');
  info(`authorized_sha_it01=${AUTHORIZED_SHA_IT01}`);
  info(`authorized_sha_it02=${AUTHORIZED_SHA_IT02}`);
  info('fixture_metadata_required=1');
  info('historical_legend_subs_must_be_preserved=1');
  info('test_clocks_in_runner=0');
  info('e9_webhook_enable_only_during_execute=1');
  info('prod_webhook_must_stay_disabled=1');
  info('no_event_replay_to_production=1');
  info('OFFLINE_E9_STRIPE_LIVE_GUARDS=PASS');
}

export async function runLive(_env = process.env) {
  // Ejecución real se implementará/activará solo con GO explícito posterior.
  throw new Error('e9_live_not_enabled_in_this_window');
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  const mode = process.argv[2] || 'offline';
  try {
    if (mode === 'offline') runOfflineLiveGuards();
    else if (mode === '--live' || mode === 'live') await runLive(process.env);
    else throw new Error('live_runner_mode_rejected');
  } catch (err) {
    console.error(`[e9-stripe-live] FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

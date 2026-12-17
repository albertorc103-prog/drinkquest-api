#!/usr/bin/env node
/**
 * Validación de credenciales y precios Stripe Sandbox para E.9.
 * Offline: formas y allowlists (sk_test_ y rk_test_).
 * --check: solo lecturas cubiertas por Accounts/Products/Prices/Webhook Endpoints.
 * No imprime secretos. No muta recursos. No pide clave full-access ante 403.
 */
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import {
  AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID,
  AUTHORIZED_SHA_IT01,
  AUTHORIZED_SHA_IT02,
  AUTHORIZED_STRIPE_ACCOUNT_FP,
  AUTHORIZED_STRIPE_ACCOUNT_ID,
  E9_WEBHOOK_API_VERSION,
  E9_WEBHOOK_EVENTS,
  E9_WEBHOOK_EVENT_GAP,
  E9_WEBHOOK_NAME,
  EXPECTED_PRICES,
  IT01_WEBHOOK_URL,
  PROD_WEBHOOK_URL,
  accountIdFingerprint,
  assertAuthorizedE9WebhookEndpointId,
  assertAuthorizedStripeAccountId,
  assertItApiHost,
  assertLivemodeFalse,
  assertWebhookSecretShape,
  classifyStripeIntegrationKey,
} from './fase6-3-7e9-stripe-prep.mjs';

/** Lecturas usadas por credentials-check (alineadas a permisos rk actuales). */
export const CREDENTIALS_CHECK_READ_PATHS = Object.freeze([
  { path: '/account', permission: 'Accounts:read' },
  { path: '/prices/:id', permission: 'Prices:read' },
  { path: '/products/:id', permission: 'Products:read', optional: true },
  { path: '/webhook_endpoints', permission: 'WebhookEndpoints:read' },
]);

function info(msg) {
  console.log(`[e9-stripe-cred] ${msg}`);
}

function fingerprint(value) {
  return createHash('sha256').update(String(value)).digest('hex').slice(0, 12);
}

/**
 * Clasifica fallos HTTP de Stripe sin sugerir elevar a sk_test_ full-access.
 * @returns {'ok'|'credentials_invalid'|'permission_insufficient'|'resource_absent'|'upstream_error'|'subscription_managed_by_schedule'|'unexpected'}
 */
export function classifyStripeReadError(status, body) {
  const code = String(body?.error?.code || '').toLowerCase();
  const type = String(body?.error?.type || '').toLowerCase();
  const message = String(body?.error?.message || '').toLowerCase();
  if (status === 401 || code === 'api_key_expired' || type === 'authentication_error') {
    return 'credentials_invalid';
  }
  if (
    status === 403 ||
    code === 'out_of_scope' ||
    code === 'permission_error' ||
    message.includes('not allowed to access') ||
    message.includes('does not have access') ||
    message.includes('permission')
  ) {
    return 'permission_insufficient';
  }
  if (status === 404 || code === 'resource_missing') {
    return 'resource_absent';
  }
  if (status >= 500) return 'upstream_error';
  if (
    status === 400 &&
    (message.includes('subscription schedule') ||
      message.includes('managed by a subscription schedule') ||
      message.includes('managed by the subscription schedule') ||
      code === 'resource_already_exists' && message.includes('schedule'))
  ) {
    return 'subscription_managed_by_schedule';
  }
  if (status >= 400) return 'unexpected';
  return 'ok';
}

/** Diagnóstico sanitizado (sin secretos, PAN ni cuerpos de request). */
export function extractStripeErrorDiag(status, body) {
  const err = body && typeof body === 'object' ? body.error || {} : {};
  const rawMsg = String(err.message || '');
  const messageSanitized = rawMsg
    .replace(/\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]+/g, '[REDACTED_KEY]')
    .replace(/\bwhsec_[A-Za-z0-9]+/g, '[REDACTED_WHSEC]')
    .replace(/\b(?:tok|pm|card)_[A-Za-z0-9]+/gi, '[REDACTED_PM]')
    .replace(/\b\d{12,19}\b/g, '[REDACTED_DIGITS]')
    .replace(/[\r\n\u2028\u2029]+/g, ' ')
    .slice(0, 240);
  return {
    status: Number(status) || 0,
    type: String(err.type || ''),
    code: String(err.code || ''),
    param: String(err.param || ''),
    messageSanitized,
    requestId: String(err.request_id || body?.requestId || ''),
  };
}

export function formatStripeErrorLine(label, status, body) {
  const kind = classifyStripeReadError(status, body);
  const d = extractStripeErrorDiag(status, body);
  return (
    `stripe_request_failed label=${label} status=${d.status} class=${kind}` +
    ` type=${d.type || 'none'} code=${d.code || 'none'} param=${d.param || 'none'}` +
    ` msg=${d.messageSanitized || 'none'} request_id=${d.requestId || 'none'}`
  );
}

export function throwClassifiedStripeError(label, status, body) {
  const kind = classifyStripeReadError(status, body);
  const line = formatStripeErrorLine(label, status, body);
  if (kind === 'credentials_invalid') {
    throw new Error(`stripe_credentials_invalid label=${label} status=${status}`);
  }
  if (kind === 'permission_insufficient') {
    throw new Error(
      `stripe_permission_insufficient label=${label} status=${status} hint=grant_read_only_scope_not_full_secret`,
    );
  }
  if (kind === 'resource_absent') {
    throw new Error(`stripe_resource_absent label=${label} status=${status}`);
  }
  if (kind === 'upstream_error') {
    throw new Error(`stripe_upstream_error label=${label} status=${status}`);
  }
  throw new Error(line);
}

export function runOfflineCredentialGuards() {
  if (classifyStripeIntegrationKey('sk_test_offline_guard_value_xxxxxx') !== 'SECRET_TEST') {
    throw new Error('secret_test_expected');
  }
  if (classifyStripeIntegrationKey('rk_test_offline_guard_value_xxxxxx') !== 'RESTRICTED_TEST') {
    throw new Error('restricted_test_expected');
  }
  for (const bad of ['sk_live_x', 'rk_live_x', 'pk_test_x', 'pk_live_x', 'ak_test_x']) {
    let blocked = false;
    try {
      classifyStripeIntegrationKey(`${bad}xxxxxxxxxxxxxxx`);
    } catch {
      blocked = true;
    }
    if (!blocked) throw new Error(`prefix_must_fail=${bad}`);
  }
  if (classifyStripeReadError(401, { error: { type: 'authentication_error' } }) !== 'credentials_invalid') {
    throw new Error('classify_401');
  }
  if (classifyStripeReadError(403, { error: { code: 'out_of_scope' } }) !== 'permission_insufficient') {
    throw new Error('classify_403');
  }
  if (classifyStripeReadError(404, { error: { code: 'resource_missing' } }) !== 'resource_absent') {
    throw new Error('classify_404');
  }
  if (
    classifyStripeReadError(400, {
      error: {
        type: 'invalid_request_error',
        message: 'You cannot update a subscription that is managed by a subscription schedule.',
        request_id: 'req_test_offline',
      },
    }) !== 'subscription_managed_by_schedule'
  ) {
    throw new Error('managed_by_schedule_class');
  }
  const diagLine = formatStripeErrorLine('sub_cancel_period_end', 400, {
    error: {
      type: 'invalid_request_error',
      code: 'resource_invalid',
      param: 'cancel_at_period_end',
      message: 'You cannot update a subscription that is managed by a subscription schedule.',
      request_id: 'req_offline',
    },
  });
  if (!diagLine.includes('type=invalid_request_error') || !diagLine.includes('request_id=req_offline')) {
    throw new Error('stripe_diag_line_incomplete');
  }
  if (diagLine.includes('sk_test_') || diagLine.includes('whsec_')) {
    throw new Error('stripe_diag_leaked_secret');
  }
  assertWebhookSecretShape('whsec_offline_guard_value');
  for (const [plan, row] of Object.entries(EXPECTED_PRICES)) {
    if (!row.id.startsWith('price_')) throw new Error(`price_shape plan=${plan}`);
    if (row.unitAmountCentavos !== row.unitAmountMxn * 100) {
      throw new Error(`price_centavos plan=${plan}`);
    }
  }
  assertItApiHost(new URL(IT01_WEBHOOK_URL).host);
  info('key_allow=sk_test_,rk_test_');
  info('key_deny=sk_live_,rk_live_,pk_test_,pk_live_,other');
  info('restricted_test_supported=1');
  info('full_secret_not_required_for_credentials_check=1');
  info(`credentials_check_permissions=${CREDENTIALS_CHECK_READ_PATHS.map((p) => p.permission).join(',')}`);
  info('webhook_secret_whsec_required=1');
  info(`price_ids_transcribed=${Object.keys(EXPECTED_PRICES).length}`);
  info('price_api_validation=prepared_gated');
  info(`webhook_api_version_expected=${E9_WEBHOOK_API_VERSION}`);
  info(`sdk_default_api_version=unpinned_stripe_package`);
  info('api_version_compat=review_on_credentials_check');
  info(`authorized_stripe_account_id=${AUTHORIZED_STRIPE_ACCOUNT_ID}`);
  info(`authorized_e9_webhook_endpoint_id=${AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID}`);
  info(`webhook_events_required_count=${E9_WEBHOOK_EVENTS.length}`);
  info(`webhook_event_gap=${E9_WEBHOOK_EVENT_GAP.length ? E9_WEBHOOK_EVENT_GAP.join(',') : 'none'}`);
  assertAuthorizedStripeAccountId(AUTHORIZED_STRIPE_ACCOUNT_ID);
  assertAuthorizedE9WebhookEndpointId(AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID);
  if (accountIdFingerprint(AUTHORIZED_STRIPE_ACCOUNT_ID) !== AUTHORIZED_STRIPE_ACCOUNT_FP) {
    throw new Error('account_fp_offline_mismatch');
  }
  info('account_pin_offline=PASS');
  info('webhook_endpoint_id_pin_offline=PASS');
  info('OFFLINE_E9_STRIPE_CREDENTIALS=PASS');
}

async function stripeGet(secret, path) {
  const res = await fetch(`https://api.stripe.com/v1${path}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${secret}`,
      Accept: 'application/json',
    },
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

function assertPriceMatches(plan, price) {
  const expected = EXPECTED_PRICES[plan];
  if (!price || typeof price !== 'object') throw new Error(`price_absent plan=${plan}`);
  assertLivemodeFalse(price, `price_${plan}`);
  if (price.id !== expected.id) throw new Error(`price_id_mismatch plan=${plan}`);
  if (price.active !== true) throw new Error(`price_inactive plan=${plan}`);
  if (String(price.currency || '').toLowerCase() !== 'mxn') {
    throw new Error(`price_currency plan=${plan}`);
  }
  if (Number(price.unit_amount) !== expected.unitAmountCentavos) {
    throw new Error(`price_amount plan=${plan}`);
  }
  const recurring = price.recurring || {};
  if (String(recurring.interval || '') !== 'month') {
    throw new Error(`price_interval plan=${plan}`);
  }
  if (recurring.interval_count != null && Number(recurring.interval_count) !== 1) {
    throw new Error(`price_interval_count plan=${plan}`);
  }
  return {
    plan,
    idFp: fingerprint(price.id),
    productId: typeof price.product === 'string' ? price.product : String(price.product?.id || ''),
    active: true,
    currency: 'mxn',
    unitAmountMxn: expected.unitAmountMxn,
    interval: 'month',
    livemode: false,
  };
}

export async function runCredentialsCheck(env = process.env) {
  if (String(env.DRINKQUEST_IT_STRIPE_E9_CREDENTIALS_CHECK || '') !== '1') {
    throw new Error('credentials_check_not_authorized');
  }
  if (String(env.DRINKQUEST_IT_STRIPE_E9_EXECUTE || '') === '1') {
    throw new Error('credentials_check_must_not_execute_mutations');
  }
  if (String(env.DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED || '') === '1') {
    throw new Error('credentials_check_must_not_mutate');
  }

  const secret = String(env.DQ_IT_STRIPE_SECRET_KEY || env.STRIPE_SECRET_KEY || '').trim();
  const keyType = classifyStripeIntegrationKey(secret);
  info(`stripe_key_type=${keyType}`);
  const webhookSecret = String(
    env.DQ_IT_STRIPE_WEBHOOK_SECRET || env.STRIPE_WEBHOOK_SECRET || '',
  ).trim();
  if (webhookSecret) assertWebhookSecretShape(webhookSecret);
  info(`secret_fp=${fingerprint(secret)}`);
  info('secret_printed=0');

  const accountPin = String(
    env.DRINKQUEST_IT_STRIPE_ACCOUNT_ID_PIN || env.DQ_IT_STRIPE_ACCOUNT_ID_PIN || '',
  ).trim();
  const expectedAccount =
    accountPin || AUTHORIZED_STRIPE_ACCOUNT_ID;
  const acct = await stripeGet(secret, '/account');
  if (acct.status !== 200) throwClassifiedStripeError('account', acct.status, acct.json);
  const accountId = String(acct.json.id || '');
  if (!accountId.startsWith('acct_')) throw new Error('account_id_shape');
  const fp = fingerprint(accountId);
  info(`account_fp=${fp}`);
  assertAuthorizedStripeAccountId(accountId);
  if (expectedAccount !== accountId) {
    throw new Error('stripe_account_pin_mismatch');
  }
  if (fp !== AUTHORIZED_STRIPE_ACCOUNT_FP) {
    throw new Error('stripe_account_fp_mismatch');
  }
  info('account_pin=PASS');
  info(`account_id=${AUTHORIZED_STRIPE_ACCOUNT_ID}`);

  for (const plan of Object.keys(EXPECTED_PRICES)) {
    const priceId = EXPECTED_PRICES[plan].id;
    const res = await stripeGet(secret, `/prices/${encodeURIComponent(priceId)}`);
    if (res.status !== 200) throwClassifiedStripeError(`price_${plan}`, res.status, res.json);
    const summary = assertPriceMatches(plan, res.json);
    info(
      `price_ok plan=${summary.plan} amount_mxn=${summary.unitAmountMxn} id_fp=${summary.idFp} livemode=0`,
    );
    // Products:read — verificación opcional del producto ligado al price (sin expand write).
    if (summary.productId && summary.productId.startsWith('prod_')) {
      const prod = await stripeGet(secret, `/products/${encodeURIComponent(summary.productId)}`);
      if (prod.status !== 200) {
        throwClassifiedStripeError(`product_${plan}`, prod.status, prod.json);
      }
      assertLivemodeFalse(prod.json, `product_${plan}`);
      info(`product_ok plan=${plan} product_fp=${fingerprint(summary.productId)} livemode=0`);
    }
  }

  const hooks = await stripeGet(secret, '/webhook_endpoints?limit=100');
  if (hooks.status !== 200) throwClassifiedStripeError('webhook_endpoints', hooks.status, hooks.json);
  const data = Array.isArray(hooks.json.data) ? hooks.json.data : [];
  const e9 = data.find(
    (row) =>
      String(row.url || '') === IT01_WEBHOOK_URL ||
      String(row.description || '').includes(E9_WEBHOOK_NAME),
  );
  const prodHooks = data.filter((row) => String(row.url || '') === PROD_WEBHOOK_URL);
  const enabledProd = prodHooks.filter((row) => row.status === 'enabled');
  const enabledOther = data.filter(
    (row) =>
      row.status === 'enabled' &&
      String(row.url || '') !== IT01_WEBHOOK_URL &&
      String(row.url || '').includes('drinkquest-api'),
  );

  info(`webhook_endpoints_listed=${data.length}`);
  if (!e9) {
    throw new Error('e9_webhook_not_found');
  }
  assertAuthorizedE9WebhookEndpointId(String(e9.id || ''));
  info(`e9_webhook_endpoint_id=${AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID}`);
  info('e9_webhook_endpoint_id_pin=PASS');
  info(`e9_webhook_status=${e9.status}`);
  info(`e9_webhook_api_version=${e9.api_version || 'none'}`);
  const enabledEvents = Array.isArray(e9.enabled_events) ? e9.enabled_events : [];
  if (enabledEvents.length === 1 && enabledEvents[0] === '*') {
    info('e9_webhook_events=wildcard_star');
  } else {
    const missing = E9_WEBHOOK_EVENTS.filter((ev) => !enabledEvents.includes(ev));
    if (missing.length) {
      throw new Error(`e9_webhook_events_missing=${missing.join(',')}`);
    }
    if (enabledEvents.length < 8) {
      throw new Error(`e9_webhook_events_count_lt_8 got=${enabledEvents.length}`);
    }
    info('e9_webhook_events=PASS');
    info(`e9_webhook_events_count=${enabledEvents.length}`);
  }
  if (e9.status !== 'disabled') {
    if (String(env.DRINKQUEST_IT_STRIPE_E9_REQUIRE_WEBHOOK_DISABLED || '') === '1') {
      throw new Error('e9_webhook_must_be_disabled_before_deploy');
    }
    info('e9_webhook_must_remain_disabled_until_execute=WARN');
  } else {
    info('e9_webhook_disabled=PASS');
  }
  if (e9.api_version && e9.api_version !== E9_WEBHOOK_API_VERSION) {
    throw new Error(
      `e9_webhook_api_version_mismatch expected=${E9_WEBHOOK_API_VERSION} got=${e9.api_version}`,
    );
  }

  info(`prod_webhook_endpoints=${prodHooks.length}`);
  info(`prod_webhook_enabled=${enabledProd.length}`);
  if (enabledProd.length > 0) {
    throw new Error('prod_sandbox_webhook_still_enabled');
  }
  info('prod_sandbox_webhook_disabled=PASS');
  info(`other_drinkquest_enabled_destinations=${enabledOther.length}`);
  if (enabledOther.length > 0) {
    throw new Error('unexpected_active_drinkquest_webhook_destination');
  }
  info('no_other_active_drinkquest_destinations=PASS');

  info(`authorized_sha_it01=${AUTHORIZED_SHA_IT01}`);
  info(`authorized_sha_it02=${AUTHORIZED_SHA_IT02}`);
  info('mutations=0');
  info('historical_resources_untouched=1');
  info('E9_CREDENTIALS_CHECK=PASS');
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  const mode = process.argv[2] || 'offline';
  try {
    if (mode === 'offline') runOfflineCredentialGuards();
    else if (mode === 'check') await runCredentialsCheck(process.env);
    else throw new Error('credentials_mode_rejected');
  } catch (err) {
    console.error(`[e9-stripe-cred] FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

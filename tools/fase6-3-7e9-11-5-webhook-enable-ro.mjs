#!/usr/bin/env node
/**
 * E.9.11.5 — Verificación RO fail-closed de habilitación del webhook E9.
 * Solo GET a Stripe Sandbox. Nunca habilita/deshabilita ni reenvía eventos.
 *
 * Modos:
 *   offline        pruebas locales 0 red
 *   check-enabled  exige status=enabled + pines (tras STEP 2, ANTES de crear fixtures)
 *   check-disabled exige status=disabled + pines (pre/post ventana)
 */
import { pathToFileURL } from 'node:url';
import {
  AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID,
  AUTHORIZED_STRIPE_ACCOUNT_ID,
  E9_WEBHOOK_API_VERSION,
  E9_WEBHOOK_EVENTS_REQUIRED,
  IT01_WEBHOOK_URL,
  PROD_WEBHOOK_URL,
  assertAuthorizedE9WebhookEndpointId,
  assertAuthorizedStripeAccountId,
  classifyStripeIntegrationKey,
} from './fase6-3-7e9-stripe-prep.mjs';

function info(msg) {
  console.log(`[e9.11.5-webhook-ro] ${msg}`);
}

function fingerprint(value) {
  const s = String(value || '');
  let h = 0;
  for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h.toString(16).padStart(8, '0').slice(0, 8);
}

/**
 * Evalúa fail-closed el webhook E9 y el endpoint producción.
 * @param {'enabled'|'disabled'} expectedStatus
 */
export function assertE9WebhookWindowRo({
  accountId,
  endpoint,
  allEndpoints = [],
  expectedStatus,
} = {}) {
  const failures = [];
  const want = String(expectedStatus || '').trim().toLowerCase();
  if (want !== 'enabled' && want !== 'disabled') {
    throw new Error('e9_webhook_ro_expected_status_invalid');
  }

  try {
    assertAuthorizedStripeAccountId(accountId);
  } catch {
    failures.push('stripe_account_id_pin_mismatch');
  }

  if (!endpoint || typeof endpoint !== 'object') {
    failures.push('e9_webhook_endpoint_missing');
  } else {
    try {
      assertAuthorizedE9WebhookEndpointId(String(endpoint.id || ''));
    } catch {
      failures.push('e9_webhook_endpoint_id_pin_mismatch');
    }
    if (String(endpoint.status || '') !== want) {
      failures.push(`e9_webhook_status_mismatch expected=${want} got=${endpoint.status || 'none'}`);
    }
    if (String(endpoint.url || '') !== IT01_WEBHOOK_URL) {
      failures.push('e9_webhook_url_mismatch_it01');
    }
    if (String(endpoint.api_version || '') !== E9_WEBHOOK_API_VERSION) {
      failures.push(
        `e9_webhook_api_version_mismatch expected=${E9_WEBHOOK_API_VERSION} got=${endpoint.api_version || 'none'}`,
      );
    }
    if (endpoint.livemode === true) {
      failures.push('e9_webhook_livemode_must_be_false');
    }
    // Connect-only (application set) no recibe eventos de la cuenta propia.
    if (endpoint.application != null && String(endpoint.application).trim() !== '') {
      failures.push('e9_webhook_connect_only_application_scope');
    }
    const events = Array.isArray(endpoint.enabled_events) ? endpoint.enabled_events : [];
    if (!(events.length === 1 && events[0] === '*')) {
      const missing = E9_WEBHOOK_EVENTS_REQUIRED.filter((ev) => !events.includes(ev));
      if (missing.length > 0) {
        failures.push(`e9_webhook_events_missing=${missing.join(',')}`);
      }
      if (events.length < E9_WEBHOOK_EVENTS_REQUIRED.length) {
        failures.push(`e9_webhook_events_count_lt_required got=${events.length}`);
      }
    }
  }

  const list = Array.isArray(allEndpoints) ? allEndpoints : [];
  const prodEnabled = list.filter(
    (row) => String(row?.url || '') === PROD_WEBHOOK_URL && String(row?.status || '') === 'enabled',
  );
  if (prodEnabled.length > 0) {
    failures.push('prod_sandbox_webhook_still_enabled');
  }
  const otherDrinkquestEnabled = list.filter(
    (row) =>
      String(row?.status || '') === 'enabled' &&
      String(row?.url || '') !== IT01_WEBHOOK_URL &&
      String(row?.url || '').includes('drinkquest-api'),
  );
  if (otherDrinkquestEnabled.length > 0) {
    failures.push('unexpected_active_drinkquest_webhook_destination');
  }

  if (failures.length > 0) {
    throw new Error(`e9_webhook_ro_fail_closed reasons=${failures.join('|')}`);
  }

  return {
    ok: true,
    expectedStatus: want,
    accountId: AUTHORIZED_STRIPE_ACCOUNT_ID,
    endpointId: AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID,
    status: endpoint.status,
    url: endpoint.url,
    apiVersion: endpoint.api_version,
    application: endpoint.application ?? null,
    accountEventScope: 'own_account',
    enabledEventsCount: Array.isArray(endpoint.enabled_events) ? endpoint.enabled_events.length : 0,
    prodSandboxWebhookDisabled: true,
    mutations: 0,
  };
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

/**
 * Consulta RO Stripe y valida fail-closed. No muta webhooks.
 * @param {'enabled'|'disabled'} expectedStatus
 */
export async function verifyE9WebhookWindowRo(env = process.env, expectedStatus = 'enabled') {
  const secret = String(env.DQ_IT_STRIPE_SECRET_KEY || env.STRIPE_SECRET_KEY || '').trim();
  if (!secret) throw new Error('DQ_IT_STRIPE_SECRET_KEY_missing');
  classifyStripeIntegrationKey(secret);

  const acct = await stripeGet(secret, '/account');
  if (acct.status !== 200) {
    throw new Error(`stripe_account_get_failed status=${acct.status}`);
  }
  const accountId = String(acct.json?.id || '');

  const wh = await stripeGet(
    secret,
    `/webhook_endpoints/${encodeURIComponent(AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID)}`,
  );
  if (wh.status !== 200) {
    throw new Error(`e9_webhook_get_failed status=${wh.status}`);
  }

  const list = await stripeGet(secret, '/webhook_endpoints?limit=100');
  if (list.status !== 200) {
    throw new Error(`webhook_endpoints_list_failed status=${list.status}`);
  }
  const allEndpoints = Array.isArray(list.json?.data) ? list.json.data : [];

  const report = assertE9WebhookWindowRo({
    accountId,
    endpoint: wh.json,
    allEndpoints,
    expectedStatus,
  });
  info(
    `window_ro=PASS expected=${expectedStatus} endpoint=${AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID} status=${report.status} api=${report.apiVersion} scope=${report.accountEventScope} events=${report.enabledEventsCount} secret_fp=${fingerprint(secret)}`,
  );
  info('mutations=0 secret_printed=0');
  return report;
}

/** Guard usado por el runner integral ANTES de crear fixtures. Siempre fail-closed. */
export async function assertWebhookEnabledBeforeFixtures(env = process.env) {
  return verifyE9WebhookWindowRo(env, 'enabled');
}

function goodEndpoint(overrides = {}) {
  return {
    id: AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID,
    status: 'enabled',
    url: IT01_WEBHOOK_URL,
    api_version: E9_WEBHOOK_API_VERSION,
    livemode: false,
    application: null,
    enabled_events: [...E9_WEBHOOK_EVENTS_REQUIRED],
    ...overrides,
  };
}

function expectThrow(label, fn, needle) {
  let msg = '';
  try {
    fn();
  } catch (e) {
    msg = String(e?.message || e);
  }
  if (!msg || (needle && !msg.includes(needle))) {
    throw new Error(`expected_throw label=${label} got=${msg || 'none'} needle=${needle || 'any'}`);
  }
}

export function runOfflineTests() {
  let failed = 0;
  const ok = (label, cond) => {
    if (cond) info(`OK ${label}`);
    else {
      failed += 1;
      console.error(`FAIL ${label}`);
    }
  };

  // Positivos
  const passEnabled = assertE9WebhookWindowRo({
    accountId: AUTHORIZED_STRIPE_ACCOUNT_ID,
    endpoint: goodEndpoint({ status: 'enabled' }),
    allEndpoints: [
      goodEndpoint({ status: 'enabled' }),
      { id: 'we_prod', url: PROD_WEBHOOK_URL, status: 'disabled' },
    ],
    expectedStatus: 'enabled',
  });
  ok('positive_enabled_window', passEnabled.ok === true && passEnabled.accountEventScope === 'own_account');

  const passDisabled = assertE9WebhookWindowRo({
    accountId: AUTHORIZED_STRIPE_ACCOUNT_ID,
    endpoint: goodEndpoint({ status: 'disabled' }),
    allEndpoints: [
      goodEndpoint({ status: 'disabled' }),
      { id: 'we_prod', url: PROD_WEBHOOK_URL, status: 'disabled' },
    ],
    expectedStatus: 'disabled',
  });
  ok('positive_disabled_window', passDisabled.ok === true);

  const passWildcard = assertE9WebhookWindowRo({
    accountId: AUTHORIZED_STRIPE_ACCOUNT_ID,
    endpoint: goodEndpoint({ enabled_events: ['*'] }),
    allEndpoints: [
      goodEndpoint({ enabled_events: ['*'] }),
      { id: 'we_prod', url: PROD_WEBHOOK_URL, status: 'disabled' },
    ],
    expectedStatus: 'enabled',
  });
  ok('positive_wildcard_events', passWildcard.ok === true);

  // Negativos fail-closed
  const cases = [
    ['reject_wrong_account', () =>
      assertE9WebhookWindowRo({
        accountId: 'acct_WRONG',
        endpoint: goodEndpoint(),
        allEndpoints: [],
        expectedStatus: 'enabled',
      }), 'stripe_account_id_pin_mismatch'],
    ['reject_wrong_webhook_id', () =>
      assertE9WebhookWindowRo({
        accountId: AUTHORIZED_STRIPE_ACCOUNT_ID,
        endpoint: goodEndpoint({ id: 'we_WRONG' }),
        allEndpoints: [],
        expectedStatus: 'enabled',
      }), 'e9_webhook_endpoint_id_pin_mismatch'],
    ['reject_still_disabled_when_enabled_required', () =>
      assertE9WebhookWindowRo({
        accountId: AUTHORIZED_STRIPE_ACCOUNT_ID,
        endpoint: goodEndpoint({ status: 'disabled' }),
        allEndpoints: [],
        expectedStatus: 'enabled',
      }), 'e9_webhook_status_mismatch'],
    ['reject_still_enabled_when_disabled_required', () =>
      assertE9WebhookWindowRo({
        accountId: AUTHORIZED_STRIPE_ACCOUNT_ID,
        endpoint: goodEndpoint({ status: 'enabled' }),
        allEndpoints: [],
        expectedStatus: 'disabled',
      }), 'e9_webhook_status_mismatch'],
    ['reject_wrong_url', () =>
      assertE9WebhookWindowRo({
        accountId: AUTHORIZED_STRIPE_ACCOUNT_ID,
        endpoint: goodEndpoint({ url: 'https://drinkquest-api-integration-test-02.onrender.com/api/v1/webhooks/stripe' }),
        allEndpoints: [],
        expectedStatus: 'enabled',
      }), 'e9_webhook_url_mismatch_it01'],
    ['reject_api_version_mismatch', () =>
      assertE9WebhookWindowRo({
        accountId: AUTHORIZED_STRIPE_ACCOUNT_ID,
        endpoint: goodEndpoint({ api_version: '2020-08-27' }),
        allEndpoints: [],
        expectedStatus: 'enabled',
      }), 'e9_webhook_api_version_mismatch'],
    ['reject_connect_only_application', () =>
      assertE9WebhookWindowRo({
        accountId: AUTHORIZED_STRIPE_ACCOUNT_ID,
        endpoint: goodEndpoint({ application: 'ca_connect_only' }),
        allEndpoints: [],
        expectedStatus: 'enabled',
      }), 'e9_webhook_connect_only_application_scope'],
    ['reject_missing_required_events', () =>
      assertE9WebhookWindowRo({
        accountId: AUTHORIZED_STRIPE_ACCOUNT_ID,
        endpoint: goodEndpoint({ enabled_events: ['invoice.paid'] }),
        allEndpoints: [],
        expectedStatus: 'enabled',
      }), 'e9_webhook_events_missing'],
    ['reject_prod_webhook_enabled', () =>
      assertE9WebhookWindowRo({
        accountId: AUTHORIZED_STRIPE_ACCOUNT_ID,
        endpoint: goodEndpoint(),
        allEndpoints: [
          goodEndpoint(),
          { id: 'we_prod', url: PROD_WEBHOOK_URL, status: 'enabled' },
        ],
        expectedStatus: 'enabled',
      }), 'prod_sandbox_webhook_still_enabled'],
    ['reject_unexpected_drinkquest_destination', () =>
      assertE9WebhookWindowRo({
        accountId: AUTHORIZED_STRIPE_ACCOUNT_ID,
        endpoint: goodEndpoint(),
        allEndpoints: [
          goodEndpoint(),
          {
            id: 'we_it02',
            url: 'https://drinkquest-api-integration-test-02.onrender.com/api/v1/webhooks/stripe',
            status: 'enabled',
          },
        ],
        expectedStatus: 'enabled',
      }), 'unexpected_active_drinkquest_webhook_destination'],
    ['reject_livemode_true', () =>
      assertE9WebhookWindowRo({
        accountId: AUTHORIZED_STRIPE_ACCOUNT_ID,
        endpoint: goodEndpoint({ livemode: true }),
        allEndpoints: [],
        expectedStatus: 'enabled',
      }), 'e9_webhook_livemode_must_be_false'],
    ['reject_missing_endpoint', () =>
      assertE9WebhookWindowRo({
        accountId: AUTHORIZED_STRIPE_ACCOUNT_ID,
        endpoint: null,
        allEndpoints: [],
        expectedStatus: 'enabled',
      }), 'e9_webhook_endpoint_missing'],
  ];

  for (const [label, fn, needle] of cases) {
    try {
      expectThrow(label, fn, needle);
      ok(label, true);
    } catch (e) {
      ok(label, false);
      console.error(String(e.message || e));
    }
  }

  if (failed > 0) {
    console.error(`[e9.11.5-webhook-ro] FAIL count=${failed}`);
    process.exit(1);
  }
  info('OFFLINE_E9_11_5_WEBHOOK_ENABLE_RO=PASS');
}

async function main() {
  const mode = (process.argv[2] || 'offline').trim();
  if (mode === 'offline') {
    runOfflineTests();
    return;
  }
  if (mode === 'check-enabled') {
    if (String(process.env.DRINKQUEST_IT_STRIPE_E9_CREDENTIALS_CHECK || '') !== '1') {
      throw new Error('check_enabled_requires_credentials_check_gate');
    }
    if (String(process.env.DRINKQUEST_IT_E9_11_5_REQUIRE_WEBHOOK_ENABLED || '') !== '1') {
      throw new Error('check_enabled_requires_webhook_enabled_ro_gate');
    }
    if (String(process.env.DRINKQUEST_IT_STRIPE_E9_EXECUTE || '') === '1') {
      throw new Error('check_enabled_must_not_execute_mutations');
    }
    if (String(process.env.DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED || '') === '1') {
      throw new Error('check_enabled_must_not_mutate');
    }
    await verifyE9WebhookWindowRo(process.env, 'enabled');
    info('E9_11_5_WEBHOOK_ENABLED_RO=PASS');
    return;
  }
  if (mode === 'check-disabled') {
    if (String(process.env.DRINKQUEST_IT_STRIPE_E9_CREDENTIALS_CHECK || '') !== '1') {
      throw new Error('check_disabled_requires_credentials_check_gate');
    }
    await verifyE9WebhookWindowRo(process.env, 'disabled');
    info('E9_11_5_WEBHOOK_DISABLED_RO=PASS');
    return;
  }
  throw new Error(`mode_rejected=${mode}`);
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  main().catch((err) => {
    console.error(`[e9.11.5-webhook-ro] FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}

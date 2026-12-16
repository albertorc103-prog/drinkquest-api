/**
 * Stripe Test Clocks helpers (Sandbox IT). Solo fixtures E.9.
 * Distingue reloj Stripe (API) del reloj DrinkQuest (DRINKQUEST_IT_CLOCK_*).
 */
import { pathToFileURL } from 'node:url';
import { classifyStripeReadError, throwClassifiedStripeError } from './fase6-3-7e9-stripe-credentials.mjs';

export const TEST_CLOCK_READY = 'ready';
export const TEST_CLOCK_ADVANCING = 'advancing';
export const DEFAULT_POLL_MS = 2000;
export const DEFAULT_TIMEOUT_MS = 120000;

function formBody(fields) {
  const parts = [];
  for (const [k, v] of Object.entries(fields)) {
    if (v == null) continue;
    if (typeof v === 'object' && !Array.isArray(v)) {
      for (const [sk, sv] of Object.entries(v)) {
        if (sv == null) continue;
        parts.push(`${encodeURIComponent(`${k}[${sk}]`)}=${encodeURIComponent(String(sv))}`);
      }
    } else if (Array.isArray(v)) {
      v.forEach((item, i) => {
        if (item && typeof item === 'object') {
          for (const [sk, sv] of Object.entries(item)) {
            parts.push(
              `${encodeURIComponent(`${k}[${i}][${sk}]`)}=${encodeURIComponent(String(sv))}`,
            );
          }
        } else {
          parts.push(`${encodeURIComponent(`${k}[${i}]`)}=${encodeURIComponent(String(item))}`);
        }
      });
    } else {
      parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
    }
  }
  return parts.join('&');
}

export async function stripeRequest(secret, method, apiPath, fields) {
  const opts = {
    method,
    headers: {
      Authorization: `Bearer ${secret}`,
      Accept: 'application/json',
    },
  };
  if (fields && (method === 'POST' || method === 'DELETE')) {
    opts.headers['Content-Type'] = 'application/x-www-form-urlencoded';
    opts.body = formBody(fields);
  }
  const res = await fetch(`https://api.stripe.com/v1${apiPath}`, opts);
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

export async function createTestClock(secret, { frozenTimeUnix, name }) {
  const res = await stripeRequest(secret, 'POST', '/test_helpers/test_clocks', {
    frozen_time: frozenTimeUnix,
    name: name || 'dq-e9-clock',
  });
  if (res.status !== 200) throwClassifiedStripeError('test_clock_create', res.status, res.json);
  if (!String(res.json.id || '').startsWith('clock_')) {
    throw new Error('test_clock_id_shape');
  }
  return res.json;
}

export async function retrieveTestClock(secret, clockId) {
  const res = await stripeRequest(
    secret,
    'GET',
    `/test_helpers/test_clocks/${encodeURIComponent(clockId)}`,
  );
  if (res.status !== 200) throwClassifiedStripeError('test_clock_get', res.status, res.json);
  return res.json;
}

export async function advanceTestClock(secret, clockId, frozenTimeUnix) {
  const res = await stripeRequest(
    secret,
    'POST',
    `/test_helpers/test_clocks/${encodeURIComponent(clockId)}/advance`,
    { frozen_time: frozenTimeUnix },
  );
  if (res.status !== 200) throwClassifiedStripeError('test_clock_advance', res.status, res.json);
  return res.json;
}

export async function deleteTestClock(secret, clockId) {
  const res = await stripeRequest(
    secret,
    'DELETE',
    `/test_helpers/test_clocks/${encodeURIComponent(clockId)}`,
  );
  if (res.status !== 200) {
    const kind = classifyStripeReadError(res.status, res.json);
    if (kind === 'resource_absent') return { deleted: true, absent: true };
    throwClassifiedStripeError('test_clock_delete', res.status, res.json);
  }
  return res.json;
}

/**
 * Poll hasta status=ready o timeout. No avanza el reloj del SO.
 */
export async function waitTestClockReady(
  secret,
  clockId,
  { timeoutMs = DEFAULT_TIMEOUT_MS, pollMs = DEFAULT_POLL_MS, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {},
) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await retrieveTestClock(secret, clockId);
    const status = String(last.status || '');
    if (status === TEST_CLOCK_READY) return last;
    if (status && status !== TEST_CLOCK_ADVANCING && status !== 'internal_failure') {
      // ready | advancing | ready after advance; internal_failure = hard fail
    }
    if (status === 'internal_failure') {
      throw new Error(`test_clock_internal_failure id=${clockId}`);
    }
    await sleep(pollMs);
  }
  throw new Error(
    `test_clock_ready_timeout id=${clockId} last_status=${last?.status || 'none'}`,
  );
}

export async function advanceAndWait(secret, clockId, frozenTimeUnix, opts) {
  await advanceTestClock(secret, clockId, frozenTimeUnix);
  return waitTestClockReady(secret, clockId, opts);
}

/** Reloj DrinkQuest IT: offset ms (gracia 7d). Nunca toca reloj global del servidor. */
export function buildAppClockEnv(offsetMs) {
  return {
    DRINKQUEST_IT_CLOCK_ENABLED: '1',
    DRINKQUEST_IT_CLOCK_OFFSET_MS: String(Math.trunc(Number(offsetMs) || 0)),
  };
}

export function daysFromUnix(unix, days) {
  return Number(unix) + Math.trunc(Number(days) * 86400);
}

export function runOfflineTestClockGuards() {
  const env = buildAppClockEnv(7 * 86400000);
  if (env.DRINKQUEST_IT_CLOCK_ENABLED !== '1') throw new Error('app_clock_flag');
  if (Number(env.DRINKQUEST_IT_CLOCK_OFFSET_MS) !== 7 * 86400000) {
    throw new Error('app_clock_offset');
  }
  const t0 = 1_700_000_000;
  if (daysFromUnix(t0, 30) !== t0 + 30 * 86400) throw new Error('days_from_unix');
  console.log('[e9-test-clocks] OFFLINE_E9_TEST_CLOCKS=PASS');
  console.log('[e9-test-clocks] stripe_clock=API_test_helpers');
  console.log('[e9-test-clocks] drinkquest_clock=DRINKQUEST_IT_CLOCK_OFFSET_MS');
  console.log('[e9-test-clocks] server_wall_clock_untouched=1');
  return true;
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  try {
    runOfflineTestClockGuards();
  } catch (err) {
    console.error(`[e9-test-clocks] FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

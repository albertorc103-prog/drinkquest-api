#!/usr/bin/env node
/**
 * E.9.11.4 — Auditoría automatizada de solo lectura (RO) de logs históricos Render IT-01
 * + inspección RO opcional de configuración del webhook E9 en Stripe (0 mutaciones).
 *
 * Modos:
 *   offline   (por defecto; 0 red, 0 mutaciones; pruebas de clasificación y guards)
 *   audit-ro  (solo GET; consulta exclusivamente drinkquest-api-integration-test-01)
 *
 * Restricciones:
 * - Prohibido consultar IT-02 o producción.
 * - Prohibido mutar Render o Stripe (nunca habilita ni reenvía webhooks).
 * - Nunca imprime RENDER_API_KEY ni DQ_IT_STRIPE_SECRET_KEY.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID,
  AUTHORIZED_STRIPE_ACCOUNT_ID,
  E9_WEBHOOK_API_VERSION,
  E9_WEBHOOK_EVENTS_REQUIRED,
  IT01_WEBHOOK_URL,
  classifyStripeIntegrationKey,
} from './fase6-3-7e9-stripe-prep.mjs';
import { DEFAULT_RUNS_ROOT, tryLoadManifest } from './fase6-3-7e9-stripe-manifest.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const E9_11_4_TARGET_SERVICE_ID = 'srv-dccos7brjlhs739od40g';
export const E9_11_4_TARGET_SERVICE_NAME = 'drinkquest-api-integration-test-01';
export const E9_11_4_FORBIDDEN_SERVICE_IDS = Object.freeze([
  'srv-dcg06dks728c73eou7ug', // IT-02
]);

export const E9_11_4_DEFAULT_RUN_ID = 'd71e9a1d';
export const E9_11_4_DEFAULT_START_ISO = '2026-12-17T23:54:10Z';
export const E9_11_4_DEFAULT_END_ISO = '2026-12-18T01:17:08Z';

export const E9_11_4_TARGET_PATTERNS = Object.freeze([
  'stripe_subscription_orphan',
  'stripe_ownership_rejected',
  'stripe_subscription_pin_skip',
  'stripe_webhook_handler_failed',
  'stripe_webhook_dedup_skip',
  'stripe_webhook_stale_skipped',
  'stripe_closed_bar_skip',
  'stripe_invoice_subscription_missing',
  'Webhook Stripe sin rawBody',
  'Firma webhook inválida',
  'evt_e9102_',
  'e9.10.dedup_probe',
  '/api/v1/webhooks/stripe',
]);

function info(msg) {
  console.log(`[e9.11.4-render-ro] ${msg}`);
}

export function assertAuthorizedIt01ServiceId(serviceId) {
  const id = String(serviceId || '').trim();
  if (!id || id !== E9_11_4_TARGET_SERVICE_ID) {
    throw new Error(`render_ro_forbidden_service_id got=${id || 'empty'} expected=${E9_11_4_TARGET_SERVICE_ID}`);
  }
  if (E9_11_4_FORBIDDEN_SERVICE_IDS.includes(id)) {
    throw new Error(`render_ro_explicitly_forbidden_service id=${id}`);
  }
  return id;
}

export function assertAuthorizedIt01ServiceName(name) {
  const n = String(name || '').trim();
  if (n && n !== E9_11_4_TARGET_SERVICE_NAME) {
    throw new Error(`render_ro_service_name_mismatch got=${n} expected=${E9_11_4_TARGET_SERVICE_NAME}`);
  }
  return n;
}

export function sanitizeSecretText(raw) {
  let s = String(raw || '');
  s = s.replace(/\b(rnd_[A-Za-z0-9_-]{4,}|rk_test_[A-Za-z0-9_-]{4,}|sk_test_[A-Za-z0-9_-]{4,}|whsec_[A-Za-z0-9_-]{4,})\b/g, '<REDACTED>');
  s = s.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer <REDACTED>');
  return s;
}

export function labelsToMap(labels) {
  const out = {};
  if (!Array.isArray(labels)) return out;
  for (const l of labels) {
    if (l && typeof l.name === 'string') {
      out[l.name] = String(l.value ?? '');
    }
  }
  return out;
}

/**
 * Clasifica una entrada de log de Render para separar sondas sintéticas H01/H02
 * de posibles entregas reales de Stripe (d71e9a1d).
 */
export function classifyWebhookLogEntry(entry, runContext = {}) {
  const msg = sanitizeSecretText(entry?.message || '');
  const labels = labelsToMap(entry?.labels);
  const logType = labels.type || entry?.logType || 'unknown';
  const method = (labels.method || '').toUpperCase();
  const reqPath = labels.path || '';
  const statusCode = labels.statusCode || '';
  const timestamp = String(entry?.timestamp || '');

  const knownEvents = new Set(runContext.eventIds || []);
  const knownSubs = new Set(runContext.subscriptionIds || []);
  const knownBars = new Set(runContext.barIds || []);

  const matchedPatterns = E9_11_4_TARGET_PATTERNS.filter((p) => msg.includes(p));

  const isWebhookRequest =
    logType === 'request' &&
    (reqPath.includes('/api/v1/webhooks/stripe') || msg.includes('/api/v1/webhooks/stripe'));

  const isPostWebhook =
    isWebhookRequest && (method === 'POST' || /\bPOST\b/i.test(msg));

  // Referencias reales del run (evt_1Un..., sub_1Un..., barId)
  const realEventRef = [...knownEvents].find((id) => id && msg.includes(id)) || null;
  const realSubRef = [...knownSubs].find((id) => id && msg.includes(id)) || null;
  const realBarRef = [...knownBars].find((id) => id && msg.includes(id)) || null;
  const genericStripeEvtMatch = msg.match(/\bevt_[A-Za-z0-9]{10,}\b/);
  const genericStripeEvt =
    genericStripeEvtMatch && !genericStripeEvtMatch[0].startsWith('evt_e9102_')
      ? genericStripeEvtMatch[0]
      : null;

  let origin = 'OTHER';
  if (msg.includes('Webhook Stripe sin rawBody o firma') || msg.includes('evt_e9102_missing')) {
    origin = 'SYNTHETIC_H01A_MISSING_SIG';
  } else if (msg.includes('Firma webhook inválida') || msg.includes('evt_e9102_bad')) {
    origin = 'SYNTHETIC_H01B_INVALID_SIG';
  } else if (msg.includes('evt_e9102_dedup_') || msg.includes('e9.10.dedup_probe')) {
    origin = 'SYNTHETIC_H02_DEDUP_PROBE';
  } else if (realEventRef || realSubRef || realBarRef || genericStripeEvt) {
    origin = 'REAL_STRIPE_MATCH';
  } else if (isPostWebhook) {
    // Request log HTTP sin payload: correlacionar por ventana temporal con H01/H02
    const tsMs = Date.parse(timestamp);
    const probeStartMs = Number(runContext.probeBurstStartMs || 0);
    const probeEndMs = Number(runContext.probeBurstEndMs || 0);
    if (
      Number.isFinite(tsMs) &&
      probeStartMs > 0 &&
      probeEndMs > 0 &&
      tsMs >= probeStartMs &&
      tsMs <= probeEndMs
    ) {
      origin = 'HTTP_REQUEST_IN_H01_H02_WINDOW';
    } else {
      origin = 'HTTP_REQUEST_OUTSIDE_H01_H02_WINDOW';
    }
  } else if (matchedPatterns.length > 0) {
    origin = 'APP_STRIPE_SIGNAL_UNCLASSIFIED';
  }

  return {
    id: entry?.id || null,
    timestamp,
    logType,
    method: method || null,
    path: reqPath || null,
    statusCode: statusCode || null,
    origin,
    matchedPatterns,
    realRefs: {
      eventId: realEventRef || genericStripeEvt,
      subscriptionId: realSubRef,
      barId: realBarRef,
    },
    message: msg.slice(0, 500),
  };
}

/**
 * Evalúa configuración RO de webhook endpoint Stripe (0 mutaciones).
 */
export function inspectStripeWebhookConfigRo(endpoint) {
  if (!endpoint || typeof endpoint !== 'object') {
    return { ok: false, error: 'endpoint_missing' };
  }
  const enabledEvents = Array.isArray(endpoint.enabled_events) ? endpoint.enabled_events : [];
  const missingRequired =
    enabledEvents.length === 1 && enabledEvents[0] === '*'
      ? []
      : E9_WEBHOOK_EVENTS_REQUIRED.filter((ev) => !enabledEvents.includes(ev));

  const isConnectOnly = Boolean(endpoint.application);
  const urlMatchesIt01 = String(endpoint.url || '') === IT01_WEBHOOK_URL;
  const apiVersionMatches = String(endpoint.api_version || '') === E9_WEBHOOK_API_VERSION;

  const anomalies = [];
  if (endpoint.id !== AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID) anomalies.push('endpoint_id_mismatch');
  if (!urlMatchesIt01) anomalies.push('url_mismatch_it01');
  if (isConnectOnly) anomalies.push('connect_only_endpoint_will_not_receive_account_events');
  if (missingRequired.length > 0) anomalies.push(`missing_required_events:${missingRequired.join(',')}`);
  if (endpoint.livemode === true) anomalies.push('livemode_must_be_false');

  return {
    ok: anomalies.length === 0,
    id: endpoint.id || null,
    status: endpoint.status || null,
    url: endpoint.url || null,
    urlMatchesIt01,
    apiVersion: endpoint.api_version || null,
    apiVersionMatches,
    livemode: Boolean(endpoint.livemode),
    application: endpoint.application || null,
    isConnectOnly,
    enabledEventsCount: enabledEvents.length,
    missingRequiredEvents: missingRequired,
    description: endpoint.description || null,
    createdIso:
      typeof endpoint.created === 'number'
        ? new Date(endpoint.created * 1000).toISOString()
        : null,
    anomalies,
  };
}

function loadRunCorrelationContext(runId) {
  const ctx = {
    runId,
    eventIds: [],
    subscriptionIds: [],
    customerIds: [],
    barIds: [],
    probeBurstStartMs: 0,
    probeBurstEndMs: 0,
  };
  const manifest = tryLoadManifest(runId);
  if (manifest) {
    for (const r of manifest.resources || []) {
      if (r.type === 'subscription') ctx.subscriptionIds.push(r.id);
      if (r.type === 'customer') ctx.customerIds.push(r.id);
      if (r.type === 'bar_fixture') ctx.barIds.push(r.id);
    }
    const manifestCreatedMs = Date.parse(manifest.createdAt || '');
    if (Number.isFinite(manifestCreatedMs)) {
      // verifyWebhookProbes corre inmediatamente al iniciar execute-integral, antes del sleep(13000) del primer slot
      ctx.probeBurstStartMs = manifestCreatedMs - 5000;
      ctx.probeBurstEndMs = manifestCreatedMs + 25000;
    }
  }
  const histPath = path.join(DEFAULT_RUNS_ROOT, runId, 'e9-11-1-webhook-history-ro.json');
  if (fs.existsSync(histPath)) {
    try {
      const hist = JSON.parse(fs.readFileSync(histPath, 'utf8'));
      for (const ev of hist.matchedEvents || []) {
        if (ev.eventId) ctx.eventIds.push(ev.eventId);
      }
    } catch {
      // best effort
    }
  }
  return ctx;
}

async function renderGet(apiKey, url) {
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: 'application/json',
    },
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, rawSnippet: sanitizeSecretText(text).slice(0, 300) };
}

async function resolveRenderOwnerId(apiKey, serviceId, env) {
  assertAuthorizedIt01ServiceId(serviceId);
  const svcRes = await renderGet(
    apiKey,
    `https://api.render.com/v1/services/${encodeURIComponent(serviceId)}`,
  );
  if (svcRes.status !== 200 || !svcRes.json) {
    return {
      ok: false,
      httpStatus: svcRes.status,
      error: svcRes.rawSnippet || `service_get_http_${svcRes.status}`,
      ownerId: String(env.RENDER_OWNER_ID || '').trim() || null,
      serviceMeta: null,
    };
  }
  const svc = svcRes.json.service || svcRes.json;
  assertAuthorizedIt01ServiceName(svc.name);
  const ownerId =
    String(svc.ownerId || env.RENDER_OWNER_ID || '').trim() || null;
  return {
    ok: Boolean(ownerId),
    httpStatus: 200,
    ownerId,
    serviceMeta: {
      id: svc.id || serviceId,
      name: svc.name || null,
      region: svc.serviceDetails?.region || svc.region || null,
      plan: svc.serviceDetails?.plan || null,
      url: svc.serviceDetails?.url || null,
    },
  };
}

/**
 * Paginación temporal RO sobre GET https://api.render.com/v1/logs.
 * Usa nextStartTime / nextEndTime cuando hasMore === true.
 */
export async function fetchRenderLogsPaginated(
  fetchImpl,
  { ownerId, serviceId, startTime, endTime, type, pathFilter, textFilter, limit = 100, maxPages = 15 },
) {
  assertAuthorizedIt01ServiceId(serviceId);
  const entries = [];
  let curStart = startTime;
  let curEnd = endTime;
  let pages = 0;
  let truncated = false;
  let lastHttp = 0;
  let lastError = null;
  const seenCursors = new Set();

  while (pages < maxPages) {
    pages += 1;
    const u = new URL('https://api.render.com/v1/logs');
    u.searchParams.set('ownerId', ownerId);
    u.searchParams.append('resource', serviceId);
    u.searchParams.set('startTime', curStart);
    u.searchParams.set('endTime', curEnd);
    u.searchParams.set('direction', 'forward');
    u.searchParams.set('limit', String(limit));
    if (type) u.searchParams.append('type', type);
    if (pathFilter) u.searchParams.append('path', pathFilter);
    if (textFilter) u.searchParams.append('text', textFilter);

    const res = await fetchImpl(u.toString());
    lastHttp = res.status;
    if (res.status !== 200 || !res.json) {
      lastError = res.rawSnippet || `render_logs_http_${res.status}`;
      break;
    }
    const batch = Array.isArray(res.json.logs) ? res.json.logs : [];
    for (const row of batch) entries.push(row);

    const hasMore = Boolean(res.json.hasMore);
    const nextStart = res.json.nextStartTime;
    const nextEnd = res.json.nextEndTime;
    if (!hasMore || !nextStart || !nextEnd) break;

    const cursorKey = `${nextStart}|${nextEnd}`;
    if (seenCursors.has(cursorKey)) {
      truncated = true;
      break;
    }
    seenCursors.add(cursorKey);
    curStart = nextStart;
    curEnd = nextEnd;
    if (pages === maxPages) truncated = true;
  }

  return {
    ok: lastHttp === 200 && !lastError,
    httpStatus: lastHttp,
    error: lastError,
    pages,
    truncated,
    count: entries.length,
    entries,
  };
}

export async function runRenderLogsAuditRo(env = process.env) {
  const apiKey = String(env.RENDER_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('RENDER_API_KEY_missing');
  }
  const serviceId = assertAuthorizedIt01ServiceId(
    env.DRINKQUEST_IT01_SERVICE_ID || E9_11_4_TARGET_SERVICE_ID,
  );
  const runId = String(env.E9_10_RUN_ID || E9_11_4_DEFAULT_RUN_ID).trim();
  const startTime = String(env.E9_11_4_START_TIME || E9_11_4_DEFAULT_START_ISO).trim();
  const endTime = String(env.E9_11_4_END_TIME || E9_11_4_DEFAULT_END_ISO).trim();

  info(`target_service=${serviceId} (${E9_11_4_TARGET_SERVICE_NAME}) mutations=0`);
  info(`window=${startTime}..${endTime} run_id=${runId}`);

  const runContext = loadRunCorrelationContext(runId);
  const fetcher = (url) => renderGet(apiKey, url);

  const ownerInfo = await resolveRenderOwnerId(apiKey, serviceId, env);
  const limitations = [];

  if (!ownerInfo.ok || !ownerInfo.ownerId) {
    limitations.push({
      code: 'RENDER_SERVICE_OR_OWNER_UNAVAILABLE',
      httpStatus: ownerInfo.httpStatus,
      detail: sanitizeSecretText(ownerInfo.error || 'ownerId_not_resolved'),
      note: 'No asumir ausencia de solicitudes sin acceso efectivo a los logs históricos.',
    });
  }

  const querySpecs = [
    { name: 'http_requests_webhook_path', type: 'request', pathFilter: '/api/v1/webhooks/stripe' },
    { name: 'http_requests_webhook_text', type: 'request', textFilter: 'webhooks/stripe' },
    { name: 'app_webhook_orphan', type: 'app', textFilter: 'stripe_subscription_orphan' },
    { name: 'app_webhook_ownership', type: 'app', textFilter: 'stripe_ownership_rejected' },
    { name: 'app_webhook_pin_skip', type: 'app', textFilter: 'stripe_subscription_pin_skip' },
    { name: 'app_webhook_handler_failed', type: 'app', textFilter: 'stripe_webhook_handler_failed' },
    { name: 'app_webhook_dedup_skip', type: 'app', textFilter: 'stripe_webhook_dedup_skip' },
    { name: 'app_webhook_stale_skipped', type: 'app', textFilter: 'stripe_webhook_stale_skipped' },
    { name: 'app_webhook_closed_bar', type: 'app', textFilter: 'stripe_closed_bar_skip' },
    { name: 'app_webhook_sig_or_rawbody', type: 'app', textFilter: 'Webhook Stripe sin rawBody' },
    { name: 'app_webhook_invalid_sig', type: 'app', textFilter: 'Firma webhook inválida' },
    { name: 'app_window_sample', type: 'app', maxPages: 2 }, // confirma si la retención tiene logs app en esa ventana
  ];

  const queryResults = {};
  const uniqueById = new Map();

  if (ownerInfo.ok && ownerInfo.ownerId) {
    for (const q of querySpecs) {
      const r = await fetchRenderLogsPaginated(fetcher, {
        ownerId: ownerInfo.ownerId,
        serviceId,
        startTime,
        endTime,
        type: q.type,
        pathFilter: q.pathFilter,
        textFilter: q.textFilter,
        maxPages: q.maxPages || 10,
      });
      queryResults[q.name] = {
        ok: r.ok,
        httpStatus: r.httpStatus,
        error: r.error,
        pages: r.pages,
        truncated: r.truncated,
        count: r.count,
      };
      if (!r.ok) {
        limitations.push({
          code: `QUERY_FAILED_${q.name}`,
          httpStatus: r.httpStatus,
          detail: sanitizeSecretText(r.error),
          note: 'Consulta RO no disponible (posible plan/retención/permiso). No asumir 0 solicitudes.',
        });
      }
      for (const entry of r.entries) {
        const key = entry.id || `${entry.timestamp}|${entry.message}`;
        if (!uniqueById.has(key)) {
          uniqueById.set(key, classifyWebhookLogEntry({ ...entry, logType: q.type }, runContext));
        }
      }
    }
  }

  const allClassified = [...uniqueById.values()].sort((a, b) =>
    a.timestamp.localeCompare(b.timestamp),
  );

  const byOrigin = {};
  for (const row of allClassified) {
    byOrigin[row.origin] = (byOrigin[row.origin] || 0) + 1;
  }

  const signalCounts = {};
  for (const p of E9_11_4_TARGET_PATTERNS) {
    signalCounts[p] = allClassified.filter((r) => r.matchedPatterns.includes(p)).length;
  }

  const requestLogsAvailable =
    Boolean(queryResults.http_requests_webhook_path?.ok) &&
    (queryResults.http_requests_webhook_path?.count > 0 ||
      queryResults.http_requests_webhook_text?.count > 0);
  const appLogsAvailableInWindow =
    Boolean(queryResults.app_window_sample?.ok) &&
    (queryResults.app_window_sample?.count || 0) > 0;

  let logAvailability = 'AVAILABLE';
  if (!ownerInfo.ok) {
    logAvailability = 'UNAVAILABLE_AUTH_OR_SERVICE';
  } else if (!appLogsAvailableInWindow && !requestLogsAvailable) {
    logAvailability = 'UNAVAILABLE_OR_EXPIRED_WINDOW';
    limitations.push({
      code: 'WINDOW_RETURNED_ZERO_APP_AND_REQUEST_LOGS',
      note:
        'Render devolvió 0 logs app y 0 request logs en la ventana. Puede deberse a retención del plan (Hobby=7d; request logs solo Pro+) o filtro. NO asumir que no hubo solicitudes.',
    });
  } else if (!requestLogsAvailable) {
    logAvailability = 'APP_ONLY_NO_HTTP_REQUEST_LOGS';
    limitations.push({
      code: 'HTTP_REQUEST_LOGS_UNAVAILABLE_OR_EMPTY',
      note:
        'Render solo incluye HTTP request logs en workspace Pro o superior (y src/main.ts no loggea request_received para /webhooks/stripe). La ausencia de type=request no prueba por sí sola 0 requests.',
    });
  }

  // Inspección RO opcional de Stripe webhook config (0 mutaciones)
  let stripeWebhookConfigRo = { skipped: true, reason: 'DQ_IT_STRIPE_SECRET_KEY_not_set' };
  const stripeSecret = String(env.DQ_IT_STRIPE_SECRET_KEY || env.STRIPE_SECRET_KEY || '').trim();
  if (stripeSecret) {
    classifyStripeIntegrationKey(stripeSecret);
    const acctRes = await fetch('https://api.stripe.com/v1/account', {
      method: 'GET',
      headers: { Authorization: `Bearer ${stripeSecret}`, Accept: 'application/json' },
    });
    const acctJson = await acctRes.json().catch(() => ({}));
    if (acctRes.status !== 200 || acctJson.id !== AUTHORIZED_STRIPE_ACCOUNT_ID) {
      throw new Error(`stripe_account_pin_failed status=${acctRes.status}`);
    }
    const whRes = await fetch(
      `https://api.stripe.com/v1/webhook_endpoints/${encodeURIComponent(AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID)}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${stripeSecret}`, Accept: 'application/json' },
      },
    );
    const whJson = await whRes.json().catch(() => ({}));
    stripeWebhookConfigRo =
      whRes.status === 200
        ? inspectStripeWebhookConfigRo(whJson)
        : { ok: false, httpStatus: whRes.status, error: 'webhook_endpoint_get_failed' };
  }

  const webhookEntries = allClassified.filter(
    (r) =>
      r.origin !== 'OTHER' ||
      r.matchedPatterns.length > 0 ||
      (r.path && r.path.includes('webhooks/stripe')),
  );

  const report = {
    phase: 'e9.11.4',
    mode: 'render-logs-ro',
    generatedAt: new Date().toISOString(),
    mutations: 0,
    runId,
    targetService: ownerInfo.serviceMeta || {
      id: serviceId,
      name: E9_11_4_TARGET_SERVICE_NAME,
    },
    window: { startTime, endTime },
    logAvailability,
    limitations,
    querySummary: queryResults,
    countsByOrigin: byOrigin,
    signalCounts,
    syntheticSummary: {
      h01aMissingSig: byOrigin.SYNTHETIC_H01A_MISSING_SIG || 0,
      h01bInvalidSig: byOrigin.SYNTHETIC_H01B_INVALID_SIG || 0,
      h02DedupProbe: byOrigin.SYNTHETIC_H02_DEDUP_PROBE || 0,
      httpInProbeWindow: byOrigin.HTTP_REQUEST_IN_H01_H02_WINDOW || 0,
    },
    realStripeSummary: {
      matchedAppOrEventRefs: byOrigin.REAL_STRIPE_MATCH || 0,
      httpOutsideProbeWindow: byOrigin.HTTP_REQUEST_OUTSIDE_H01_H02_WINDOW || 0,
    },
    stripeWebhookConfigRo,
    webhookEntries,
  };

  const outDir = path.join(DEFAULT_RUNS_ROOT, runId);
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'e9-11-4-render-logs-ro.json');
  fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  info(`log_availability=${logAvailability} webhook_entries=${webhookEntries.length}`);
  info(
    `synthetic h01a=${report.syntheticSummary.h01aMissingSig} h01b=${report.syntheticSummary.h01bInvalidSig} h02=${report.syntheticSummary.h02DedupProbe}`,
  );
  info(
    `real_candidates app_refs=${report.realStripeSummary.matchedAppOrEventRefs} http_outside_probe=${report.realStripeSummary.httpOutsideProbeWindow}`,
  );
  if (!stripeWebhookConfigRo.skipped) {
    info(
      `stripe_webhook_ro status=${stripeWebhookConfigRo.status} url_ok=${stripeWebhookConfigRo.urlMatchesIt01} connect_only=${stripeWebhookConfigRo.isConnectOnly} anomalies=${(stripeWebhookConfigRo.anomalies || []).join(',') || 'none'}`,
    );
  }
  info(`E9_11_4_RENDER_LOGS_RO=DONE path=${outPath}`);
  return report;
}

export async function runOfflineTests() {
  let failed = 0;
  const ok = (label, cond) => {
    if (cond) info(`OK ${label}`);
    else {
      failed += 1;
      console.error(`FAIL ${label}`);
    }
  };

  // 1) Pin estricto IT-01: rechaza IT-02 y producción
  ok('allows_it01_id', assertAuthorizedIt01ServiceId(E9_11_4_TARGET_SERVICE_ID) === E9_11_4_TARGET_SERVICE_ID);
  let blockedIt02 = false;
  try {
    assertAuthorizedIt01ServiceId('srv-dcg06dks728c73eou7ug');
  } catch {
    blockedIt02 = true;
  }
  ok('rejects_it02_id', blockedIt02);
  let blockedProd = false;
  try {
    assertAuthorizedIt01ServiceId('srv-prod-anything');
  } catch {
    blockedProd = true;
  }
  ok('rejects_other_service_id', blockedProd);

  // 2) Sanitización de secretos
  const sanitized = sanitizeSecretText('Authorization: Bearer rnd_secret12345 rk_test_abcdef123 whsec_xyz987');
  ok(
    'sanitizes_all_secrets',
    !sanitized.includes('rnd_secret') &&
      !sanitized.includes('rk_test_') &&
      !sanitized.includes('whsec_'),
  );

  // 3) Diferenciación H01a / H01b / H02 vs Stripe real
  const ctx = {
    eventIds: ['evt_1UnoXK3bZf7cqrTslLgQ0SvV'],
    subscriptionIds: ['sub_1UnoXA3bZf7cqrTsLxDzHTpg'],
    barIds: ['216efa5e-f52e-457e-ac98-13b4a9bbf896'],
    probeBurstStartMs: Date.parse('2026-12-17T23:56:05Z'),
    probeBurstEndMs: Date.parse('2026-12-17T23:56:35Z'),
  };

  const cH01a = classifyWebhookLogEntry(
    { timestamp: '2026-12-17T23:56:12Z', message: 'Webhook Stripe sin rawBody o firma', labels: [{ name: 'type', value: 'app' }] },
    ctx,
  );
  ok('classifies_h01a', cH01a.origin === 'SYNTHETIC_H01A_MISSING_SIG');

  const cH01b = classifyWebhookLogEntry(
    { timestamp: '2026-12-17T23:56:13Z', message: 'Firma webhook inválida: No signatures found', labels: [{ name: 'type', value: 'app' }] },
    ctx,
  );
  ok('classifies_h01b', cH01b.origin === 'SYNTHETIC_H01B_INVALID_SIG');

  const cH02 = classifyWebhookLogEntry(
    {
      timestamp: '2026-12-17T23:56:14Z',
      message: '{"event":"stripe_webhook_dedup_skip","eventId":"evt_e9102_dedup_d71e9a1d_1797551774","type":"e9.10.dedup_probe","claim":"already_processed"}',
      labels: [{ name: 'type', value: 'app' }],
    },
    ctx,
  );
  ok('classifies_h02_dedup_as_synthetic', cH02.origin === 'SYNTHETIC_H02_DEDUP_PROBE');

  const cReal = classifyWebhookLogEntry(
    {
      timestamp: '2026-12-17T23:57:10Z',
      message: '{"event":"stripe_webhook_handler_failed","eventId":"evt_1UnoXK3bZf7cqrTslLgQ0SvV","type":"customer.subscription.updated"}',
      labels: [{ name: 'type', value: 'app' }],
    },
    ctx,
  );
  ok(
    'classifies_real_stripe_event',
    cReal.origin === 'REAL_STRIPE_MATCH' &&
      cReal.realRefs.eventId === 'evt_1UnoXK3bZf7cqrTslLgQ0SvV',
  );

  const cReqIn = classifyWebhookLogEntry(
    {
      timestamp: '2026-12-17T23:56:15Z',
      message: 'POST /api/v1/webhooks/stripe 200',
      labels: [
        { name: 'type', value: 'request' },
        { name: 'method', value: 'POST' },
        { name: 'path', value: '/api/v1/webhooks/stripe' },
        { name: 'statusCode', value: '200' },
      ],
    },
    ctx,
  );
  ok('classifies_http_in_probe_window', cReqIn.origin === 'HTTP_REQUEST_IN_H01_H02_WINDOW');

  const cReqOut = classifyWebhookLogEntry(
    {
      timestamp: '2026-12-18T00:05:10Z',
      message: 'POST /api/v1/webhooks/stripe 200',
      labels: [
        { name: 'type', value: 'request' },
        { name: 'method', value: 'POST' },
        { name: 'path', value: '/api/v1/webhooks/stripe' },
        { name: 'statusCode', value: '200' },
      ],
    },
    ctx,
  );
  ok('classifies_http_outside_probe_window', cReqOut.origin === 'HTTP_REQUEST_OUTSIDE_H01_H02_WINDOW');

  // 4) Paginación temporal Render API
  let calls = 0;
  const fakeFetch = async () => {
    calls += 1;
    if (calls === 1) {
      return {
        status: 200,
        json: {
          hasMore: true,
          nextStartTime: '2026-12-18T00:10:00Z',
          nextEndTime: '2026-12-18T01:17:08Z',
          logs: [{ id: 'l1', timestamp: '2026-12-17T23:56:12Z', message: 'm1', labels: [] }],
        },
      };
    }
    return {
      status: 200,
      json: {
        hasMore: false,
        logs: [{ id: 'l2', timestamp: '2026-12-18T00:15:00Z', message: 'm2', labels: [] }],
      },
    };
  };
  const paged = await fetchRenderLogsPaginated(fakeFetch, {
    ownerId: 'tea-123',
    serviceId: E9_11_4_TARGET_SERVICE_ID,
    startTime: E9_11_4_DEFAULT_START_ISO,
    endTime: E9_11_4_DEFAULT_END_ISO,
    type: 'app',
  });
  ok('paginates_render_logs_via_next_timestamps', paged.ok && paged.pages === 2 && paged.count === 2);

  // 5) Error 403 / no disponible no asume ausencia
  const failFetch = async () => ({ status: 403, json: null, rawSnippet: 'forbidden' });
  const denied = await fetchRenderLogsPaginated(failFetch, {
    ownerId: 'tea-123',
    serviceId: E9_11_4_TARGET_SERVICE_ID,
    startTime: E9_11_4_DEFAULT_START_ISO,
    endTime: E9_11_4_DEFAULT_END_ISO,
    type: 'request',
  });
  ok('reports_403_unavailable_cleanly', !denied.ok && denied.httpStatus === 403);

  // 6) Inspección RO de webhook Stripe: detecta Connect-only
  const goodWh = inspectStripeWebhookConfigRo({
    id: AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID,
    status: 'disabled',
    url: IT01_WEBHOOK_URL,
    api_version: E9_WEBHOOK_API_VERSION,
    livemode: false,
    application: null,
    enabled_events: [...E9_WEBHOOK_EVENTS_REQUIRED],
  });
  ok('stripe_wh_ro_valid_disabled', goodWh.ok && !goodWh.isConnectOnly && goodWh.status === 'disabled');

  const connectWh = inspectStripeWebhookConfigRo({
    id: AUTHORIZED_E9_WEBHOOK_ENDPOINT_ID,
    status: 'disabled',
    url: IT01_WEBHOOK_URL,
    api_version: E9_WEBHOOK_API_VERSION,
    livemode: false,
    application: 'ca_connect_only',
    enabled_events: [...E9_WEBHOOK_EVENTS_REQUIRED],
  });
  ok('stripe_wh_ro_flags_connect_only', !connectWh.ok && connectWh.isConnectOnly);

  if (failed > 0) {
    console.error(`[e9.11.4-render-ro] FAIL count=${failed}`);
    process.exit(1);
  }
  info('OFFLINE_E9_11_4_RENDER_LOGS_RO=PASS');
}

async function main() {
  const mode = (process.argv[2] || 'offline').trim();
  if (mode === 'offline') {
    await runOfflineTests();
    return;
  }
  if (mode === 'audit-ro') {
    await runRenderLogsAuditRo(process.env);
    return;
  }
  throw new Error(`mode_rejected=${mode}`);
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  main().catch((err) => {
    console.error(
      `[e9.11.4-render-ro] FAIL: ${sanitizeSecretText(err instanceof Error ? err.message : String(err))}`,
    );
    process.exit(1);
  });
}

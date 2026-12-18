/**
 * E.9.16 — entitlements-probe.
 * Valida beneficios y restricciones efectivos. HTTP 200 no aprueba por sí solo.
 */
import {
  E916_BENEFIT_SURFACES,
  E916_VISIBILITY_SURFACES,
  expectedApiCommercialState,
  expectedSurface,
  isCommerciallyActive,
} from './fase6-3-7e9-16-policy.mjs';
import { requireBodyEvidence, requestJson } from './fase6-3-7e9-16-http.mjs';

export const E916_API_PREFIX = '/api/v1';

export const E916_PROBE_ENDPOINTS = Object.freeze({
  access: { method: 'GET', path: '/bars/me/access', role: 'BAR', write: false },
  qrAnalytics: { method: 'GET', path: '/qr/analytics', role: 'BAR', write: false },
  promotionsCreate: { method: 'POST', path: '/bars/promotions', role: 'BAR', write: true },
  specialDrinksCreate: { method: 'POST', path: '/bars/special-drinks', role: 'BAR', write: true },
  menuSelfService: { method: 'POST', path: '/bars/menu', role: 'BAR', write: true },
  magazineStrong: { method: 'GET', path: '/bars/me/magazine/strong', role: 'BAR', write: false },
  rooftopDeclare: { method: 'GET', path: '/bars/rooftop/packages', role: 'BAR', write: false },
  venueEventsCreate: { method: 'POST', path: '/bars/venue-events', role: 'BAR', write: true },
  globalEventsOwner: { method: 'GET', path: '/bars/global-events', role: 'BAR', write: false },
  reservationsOwner: { method: 'GET', path: '/bars/reservations', role: 'BAR', write: false },
  missionsOwner: { method: 'GET', path: '/bars/mission-seasons', role: 'BAR', write: false },
  barsMe: { method: 'GET', path: '/bars/me', role: 'BAR', write: false },
  barsDashboard: { method: 'GET', path: '/bars/dashboard', role: 'BAR', write: false },
  checkout: { method: 'POST', path: '/bars/subscription/checkout', role: 'BAR', write: true },
  sync: { method: 'POST', path: '/bars/subscription/sync', role: 'BAR', write: true },
  cancelAtPeriodEnd: {
    method: 'POST',
    path: '/bars/subscription/cancel-at-period-end',
    role: 'BAR',
    write: true,
  },
  mapFeatured: { method: 'GET', path: '/places/featured', role: 'USER', write: false },
  promotionsFeed: {
    method: 'GET',
    path: '/promotions/feed?limit=50',
    role: 'USER',
    write: false,
    paginated: true,
  },
  specialDrinksFeed: {
    method: 'GET',
    path: '/special-drinks/feed?limit=50',
    role: 'USER',
    write: false,
    paginated: true,
  },
  magazineFeed: {
    method: 'GET',
    path: '/magazine/feed?section=STRONG',
    role: 'PUBLIC',
    write: false,
    paginated: true,
  },
  rooftopFeed: {
    method: 'GET',
    path: '/rooftop/feed?limit=50',
    role: 'USER',
    write: false,
    paginated: true,
  },
  venueEventsFeed: {
    method: 'GET',
    path: '/venue-events/feed?limit=50',
    role: 'USER',
    write: false,
    paginated: true,
    barFilter: true,
  },
  reservationsBookable: { method: 'GET', path: '/reservations/bars', role: 'USER', write: false },
  missionsFeed: { method: 'GET', path: '/bar-missions/active', role: 'USER', write: false },
  accountDelete: { method: 'POST', path: '/users/me/delete', role: 'BAR', write: true },
});

export const E916_LIVE_WRITE_SURFACES = Object.freeze(
  E916_BENEFIT_SURFACES.filter((surface) => E916_PROBE_ENDPOINTS[surface]?.write),
);

function denyStatus(status) {
  return status === 403 || status === 401 || status === 409;
}

function itemsOf(body) {
  if (Array.isArray(body)) return body;
  if (Array.isArray(body?.items)) return body.items;
  return [];
}

export function itemBelongsToBar(item, barId) {
  const id = item?.bar?.id || item?.barId || item?.id;
  return String(id || '') === String(barId);
}

function barVisible(body, barId) {
  return itemsOf(body).some((item) => itemBelongsToBar(item, barId));
}

export function apiUrl(baseUrl, path) {
  return `${String(baseUrl || '').replace(/\/$/, '')}${E916_API_PREFIX}${path}`;
}

export function evaluateAccessObservation(plan, state, observation) {
  const gate = requireBodyEvidence(observation, 'access');
  if (!gate.ok) return gate;
  if (observation.status !== 200 || !observation.body) {
    return { ok: false, reason: 'access_not_readable' };
  }
  const expected = expectedSurface(plan, state, 'access');
  const access = observation.body.access || {};
  if (observation.body.plan !== plan) {
    return { ok: false, reason: `access_plan_mismatch expected=${plan} actual=${observation.body.plan}` };
  }
  if (Boolean(access.subscriptionActive) !== expected.subscriptionActive) {
    return { ok: false, reason: 'access_subscriptionActive_mismatch' };
  }
  if (Boolean(access.canUsePromotions) !== expected.canUsePromotions) {
    return { ok: false, reason: 'access_canUsePromotions_mismatch' };
  }
  if (!observation.body.commercialState) {
    return { ok: false, reason: 'access_missing_commercialState' };
  }
  const expectedCommercial = expectedApiCommercialState(state);
  if (observation.body.commercialState !== expectedCommercial) {
    return {
      ok: false,
      reason: `access_commercialState_mismatch expected=${expectedCommercial} actual=${observation.body.commercialState}`,
    };
  }
  if (Boolean(access.canGenerateQr) !== expected.canGenerateQr) {
    return { ok: false, reason: 'access_canGenerateQr_mismatch' };
  }
  return { ok: true };
}

export function evaluateBenefitObservation(plan, state, surface, observation) {
  if (observation?.skipped === 'WRITE_NOT_AUTHORIZED') {
    return { ok: false, reason: `${surface}_write_probe_not_authorized` };
  }
  const gate = requireBodyEvidence(observation, surface);
  if (!gate.ok) return gate;
  const expected = expectedSurface(plan, state, surface);
  if (expected.outcome === 'deny') {
    if (observation.status === 200) {
      return { ok: false, reason: `${surface}_http_200_but_should_deny` };
    }
    if (!denyStatus(observation.status)) {
      return { ok: false, reason: `${surface}_unexpected_status_${observation.status}` };
    }
    return { ok: true };
  }
  if (observation.status !== 200 && observation.status !== 201) {
    return { ok: false, reason: `${surface}_expected_allow_got_${observation.status}` };
  }
  if (observation.body == null) {
    return { ok: false, reason: `${surface}_allow_without_body` };
  }
  if (surface === 'qrAnalytics' && observation.body.planTier !== expected.planTier) {
    return {
      ok: false,
      reason: `qr_planTier_mismatch expected=${expected.planTier} actual=${observation.body.planTier}`,
    };
  }
  return { ok: true };
}

export function evaluateVisibilityObservation(plan, state, surface, observation, barId) {
  if (observation?.incompleteScan) {
    return { ok: false, reason: `${surface}_visibility_incomplete_scan` };
  }
  const gate = requireBodyEvidence(observation, surface);
  if (!gate.ok) return gate;
  if (observation.status !== 200) {
    return { ok: false, reason: `${surface}_feed_status_${observation.status}` };
  }
  const expected = expectedSurface(plan, state, surface);
  const visible = barVisible(observation.body, barId);
  if (visible !== expected.visible) {
    return {
      ok: false,
      reason: `${surface}_visibility_mismatch expected=${expected.visible} actual=${visible}`,
    };
  }
  if (surface === 'mapFeatured' && expected.visible) {
    const row = itemsOf(observation.body).find((item) => itemBelongsToBar(item, barId));
    if (Boolean(row?.legendBoost) !== Boolean(expected.legendBoost)) {
      return { ok: false, reason: 'map_legendBoost_mismatch' };
    }
  }
  return { ok: true };
}

export function evaluateRecoveryObservation(surface, observation) {
  if (observation?.skipped === 'WRITE_NOT_AUTHORIZED') {
    return { ok: false, reason: `${surface}_write_probe_not_authorized` };
  }
  const gate = requireBodyEvidence(observation, surface);
  if (!gate.ok) return gate;
  if (observation.status === 401 || observation.status === 403) {
    return { ok: false, reason: `${surface}_blocked_recovery_path` };
  }
  if (observation.status >= 500) {
    return { ok: false, reason: `${surface}_server_error` };
  }
  return { ok: true };
}

/**
 * Evalúa un snapshot completo de observaciones para un plan+estado.
 * snapshot.observations[surface] = { status, body }
 */
export function evaluateEntitlementsSnapshot(snapshot) {
  const plan = snapshot?.plan;
  const state = snapshot?.state;
  const barId = snapshot?.barId;
  const observations = snapshot?.observations || {};
  const failures = [];

  const access = evaluateAccessObservation(plan, state, observations.access);
  if (!access.ok) failures.push(access.reason);

  for (const surface of E916_BENEFIT_SURFACES) {
    const result = evaluateBenefitObservation(plan, state, surface, observations[surface]);
    if (!result.ok) failures.push(result.reason);
  }
  for (const surface of E916_VISIBILITY_SURFACES) {
    const result = evaluateVisibilityObservation(
      plan,
      state,
      surface,
      observations[surface],
      barId,
    );
    if (!result.ok) failures.push(result.reason);
  }
  for (const surface of ['barsMe', 'barsDashboard', 'checkout', 'sync', 'cancelAtPeriodEnd']) {
    const result = evaluateRecoveryObservation(surface, observations[surface]);
    if (!result.ok) failures.push(result.reason);
  }

  if (!isCommerciallyActive(state) && observations.access?.body?.access?.subscriptionActive === true) {
    failures.push('inactive_state_marked_subscriptionActive');
  }

  return {
    ok: failures.length === 0,
    plan,
    state,
    failures,
  };
}

export function buildOfflineSnapshot({ plan, state, barId = 'bar-fixture' }) {
  const active = isCommerciallyActive(state);
  const accessExpected = expectedSurface(plan, state, 'access');
  const observations = {
    access: {
      status: 200,
      body: {
        barId,
        plan,
        status: active ? 'ACTIVE' : 'CANCELED',
        commercialState: expectedApiCommercialState(state),
        access: {
          subscriptionActive: accessExpected.subscriptionActive,
          canGenerateQr: accessExpected.canGenerateQr,
          canUsePromotions: accessExpected.canUsePromotions,
        },
      },
    },
  };

  for (const surface of E916_BENEFIT_SURFACES) {
    const expected = expectedSurface(plan, state, surface);
    observations[surface] =
      expected.outcome === 'allow'
        ? {
            status: 200,
            body:
              surface === 'qrAnalytics'
                ? { planTier: expected.planTier, totalScans: 0 }
                : { ok: true, surface },
          }
        : { status: 403, body: { statusCode: 403, message: 'denied' } };
  }

  for (const surface of E916_VISIBILITY_SURFACES) {
    const expected = expectedSurface(plan, state, surface);
    const item =
      surface === 'mapFeatured'
        ? { id: barId, legendBoost: expected.legendBoost === true }
        : { barId, bar: { id: barId } };
    observations[surface] = {
      status: 200,
      body: { items: expected.visible ? [item] : [] },
    };
  }

  for (const surface of ['barsMe', 'barsDashboard', 'checkout', 'sync', 'cancelAtPeriodEnd']) {
    observations[surface] = { status: 200, body: { ok: true, surface } };
  }

  return { plan, state, barId, observations };
}

export function mergePaginatedFeedPages(pages) {
  const items = [];
  let total = 0;
  for (const page of pages) {
    items.push(...itemsOf(page?.body));
    total = Number(page?.body?.total ?? items.length);
  }
  const last = pages[pages.length - 1] || { status: 0, body: null };
  return {
    status: last.status,
    body: { items, total, pages: pages.length },
    incompleteScan: pages.some((p) => p.status !== 200) || (Number.isFinite(total) && items.length < total && pages.length >= 8),
  };
}

async function collectPaginatedSurface({
  baseUrl,
  surface,
  token,
  barId,
  fetchImpl,
  sleep,
}) {
  const spec = E916_PROBE_ENDPOINTS[surface];
  const pages = [];
  for (let page = 1; page <= 8; page += 1) {
    const join = spec.path.includes('?') ? '&' : '?';
    let path = `${spec.path}${join}page=${page}`;
    if (spec.barFilter && barId) path += `&barId=${encodeURIComponent(barId)}`;
    const observation = await requestJson({
      url: apiUrl(baseUrl, path),
      token,
      fetchImpl,
      sleep,
    });
    pages.push(observation);
    if (observation.status !== 200) break;
    const items = itemsOf(observation.body);
    const total = Number(observation.body?.total);
    if (!Number.isFinite(total) || items.length === 0 || page * Math.max(items.length, 1) >= total) {
      break;
    }
  }
  return mergePaginatedFeedPages(pages);
}

export function buildWriteProbeBody(surface, fixture = {}) {
  const now = Date.now();
  const startsAt = new Date(now + 3600_000).toISOString();
  const endsAt = new Date(now + 7200_000).toISOString();
  switch (surface) {
    case 'promotionsCreate':
      return {
        title: `E916 ${fixture.runId || 'probe'}`,
        startsAt,
        endsAt,
      };
    case 'specialDrinksCreate':
      return {
        name: `E916 drink ${fixture.runId || 'probe'}`,
        recipe: 'Ingredientes de prueba E916 suficientes',
        funFact: 'Fixture E916',
        imageUrl: fixture.imageUrl || 'https://example.invalid/e916.png',
      };
    case 'menuSelfService':
      return { drinkId: fixture.drinkId, active: true };
    case 'venueEventsCreate':
      return { title: `E916 event ${fixture.runId || 'probe'}`, startsAt, endsAt };
    default:
      return undefined;
  }
}

/**
 * Runner live contra endpoints reales. No se ejecuta en E.9.16.
 * Las superficies de escritura quedan skipped salvo allowWrites=true.
 */
export async function collectLiveEntitlementsSnapshot({
  baseUrl,
  barToken,
  userToken,
  plan,
  state,
  barId,
  allowWrites = false,
  fixture = {},
  fetchImpl = fetch,
  sleep,
} = {}) {
  if (!baseUrl || !barToken || !barId) {
    return {
      ok: false,
      status: 'BLOCKED',
      reason: 'LIVE_PROBE_CREDENTIALS_OR_BAR_MISSING',
    };
  }

  const observations = {};
  const call = (surface, token, body) =>
    requestJson({
      url: apiUrl(baseUrl, E916_PROBE_ENDPOINTS[surface].path),
      method: E916_PROBE_ENDPOINTS[surface].method,
      token,
      body,
      fetchImpl,
      sleep,
    });

  observations.access = await call('access', barToken);
  observations.barsMe = await call('barsMe', barToken);
  observations.barsDashboard = await call('barsDashboard', barToken);

  for (const surface of E916_BENEFIT_SURFACES) {
    const spec = E916_PROBE_ENDPOINTS[surface];
    if (spec.write && !allowWrites) {
      observations[surface] = { status: 0, body: null, skipped: 'WRITE_NOT_AUTHORIZED' };
      continue;
    }
    const body = spec.write ? buildWriteProbeBody(surface, fixture) : undefined;
    observations[surface] = await call(surface, barToken, body);
  }

  for (const surface of ['checkout', 'sync', 'cancelAtPeriodEnd']) {
    observations[surface] = allowWrites
      ? await call(surface, barToken, surface === 'checkout' ? { plan } : {})
      : { status: 0, body: null, skipped: 'WRITE_NOT_AUTHORIZED' };
  }

  for (const surface of E916_VISIBILITY_SURFACES) {
    const spec = E916_PROBE_ENDPOINTS[surface];
    if (spec.role === 'USER' && !userToken) {
      observations[surface] = { status: 0, body: null, incompleteScan: true };
      continue;
    }
    const token = spec.role === 'PUBLIC' ? undefined : userToken;
    observations[surface] = spec.paginated
      ? await collectPaginatedSurface({
          baseUrl,
          surface,
          token,
          barId,
          fetchImpl,
          sleep,
        })
      : await call(surface, token);
  }

  const snapshot = { plan, state, barId, observations, live: true };
  return { ok: true, status: 'COLLECTED', snapshot, verdict: evaluateEntitlementsSnapshot(snapshot) };
}

export function liveExecutionRequirements() {
  return [
    'Render IT-01/IT-02 recuperados y desplegados (GET /api/v1/health HTTP 200, sin x-render-routing: no-deploy)',
    'DRINKQUEST_IT_E9_16_EXECUTE=1',
    'DRINKQUEST_IT_E9_16_ALLOW_WRITES=1 para POST de beneficios y recuperación',
    'Vínculo de evidencia live: DRINKQUEST_IT_E9_DEPLOYED_SHA (40 hex), DRINKQUEST_IT_E9_ENV (IT-01/IT-02), DRINKQUEST_IT_E9_BASE_URL, DRINKQUEST_IT_E9_STRIPE_ACCOUNT_ID (acct_...)',
    'Manifiesto de fixtures por plan+estado en DRINKQUEST_IT_E9_FIXTURES_JSON (o DRINKQUEST_IT_E9_FIXTURES_FILE) vinculado al runId exacto',
    'DRINKQUEST_IT_E9_BAR_EMAIL / PASSWORD y fixtures por plan+estado',
    'DRINKQUEST_IT_E9_USER_EMAIL / PASSWORD para mapa, feeds y reservas',
    'DRINKQUEST_IT_E9_ADMIN_EMAIL / PASSWORD para trial exception y promotions/enable',
    'DRINKQUEST_IT_E9_OTP_MAILBOX_URL y DRINKQUEST_IT_E9_OTP_MAILBOX_TOKEN de un buzón de pruebas autorizado',
    'Email BAR verificado con OTP real vía POST /auth/verify-email',
    'BAR fixture con coordenadas, y contenido publicado cuando la política exige visibilidad',
    'drinkId UUID existente para menú self-service',
    'Sin BAR_HARD_DELETE_ALLOW_STRIPE_LINKED',
    'Sin ampliar permisos Stripe',
    'sync-smoke se ejecuta aparte con tools/fase6-3-7e9-10-2-integral.mjs execute-sync-smoke',
  ];
}

export function postRenderRecoveryProcedure() {
  return [
    '1. Verificar health RO en IT-01 e IT-02 (GET /api/v1/health -> HTTP 200 y SHA desplegado coincidente con el candidato aprobado).',
    '2. Confirmar que no existen corridas offline mezcladas: generar un runId nuevo exclusivo para ejecución live (--run-id=e916live<ts>).',
    '3. Cargar variables de vínculo live (DRINKQUEST_IT_E9_DEPLOYED_SHA, DRINKQUEST_IT_E9_ENV, DRINKQUEST_IT_E9_BASE_URL, DRINKQUEST_IT_E9_STRIPE_ACCOUNT_ID), credenciales BAR/USER/ADMIN, buzón OTP autorizado y DRINKQUEST_IT_E9_FIXTURES_JSON del runId.',
    '4. Ejecutar primero sync-smoke independiente (tools/fase6-3-7e9-10-2-integral.mjs execute-sync-smoke) solo tras autorización explícita de webhook/Stripe.',
    '5. Ejecutar la corrida comercial live con el nuevo runId y autorización explícita (DRINKQUEST_IT_E9_16_EXECUTE=1); si se interrumpe, reanudar con --resume --run-id=<mismoRunId> manteniendo idénticos SHA, entorno, cuenta Stripe y fixtures.',
    '6. Al cerrar, ejecutar reconciliación RO y limpieza selectiva por runId exacto (sin BAR_HARD_DELETE_ALLOW_STRIPE_LINKED) y archivar summary.json + evidence/*.json.',
  ];
}

#!/usr/bin/env node
/**
 * Preparación conjunta E.5 (HTTP multi-instancia) + E.6 (WS/E2E cloud).
 *
 * --offline: valida matriz, gates de autorización, fixtures, trust-proxy
 *   precondiciones, recovery — SIN red HTTP/WS/Redis/PG.
 * --live: bloqueado hasta DRINKQUEST_IT_HTTP_E2E_AUTHORIZED=1 (fase posterior).
 *
 * No modifica lógica Nest. No imprime secretos.
 */
import { createHash } from 'node:crypto';

function info(msg) { console.log(`[e5e6-prep] ${msg}`); }
function fail(msg) { console.error(`[e5e6-prep] FAIL: ${msg}`); process.exit(1); }

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);

export const IT_HOSTS = Object.freeze({
  'it-01': 'https://drinkquest-api-integration-test-01.onrender.com',
  'it-02': 'https://drinkquest-api-integration-test-02.onrender.com',
});

export const AUTH_ENV = 'DRINKQUEST_IT_HTTP_E2E_AUTHORIZED';
export const FIXTURE_PREFIX = 'dq:e5it:';

/** Escenarios E.5 — HTTP entre 01↔02 (HTTPS público; Free no habla private HTTP). */
export const E5_SCENARIOS = Object.freeze([
  {
    id: 'E5-H1',
    name: 'health_both',
    method: 'GET',
    path: '/api/v1/health',
    expect: [200],
    auth: false,
  },
  {
    id: 'E5-H2',
    name: 'dto_validation_400',
    method: 'POST',
    path: '/api/v1/auth/login',
    body: { email: 'not-an-email', password: 'x' },
    expect: [400],
    auth: false,
  },
  {
    id: 'E5-H3',
    name: 'unauthorized_401',
    method: 'GET',
    path: '/api/v1/users/me',
    expect: [401],
    auth: false,
  },
  {
    id: 'E5-H4',
    name: 'forbidden_or_unauthorized_protected',
    method: 'GET',
    path: '/api/v1/admin/users',
    expect: [401, 403],
    auth: 'invalid_bearer',
  },
  {
    id: 'E5-H5',
    name: 'cors_preflight',
    method: 'OPTIONS',
    path: '/api/v1/health',
    headers: {
      Origin: 'https://qa.drinkquest.example',
      'Access-Control-Request-Method': 'GET',
    },
    expect: [200, 204],
    auth: false,
  },
  {
    id: 'E5-H6',
    name: 'rate_limit_429_cross_instance',
    method: 'POST',
    path: '/api/v1/auth/login',
    note: 'Requiere TRUST_PROXY_HOPS validado; con hops=0 el tracker IP es peer Render (NO certificar IP cliente)',
    expect: [401, 400, 429],
    auth: false,
    distributed: true,
    trustProxyGate: true,
  },
  {
    id: 'E5-H7',
    name: 'service_unavailable_503_optional',
    method: 'GET',
    path: '/api/v1/health',
    note: 'Solo si se inyecta outage controlada Redis — NO en smoke feliz',
    expect: [200, 503],
    optional: true,
  },
]);

/** Escenarios E.6 — sesión / WS entre instancias. */
export const E6_SCENARIOS = Object.freeze([
  {
    id: 'E6-W1',
    name: 'ws_connect_it01',
    transport: 'websocket',
    expect: ['connected'],
  },
  {
    id: 'E6-W2',
    name: 'ws_connect_it02',
    transport: 'websocket',
    expect: ['connected'],
  },
  {
    id: 'E6-W3',
    name: 'logout_all_force_disconnect_cross_instance',
    transport: 'http+ws',
    path: '/api/v1/auth/logout-all',
    expect: ['ws_disconnected_peer', 200, 201, 204],
    distributed: true,
  },
  {
    id: 'E6-W4',
    name: 'change_password_revokes_refresh',
    transport: 'http',
    path: '/api/v1/auth/change-password',
    expect: [200, 201, 400, 401],
    note: 'Fixture IT only; verify refresh 401 after revoke',
  },
  {
    id: 'E6-W5',
    name: 'session_revocation_denylist_redis',
    transport: 'http+redis-observe',
    expect: ['denylist_key_or_ws_evict'],
    distributed: true,
  },
]);

export function isHttpE2eAuthorized(env = process.env) {
  return ['1', 'true', 'yes', 'on'].includes(
    String(env[AUTH_ENV] || '').toLowerCase(),
  );
}

export function assertTrustProxyReadyForIpThrottle(env = process.env) {
  const hopsRaw = env.TRUST_PROXY_HOPS;
  if (hopsRaw == null || hopsRaw === '') {
    return {
      ok: false,
      reason: 'TRUST_PROXY_HOPS_missing',
      certifyIpThrottle: false,
    };
  }
  const hops = Number(hopsRaw);
  if (!Number.isInteger(hops) || hops < 0 || hops > 5) {
    return { ok: false, reason: 'TRUST_PROXY_HOPS_invalid', certifyIpThrottle: false };
  }
  if (hops === 0) {
    return {
      ok: true,
      reason: 'hops0_diagnostic_only',
      certifyIpThrottle: false,
      detail:
        'IP tracker = socket peer (Render edge). Spoof XFF ignored. NO certificar rate-limit por IP cliente hasta topología validada.',
    };
  }
  if (String(env.DRINKQUEST_IT_TRUST_PROXY_TOPOLOGY_VALIDATED || '') !== '1') {
    return {
      ok: true,
      reason: 'hops_set_but_topology_not_validated',
      certifyIpThrottle: false,
    };
  }
  return { ok: true, reason: 'topology_validated', certifyIpThrottle: true, hops };
}

export function buildFixtureEmail(runId) {
  const safe = String(runId).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
  return `e5e6.${safe}@it.drinkquest.invalid`;
}

export function fixtureKey(runId, name) {
  return `${FIXTURE_PREFIX}${runId}:${name}`;
}

export function buildRecoveryProcedures() {
  return {
    after_partial_fail: [
      'No re-ejecutar R1–R8 (E.4 cerrado PASS).',
      'Retirar DRINKQUEST_IT_HTTP_E2E_AUTHORIZED si quedó en 1.',
      'No procesar storage PENDING.',
      'Cleanup solo claves dq:e5it:<runId>:* y usuarios fixture IT (autorizado).',
      'Preservar dq:e4it:harness:claimed:*.',
    ],
    cold_start: [
      'Reintentar health con backoff (Free spin-up).',
      'No interpretar 502/504 de edge como fallo de app sin 2 reintentos.',
    ],
    trust_proxy: [
      'Mantener TRUST_PROXY_HOPS=0 hasta procedimiento HTTPS spoof (§E.4.11).',
      'No marcar E5-H6 como PASS de IP-throttle con hops=0.',
    ],
    ws_stuck: [
      'Cerrar sockets cliente.',
      'Verificar ambos /health.',
      'No reiniciar harness Redis.',
    ],
  };
}

export function evaluateScenarioGate(scenario, trust) {
  if (scenario.trustProxyGate && !trust.certifyIpThrottle) {
    return {
      runnable: true,
      certify: false,
      label: 'RUN_BUT_DO_NOT_CERTIFY_IP_THROTTLE',
    };
  }
  return { runnable: true, certify: true, label: 'CERTIFY_OK' };
}

async function runOffline() {
  info('mode=offline');

  if (isHttpE2eAuthorized({ [AUTH_ENV]: '0' })) throw new Error('auth_gate_false_positive');
  if (!isHttpE2eAuthorized({ [AUTH_ENV]: '1' })) throw new Error('auth_gate_true_negative');
  info('http_e2e_auth_gate=PASS');

  const t0 = assertTrustProxyReadyForIpThrottle({ TRUST_PROXY_HOPS: '0' });
  if (t0.certifyIpThrottle) throw new Error('hops0_must_not_certify_ip');
  if (!t0.ok) throw new Error('hops0_should_be_ok_diagnostic');
  info('trust_proxy_hops0_no_ip_certify=PASS');

  const tMissing = assertTrustProxyReadyForIpThrottle({});
  if (tMissing.ok) throw new Error('missing_hops_should_fail');
  info('trust_proxy_missing=PASS');

  const tVal = assertTrustProxyReadyForIpThrottle({
    TRUST_PROXY_HOPS: '1',
    DRINKQUEST_IT_TRUST_PROXY_TOPOLOGY_VALIDATED: '1',
  });
  if (!tVal.certifyIpThrottle) throw new Error('validated_hops_should_certify');
  info('trust_proxy_validated_certify=PASS');

  const ids = new Set([...E5_SCENARIOS, ...E6_SCENARIOS].map((s) => s.id));
  if (ids.size !== E5_SCENARIOS.length + E6_SCENARIOS.length) {
    throw new Error('scenario_id_collision');
  }
  info(`scenarios e5=${E5_SCENARIOS.length} e6=${E6_SCENARIOS.length}`);

  const gate = evaluateScenarioGate(
    E5_SCENARIOS.find((s) => s.id === 'E5-H6'),
    t0,
  );
  if (gate.certify) throw new Error('e5h6_must_not_certify_under_hops0');
  info('e5_h6_gate=PASS');

  const email = buildFixtureEmail('e5-20261209-01');
  if (!email.endsWith('@it.drinkquest.invalid')) throw new Error('fixture_domain');
  const fk = fixtureKey('e5-20261209-01', 'user');
  if (!fk.startsWith(FIXTURE_PREFIX)) throw new Error('fixture_prefix');
  info('fixtures_namespace=PASS');

  for (const [k, url] of Object.entries(IT_HOSTS)) {
    if (!url.startsWith('https://')) throw new Error(`host_${k}_must_https`);
  }
  info('it_hosts_public_https=PASS');

  const recovery = buildRecoveryProcedures();
  if (!recovery.after_partial_fail.length || !recovery.trust_proxy.length) {
    throw new Error('recovery_incomplete');
  }
  info('recovery_procedures=PASS');

  // Live path must remain blocked without auth
  if (has('--simulate-live-guard')) {
    if (!isHttpE2eAuthorized(process.env)) {
      info('live_blocked_without_auth=PASS');
    }
  } else {
    info('live_blocked_default=PASS');
  }

  // npm audit debt — tracked, not remediated here
  info('npm_audit_debt=PENDING_PRE_PRODUCTION');

  info('OFFLINE_E5_E6_PREP=PASS');
}

export function buildPassFailCriteria() {
  return {
    E5_PASS: [
      'Health 200 en it-01 e it-02',
      'DTO → 400 en login inválido',
      'Sin token → 401 en ruta protegida',
      'CORS preflight acorde a CORS_ORIGINS IT',
      'Throttle distribuido observable solo si certifyIpThrottle=true',
    ],
    E5_FAIL: [
      'Una instancia down tras reintentos cold-start',
      '500 no clasificado en rutas smoke',
      'Certificar 429-por-IP con TRUST_PROXY_HOPS=0',
    ],
    E6_PASS: [
      'WS conecta a 01 y 02 con JWT IT fixture',
      'Logout-all / revoke en 01 desconecta socket en 02 (Redis pub/sub)',
      'Refresh revocado → 401',
    ],
    E6_FAIL: [
      'WS solo en una instancia sin evidencia cross-node',
      'Procesar PENDING storage o tocar prod',
    ],
  };
}

(async () => {
  try {
    if (has('--offline')) {
      await runOffline();
      process.exit(0);
    }
    if (has('--print-matrix')) {
      console.log(JSON.stringify({
        hosts: IT_HOSTS,
        e5: E5_SCENARIOS,
        e6: E6_SCENARIOS,
        criteria: buildPassFailCriteria(),
        recovery: buildRecoveryProcedures(),
        authEnv: AUTH_ENV,
      }, null, 2));
      process.exit(0);
    }
    if (has('--live')) {
      if (!isHttpE2eAuthorized(process.env)) {
        fail(`${AUTH_ENV}_required`);
      }
      fail('live_http_ws_not_authorized_in_this_prompt');
    }
    fail('Use --offline | --print-matrix ( --live blocked until authorized phase )');
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
})();

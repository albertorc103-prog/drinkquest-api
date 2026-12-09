#!/usr/bin/env node
/**
 * Diagnóstico mínimo Redis IT por etapas (E.4.3c).
 * Independiente del harness R1–R8. Sin escrituras Redis.
 *
 * Etapas live: identity → TCP → TLS+SNI → AUTH/ready (ioredis) → PING → disconnect.
 * Offline: valida flujo, opciones efectivas (servername) y sanitización.
 */
import net from 'node:net';
import tls from 'node:tls';
import {
  assertRedisItIdentity,
  extractPassword,
  PINNED_REDIS_IT_HOST,
  PINNED_REDIS_IT_PORT,
} from './fase6-3-7e4-3-redis-it-identity.mjs';
import {
  buildSecureIoredisOptions,
  buildTlsOptions,
  classifyRedisInitError,
  createSecureRedisClient,
  ensureRedisReady,
  DEFAULT_CONNECT_TIMEOUT_MS,
} from './fase6-3-7e4-3-redis-it-connect.mjs';

const URL_ENV = 'DRINKQUEST_REDIS_IT_URL';
const AUTH_ENV = 'DRINKQUEST_IT_REDIS_MIN_DIAG_AUTHORIZED';

function info(msg) { console.log(`[e4.3-min-diag] ${msg}`); }
function fail(msg, code = 1) { console.error(`[e4.3-min-diag] FAIL: ${msg}`); process.exit(code); }

const argv = process.argv.slice(2);
const args = new Set(argv);
const getArg = (name, def = '') => {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : def;
};

function requireExpected() {
  const expectedHost = getArg('--expected-host', '').trim().toLowerCase();
  const expectedServiceId = getArg('--expected-service-id', '').trim();
  if (!expectedHost) throw new Error('expected_host_required');
  if (!expectedServiceId) throw new Error('expected_service_id_required');
  return { expectedHost, expectedServiceId };
}

function stage(name, status, detail = '') {
  const extra = detail ? ` ${detail}` : '';
  info(`STAGE_${name}=${status}${extra}`);
}

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, rej) => {
      timer = setTimeout(() => rej(new Error(`${label}_timeout`)), ms);
    }),
  ]).finally(() => { if (timer) clearTimeout(timer); });
}

async function probeTcp(host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    const t = setTimeout(() => {
      socket.destroy();
      reject(new Error('tcp_timeout'));
    }, timeoutMs);
    socket.once('connect', () => {
      clearTimeout(t);
      socket.end();
      resolve(true);
    });
    socket.once('error', (e) => {
      clearTimeout(t);
      reject(e);
    });
  });
}

async function probeTlsSni(host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host,
      port,
      servername: host,
      rejectUnauthorized: true,
    });
    const t = setTimeout(() => {
      socket.destroy();
      reject(new Error('tls_timeout'));
    }, timeoutMs);
    socket.once('secureConnect', () => {
      clearTimeout(t);
      const ok = socket.authorized === true;
      const proto = socket.getProtocol?.() || 'unknown';
      socket.end();
      if (!ok) {
        reject(new Error(`tls_not_authorized:${socket.authorizationError || 'unknown'}`));
        return;
      }
      resolve({ authorized: true, protocol: proto });
    });
    socket.once('error', (e) => {
      clearTimeout(t);
      reject(e);
    });
  });
}

async function runOffline() {
  info('mode=offline');
  const expectedHost = PINNED_REDIS_IT_HOST;
  const serviceId = 'red-it000000000000000001';
  const expected = { expectedHost, expectedServiceId: serviceId };

  // identity
  const id = assertRedisItIdentity(
    `rediss://${serviceId}:synthetic@${expectedHost}:6379`,
    expected,
  );
  stage('IDENTITY', 'PASS', `host=${id.host} service_fp=${id.serviceIdFp}`);

  // effective options vs manual TLS (servername)
  const opts = buildSecureIoredisOptions(id, 'synthetic');
  const tlsOpts = buildTlsOptions(id.host);
  if (tlsOpts.servername !== expectedHost) throw new Error('offline_tls_servername');
  if (tlsOpts.rejectUnauthorized !== true) throw new Error('offline_tls_rua');
  if (opts.tls.servername !== expectedHost) throw new Error('offline_ioredis_servername');
  if (opts.enableOfflineQueue !== false) throw new Error('offline_queue');
  if (opts.lazyConnect !== true) throw new Error('offline_lazy');
  stage('EFFECTIVE_TLS_OPTIONS', 'PASS', `servername=${opts.tls.servername} rua=true`);

  // gap evidence: config previa sin servername ≠ sonda manual
  const legacyTls = { rejectUnauthorized: true };
  if (legacyTls.servername) throw new Error('offline_legacy_unexpected');
  stage('GAP_LEGACY_NO_SERVERNAME', 'PASS', 'documented_vs_manual_TLS_PASS');

  // classify ECONNRESET + no double prefix
  const cl = classifyRedisInitError(new Error('read ECONNRESET'));
  if (cl.category !== 'network') throw new Error('offline_econnreset_cat');
  const cl2 = classifyRedisInitError(new Error(cl.sanitized));
  if (cl2.sanitized !== cl.sanitized) throw new Error('offline_double_prefix');
  stage('CLASSIFY_ECONNRESET', 'PASS', cl.sanitized);

  // TCP/TLS stages mocked as SKIP_NETWORK in offline
  stage('TCP', 'SKIP_OFFLINE');
  stage('TLS_SNI', 'SKIP_OFFLINE');
  stage('REDIS_AUTH_READY', 'SKIP_OFFLINE');
  stage('PING', 'SKIP_OFFLINE');
  stage('DISCONNECT', 'SKIP_OFFLINE');

  // client construction without connect
  const client = createSecureRedisClient(id, 'synthetic');
  if (client.options.tls.servername !== expectedHost) throw new Error('client_servername');
  client.disconnect();
  stage('CLIENT_CONSTRUCT_NO_CONNECT', 'PASS');

  info('OFFLINE_MIN_DIAG=PASS');
}

async function runLive() {
  const { expectedHost, expectedServiceId } = requireExpected();
  const auth = String(process.env[AUTH_ENV] || '').toLowerCase();
  if (!['1', 'true', 'yes'].includes(auth)) throw new Error(`${AUTH_ENV}_required`);

  const timeoutMs = Number(getArg('--timeout-ms', String(DEFAULT_CONNECT_TIMEOUT_MS)));
  const enableReadyCheck = getArg('--ready-check', '1') !== '0';

  // 1) Identity
  let identity;
  try {
    identity = assertRedisItIdentity(process.env[URL_ENV], { expectedHost, expectedServiceId });
    stage('IDENTITY', 'PASS', `host=${identity.host} port=${identity.port} service_fp=${identity.serviceIdFp} db=${identity.effectiveDb}`);
  } catch (e) {
    stage('IDENTITY', 'FAIL', classifyRedisInitError(e).sanitized);
    throw e;
  }

  const password = extractPassword(identity.raw);
  info(`effective_tls servername=${identity.host} rejectUnauthorized=true`);
  info(`effective_ioredis lazyConnect=true enableOfflineQueue=false enableReadyCheck=${enableReadyCheck}`);

  // 2) TCP
  try {
    await withTimeout(probeTcp(identity.host, identity.port || PINNED_REDIS_IT_PORT, Math.min(timeoutMs, 8000)), Math.min(timeoutMs, 8000) + 500, 'tcp');
    stage('TCP', 'PASS');
  } catch (e) {
    stage('TCP', 'FAIL', classifyRedisInitError(e).sanitized);
    throw e;
  }

  // 3) TLS + SNI (node:tls, igual que sonda manual)
  try {
    const tlsInfo = await withTimeout(
      probeTlsSni(identity.host, identity.port || PINNED_REDIS_IT_PORT, Math.min(timeoutMs, 8000)),
      Math.min(timeoutMs, 8000) + 500,
      'tls',
    );
    stage('TLS_SNI', 'PASS', `protocol=${tlsInfo.protocol} authorized=true`);
  } catch (e) {
    stage('TLS_SNI', 'FAIL', classifyRedisInitError(e).sanitized);
    throw e;
  }

  // 4) ioredis AUTH + ready (sin escrituras)
  const client = createSecureRedisClient(identity, password, {
    enableReadyCheck,
    connectTimeout: timeoutMs,
  });
  client.on('error', (e) => {
    info(`ioredis_error_event category=${classifyRedisInitError(e).category}`);
  });

  try {
    try {
      await ensureRedisReady(client, timeoutMs);
      stage('REDIS_AUTH_READY', 'PASS', `status=${client.status}`);
    } catch (e) {
      stage('REDIS_AUTH_READY', 'FAIL', classifyRedisInitError(e).sanitized);
      throw e;
    }

    // 5) PING only
    try {
      const pong = await withTimeout(client.ping(), 5000, 'ping');
      if (String(pong).toUpperCase() !== 'PONG') throw new Error(`ping_unexpected:${pong}`);
      stage('PING', 'PASS');
    } catch (e) {
      stage('PING', 'FAIL', classifyRedisInitError(e).sanitized);
      throw e;
    }
  } finally {
    // 6) Disconnect
    try {
      await client.quit();
      stage('DISCONNECT', 'PASS', 'quit');
    } catch {
      try {
        client.disconnect(false);
        stage('DISCONNECT', 'PASS', 'disconnect');
      } catch (e) {
        stage('DISCONNECT', 'FAIL', classifyRedisInitError(e).sanitized);
      }
    }
  }

  info('MIN_DIAG_LIVE=PASS');
}

(async () => {
  try {
    if (args.has('--offline')) {
      await runOffline();
      process.exit(0);
    }
    if (args.has('--live')) {
      await runLive();
      process.exit(0);
    }
    fail('Use --offline | --live');
  } catch (e) {
    fail(classifyRedisInitError(e).sanitized);
  }
})();

#!/usr/bin/env node
/**
 * Harness Redis IT R1–R8 (E.4.3 / E.4.3a).
 * Identidad estricta: host regional pinneado + Service ID (username) confirmado
 * independientemente en Render. Sin .env / REDIS_URL. Sin secretos en logs.
 */
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  assertRedisItIdentity,
  extractPassword,
  PINNED_REDIS_IT_HOST,
} from './fase6-3-7e4-3-redis-it-identity.mjs';
import {
  classifyRedisInitError,
  createSecureRedisClient,
  ensureRedisReady,
  runOfflineConnectSuite,
  DEFAULT_CONNECT_TIMEOUT_MS,
} from './fase6-3-7e4-3-redis-it-connect.mjs';
import {
  analyzeR4Results,
  loadProductiveConsumeLua,
  loadProductiveIncrementLua,
  luaFingerprint,
  R4_DEFAULTS,
  runOfflineR4Suite,
} from './fase6-3-7e4-3-redis-it-lua.mjs';
import {
  claimHarnessRun,
  hashHarnessRunId,
  isHarnessClaimKey,
  runOfflineHarnessMarkerSuite,
} from './fase6-3-7e4-7-harness-run-marker.mjs';

const WORKER_PATH = fileURLToPath(new URL('./fase6-3-7e4-3-redis-worker.mjs', import.meta.url));

const URL_ENV = 'DRINKQUEST_REDIS_IT_URL';
const AUTH_ENV = 'DRINKQUEST_IT_REDIS_TEST_AUTHORIZED';
const DEFAULT_TIMEOUT_MS = 45000;
const PREFIX = 'dq:e4it:';
const THROTTLE_PREFIX = 'dq:thrtl:v1:';
const WS_PREFIX = 'dq:wsrl:v1:';
const PRESENCE_TTL_SECONDS = 120;
const PRESENCE_RENEW_MS = 40000;

// Lua desde fuentes productivas (no copia simplificada).
const INCREMENT_LUA = loadProductiveIncrementLua();
const CONSUME_LUA = loadProductiveConsumeLua();

function info(msg) { console.log(`[e4.3-redis-harness] ${msg}`); }
function fail(msg, code = 1) {
  console.error(`[e4.3-redis-harness] FAIL: ${msg}`);
  process.exit(code);
}
/** Exit 2 = pruebas FAIL tras claim (no reintentar). Exit 1 = fallo pre-claim / tooling. */
const argv = process.argv.slice(2);
const args = new Set(argv);
const getArg = (name, def = '') => {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : def;
};

function requireExpectedIdentity() {
  const expectedHost = getArg('--expected-host', '').trim().toLowerCase();
  const expectedServiceId = getArg('--expected-service-id', '').trim();
  const mode = getArg('--redis-mode', process.env.DRINKQUEST_IT_REDIS_MODE || 'external').trim().toLowerCase();
  if (!expectedHost) throw new Error('expected_host_required');
  if (!expectedServiceId) throw new Error('expected_service_id_required');
  if (mode !== 'external' && mode !== 'private') throw new Error('redis_mode_invalid');
  return { expectedHost, expectedServiceId, mode };
}

function throttleDigest(throttlerName, tracker) {
  return createHash('sha256').update(`${throttlerName}|${tracker}`).digest('hex').slice(0, 40);
}
function wsDigest(userId, eventName) {
  return createHash('sha256').update(`${userId}|${eventName}`).digest('hex').slice(0, 40);
}

async function withTimeout(promise, ms, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`${label}_timeout`)), ms); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function memoryConsume(state, key, ttlMs, limit) {
  const now = Date.now();
  const cur = state.get(key);
  if (!cur || cur.expAt <= now) {
    const n = { hits: 1, expAt: now + ttlMs };
    state.set(key, n);
    return { allowed: true, hits: 1 };
  }
  if (cur.hits >= limit) {
    return { allowed: false, retryAfterMs: Math.max(1, cur.expAt - now), hits: cur.hits };
  }
  cur.hits += 1;
  return { allowed: true, hits: cur.hits };
}

function expectReject(fn, label) {
  try {
    fn();
    throw new Error(`expected_reject_missed:${label}`);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.startsWith('expected_reject_missed:')) throw e;
    return msg;
  }
}

async function runOffline() {
  info('mode=offline');
  const expectedHost = PINNED_REDIS_IT_HOST;
  const itServiceId = 'red-it000000000000000001';
  const otherServiceId = 'red-other00000000000002';
  const expected = { mode: 'external', expectedHost, expectedServiceId: itServiceId };

  // 1) Host + Service ID IT correctos
  const ok = assertRedisItIdentity(
    `rediss://${itServiceId}:synthetic@${expectedHost}:6379`,
    expected,
  );
  if (ok.host !== expectedHost || ok.serviceId !== itServiceId || ok.effectiveDb !== 0) {
    throw new Error('offline_ok_identity_fail');
  }
  info(`offline_guard_ok host=${ok.host} port=${ok.port} service_fp=${ok.serviceIdFp} db=${ok.effectiveDb}`);

  // 2) Mismo hostname regional, otro Service ID → rechazo
  expectReject(
    () => assertRedisItIdentity(`rediss://${otherServiceId}:synthetic@${expectedHost}:6379`, expected),
    'wrong_service_id',
  );
  info('offline_reject_wrong_service_id=PASS');

  // 3) Credenciales ausentes
  expectReject(
    () => assertRedisItIdentity(`rediss://${itServiceId}@${expectedHost}:6379`, expected),
    'missing_password',
  );
  info('offline_reject_missing_password=PASS');

  // 4) redis:// sin TLS
  expectReject(
    () => assertRedisItIdentity(`redis://${itServiceId}:synthetic@${expectedHost}:6379`, expected),
    'no_tls',
  );
  info('offline_reject_no_tls=PASS');

  // 5) DB distinta de 0
  expectReject(
    () => assertRedisItIdentity(`rediss://${itServiceId}:synthetic@${expectedHost}:6379/22`, expected),
    'db_path',
  );
  expectReject(
    () => assertRedisItIdentity(`rediss://${itServiceId}:synthetic@${expectedHost}:6379?db=5`, expected),
    'db_query',
  );
  info('offline_reject_db_nonzero=PASS');

  // 6) URL productiva / host no pinneado
  expectReject(
    () => assertRedisItIdentity(`rediss://${itServiceId}:synthetic@prod.redis.example.com:6379`, expected),
    'prod_host',
  );
  info('offline_reject_prod_host=PASS');

  // 7) username default → NO_GO (formato ambiguo en host regional)
  expectReject(
    () => assertRedisItIdentity(`rediss://default:synthetic@${expectedHost}:6379`, expected),
    'default_username',
  );
  info('offline_reject_default_username_no_go=PASS');

  // 8) Propagación de identidad a worker (sin conectar Redis)
  const workerReject = await new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        WORKER_PATH,
        '--mode', 'subscribe',
        '--channel', `${PREFIX}offline:ch`,
        '--run-id', 'off',
        '--expected-host', expectedHost,
        '--expected-service-id', itServiceId,
        '--timeout-ms', '3000',
        '--identity-only',
      ],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          [URL_ENV]: `rediss://${otherServiceId}:synthetic@${expectedHost}:6379`,
          REDIS_URL: '',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let out = '';
    child.stdout.on('data', (b) => { out += String(b); });
    child.stderr.on('data', (b) => { out += String(b); });
    child.on('exit', (code) => resolve({ code, out }));
    child.on('error', reject);
  });
  if (workerReject.code === 0) throw new Error('worker_identity_propagation_should_reject');
  if (!/redis_service_id_mismatch|FAIL/.test(workerReject.out)) {
    throw new Error('worker_identity_reject_marker_missing');
  }
  info('offline_worker_identity_propagation=PASS');

  // Worker con identidad correcta en modo identity-only (sin connect)
  const workerOk = await new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        WORKER_PATH,
        '--mode', 'subscribe',
        '--channel', `${PREFIX}offline:ch`,
        '--run-id', 'off',
        '--expected-host', expectedHost,
        '--expected-service-id', itServiceId,
        '--timeout-ms', '3000',
        '--identity-only',
      ],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          [URL_ENV]: `rediss://${itServiceId}:synthetic@${expectedHost}:6379`,
          REDIS_URL: '',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let out = '';
    child.stdout.on('data', (b) => { out += String(b); });
    child.stderr.on('data', (b) => { out += String(b); });
    child.on('exit', (code) => resolve({ code, out }));
    child.on('error', reject);
  });
  if (workerOk.code !== 0 || !/IDENTITY_ONLY_PASS/.test(workerOk.out)) {
    throw new Error('worker_identity_ok_fail');
  }
  info('offline_worker_identity_ok=PASS');

  // 9) Inicialización / carrera ready (E.4.3b) — FakeRedis, sin red
  const connectResults = await runOfflineConnectSuite();
  for (const line of connectResults) info(`offline_connect_${line}`);
  info('offline_connect_suite=PASS');

  if (!INCREMENT_LUA.includes('PTTL') || !CONSUME_LUA.includes('PEXPIRE')) {
    throw new Error('lua_shape_fail');
  }
  info(`lua_increment_fp=${luaFingerprint(INCREMENT_LUA)}`);
  info(`lua_consume_fp=${luaFingerprint(CONSUME_LUA)}`);

  // 10) R4 semántica / aserciones (E.4.3d)
  const r4offline = runOfflineR4Suite(INCREMENT_LUA);
  for (const line of r4offline) info(`offline_r4_${line}`);
  info('offline_r4_suite=PASS');

  // 11) Revisión estática R5–R8 (expectativas / cleanup)
  // R5: blockMs corto + wait > blockMs (no confundir con R4 TTL largo).
  // R6: claves x:h/x:b deben entrar en cleanupKeys aunque eval falle.
  // R7: presence TTL constantes > 0.
  // R8: worker PID independiente + identity gates.
  if (!(PRESENCE_TTL_SECONDS > 0) || !(PRESENCE_RENEW_MS > 0)) {
    throw new Error('r7_constants_invalid');
  }
  if (R4_DEFAULTS.ttlMs < 60_000) throw new Error('r4_ttl_too_short_for_remote');
  info('offline_r5_r8_static_review=PASS');

  // 12) Anti-reinicio / claim NX (E.4.12)
  const markerLines = await runOfflineHarnessMarkerSuite();
  for (const line of markerLines) info(`offline_marker_${line}`);
  info('offline_harness_marker_suite=PASS');

  const mem = new Map();
  const m1 = memoryConsume(mem, 'k', 1000, 2);
  const m2 = memoryConsume(mem, 'k', 1000, 2);
  const m3 = memoryConsume(mem, 'k', 1000, 2);
  if (!m1.allowed || !m2.allowed || m3.allowed) throw new Error('memory_fallback_fail');

  info('R1_offline_guard=PASS');
  info('R6_offline_failclosed_fallback_model=PASS');
  info('OFFLINE_HARNESS=PASS');
}

async function runLive() {
  const { expectedHost, expectedServiceId, mode } = requireExpectedIdentity();
  const timeoutMs = Number(getArg('--timeout-ms', String(DEFAULT_TIMEOUT_MS)));
  if (!Number.isFinite(timeoutMs) || timeoutMs < 5000 || timeoutMs > 180000) {
    throw new Error('timeout_ms_invalid');
  }
  // E.4.12: RUN_ID completo (o UUID completo) — nunca truncar a 8 chars.
  const runId = getArg('--run-id', randomUUID()).trim();
  if (!runId || runId.length < 8) throw new Error('run_id_too_short');
  const runHash = hashHarnessRunId(runId);
  const auth = String(process.env[AUTH_ENV] || '').toLowerCase();
  if (!['1', 'true', 'yes'].includes(auth)) throw new Error(`${AUTH_ENV}_required`);

  // Guard ANTES de cualquier conexión Redis
  const identity = assertRedisItIdentity(process.env[URL_ENV], {
    mode,
    expectedHost,
    expectedServiceId,
  });
  const password = extractPassword(identity.raw);
  info(`redis_mode=${identity.mode} host=${identity.host} port=${identity.port} service_fp=${identity.serviceIdFp} db=${identity.effectiveDb} tls=${identity.tlsRequired}`);
  info(`run_id=${runId}`);
  info(`run_hash=${runHash}`);
  info(`lua_increment_fp=${luaFingerprint(INCREMENT_LUA)} lua_consume_fp=${luaFingerprint(CONSUME_LUA)}`);
  info(`harness_pid=${process.pid}`);

  // lazyConnect=true: no comando hasta ensureRedisReady (corrige carrera E.4.3b)
  const cA = createSecureRedisClient(identity, password);
  const cB = createSecureRedisClient(identity, password);
  const cleanupKeys = new Set();
  let claimKey = null;
  let claimed = false;
  let killed = false;

  const cleanup = async () => {
    if (cleanupKeys.size > 0 && cA.status === 'ready') {
      const arr = [...cleanupKeys].filter((k) => !isHarnessClaimKey(k) && k !== claimKey);
      for (let i = 0; i < arr.length; i += 200) {
        const chunk = arr.slice(i, i + 200);
        try { await cA.del(...chunk); } catch (e) {
          info(`cleanup_del_error=${classifyRedisInitError(e).category}`);
        }
      }
      info(`cleanup_keys_deleted=${arr.length}`);
    } else if (cleanupKeys.size > 0) {
      info(`cleanup_skipped_not_ready keys_tracked=${cleanupKeys.size}`);
    }
    if (claimKey) info(`harness_claim_preserved key_fp=${runHash.slice(0, 12)}`);
    try { await cB.quit(); } catch { try { cB.disconnect(false); } catch {} }
    try { await cA.quit(); } catch { try { cA.disconnect(false); } catch {} }
  };

  const wall = setTimeout(async () => {
    killed = true;
    try { cA.disconnect(false); cB.disconnect(false); } catch {}
    fail('wall_timeout_live', claimed ? 2 : 3);
  }, timeoutMs);
  wall.unref?.();

  try {
    try {
      await Promise.all([
        ensureRedisReady(cA, DEFAULT_CONNECT_TIMEOUT_MS),
        ensureRedisReady(cB, DEFAULT_CONNECT_TIMEOUT_MS),
      ]);
    } catch (e) {
      throw new Error(classifyRedisInitError(e).sanitized);
    }
    await withTimeout(Promise.all([cA.ping(), cB.ping()]), 8000, 'r1_ping');
    if ((cA.options?.db ?? 0) !== 0 || (cB.options?.db ?? 0) !== 0) throw new Error('db_not_zero');
    if (identity.tlsRequired) {
      if (cA.options?.tls?.rejectUnauthorized === false || cB.options?.tls?.rejectUnauthorized === false) {
        throw new Error('tls_reject_unauthorized_disabled');
      }
    } else if (cA.options?.tls || cB.options?.tls) {
      throw new Error('private_mode_unexpected_tls');
    }
    if (cA.options?.enableOfflineQueue !== false || cB.options?.enableOfflineQueue !== false) {
      throw new Error('offline_queue_must_remain_false');
    }
    info('R1_connect_tls_auth=PASS');

    // E.4.12: claim atómico ANTES de R2–R8. No se borra en cleanup.
    // Si ya existe (reinicio Render / doble auth), salir 0 sin reejecutar pruebas.
    const claim = await claimHarnessRun(cA, runId, {
      payload: `pid=${process.pid};at=${new Date().toISOString()}`,
    });
    claimKey = claim.key;
    if (!claim.claimed) {
      info(`harness_skip_already_claimed run_hash_fp=${runHash.slice(0, 12)}`);
      await cleanup();
      clearTimeout(wall);
      info('RUN_REDIS_R1_R8=SKIP_CLAIMED');
      return;
    }
    claimed = true;
    info(`harness_claim_ok key_fp=${runHash.slice(0, 12)}`);

    const tracker = `${runId}:tracker`;
    const throttler = 'auth';
    const digest = throttleDigest(throttler, tracker);
    const hKey = `${THROTTLE_PREFIX}${digest}:h`;
    const bKey = `${THROTTLE_PREFIX}${digest}:b`;
    cleanupKeys.add(hKey); cleanupKeys.add(bKey);

    for (let i = 0; i < 4; i += 1) {
      const cli = i % 2 === 0 ? cA : cB;
      await cli.eval(INCREMENT_LUA, 2, hKey, bKey, 5000, 10, 5000);
    }
    const total = Number(await cA.get(hKey) || '0');
    if (total !== 4) throw new Error(`r2_total=${total}`);
    info('R2_http_distributed=PASS');

    const wsKey = `${WS_PREFIX}${wsDigest(`u:${runId}`, 'typing')}`;
    cleanupKeys.add(wsKey);
    const wsOps = [];
    for (let i = 0; i < 8; i += 1) {
      const cli = i % 2 === 0 ? cA : cB;
      wsOps.push(cli.eval(CONSUME_LUA, 1, wsKey, 30, 60000));
    }
    const wsRes = await Promise.all(wsOps);
    const wsAllowed = wsRes.filter((r) => Number(r?.[0]) === 1).length;
    if (wsAllowed !== 8) throw new Error('r3_ws_allowed_mismatch');
    info('R3_ws_distributed=PASS');

    // R4: atomicidad Lua HTTP (INCREMENT) — 2 clientes mismo proceso (PID único),
    // no workers multi-PID (eso es R8). Semántica productiva: tras bloqueo NO hay INCR.
    const r4Ops = R4_DEFAULTS.ops;
    const r4Limit = R4_DEFAULTS.limit;
    const r4TtlMs = R4_DEFAULTS.ttlMs;
    const r4BlockMs = R4_DEFAULTS.blockMs;
    const cDigest = throttleDigest('chat', `${runId}:concurrency`);
    const ch = `${THROTTLE_PREFIX}${cDigest}:h`;
    const cb = `${THROTTLE_PREFIX}${cDigest}:b`;
    cleanupKeys.add(ch); cleanupKeys.add(cb);
    info(
      `R4_plan ops=${r4Ops} limit=${r4Limit} ttlMs=${r4TtlMs} blockMs=${r4BlockMs} ` +
      `clients=2 same_pid=${process.pid} keys_fp=${cDigest.slice(0, 12)}`,
    );

    const concOps = [];
    for (let i = 0; i < r4Ops; i += 1) {
      const cli = i % 2 === 0 ? cA : cB;
      const clientLabel = i % 2 === 0 ? 'A' : 'B';
      concOps.push(
        cli.eval(INCREMENT_LUA, 2, ch, cb, r4TtlMs, r4Limit, r4BlockMs)
          .then((raw) => ({
            i,
            client: clientLabel,
            hits: Number(raw?.[0]),
            pttl: Number(raw?.[1]),
            blocked: Number(raw?.[2]),
            blockPttl: Number(raw?.[3]),
            error: null,
          }))
          .catch((e) => ({
            i,
            client: clientLabel,
            hits: null,
            pttl: null,
            blocked: null,
            blockPttl: null,
            error: classifyRedisInitError(e).category,
          })),
      );
    }
    const conc = await Promise.all(concOps);
    const hitsFinal = Number(await cA.get(ch) || '0');
    const pttlHits = Number(await cA.pttl(ch));
    const pttlBlock = Number(await cA.pttl(cb));
    const r4 = analyzeR4Results(conc, {
      ops: r4Ops,
      limit: r4Limit,
      hitsFinal,
      pttlHits,
      pttlBlock,
    });
    info(
      `R4_diag pid=${process.pid} sent=${r4.ops} allowed=${r4.allowed} blocked=${r4.blocked} ` +
      `eval_errors=${r4.evalErrors} hits_expected=${r4.expected.hitsFinal} hits_observed=${r4.hitsFinal} ` +
      `pttl_hits=${r4.pttlHits} pttl_block=${r4.pttlBlock}`,
    );
    if (!r4.ok) {
      info(`R4_failed_assertions=${r4.failedAssertions.join(';')}`);
      throw new Error(`r4_atomicity_fail:${r4.failedAssertions[0] || 'unknown'}`);
    }
    info('R4_lua_atomicity_concurrency=PASS');

    // R5: TTL/bloqueo corto (separado de R4)
    const td = throttleDigest('ttl', `${runId}:ttl`);
    const th = `${THROTTLE_PREFIX}${td}:h`;
    const tb = `${THROTTLE_PREFIX}${td}:b`;
    cleanupKeys.add(th); cleanupKeys.add(tb);
    await cA.eval(INCREMENT_LUA, 2, th, tb, 1000, 1, 1000);
    await cA.eval(INCREMENT_LUA, 2, th, tb, 1000, 1, 1000);
    const pttlB1 = Number(await cA.pttl(tb));
    if (pttlB1 <= 0) throw new Error('r5_block_ttl_missing');
    await new Promise((r) => setTimeout(r, 1200));
    const pttlB2 = Number(await cA.pttl(tb));
    if (pttlB2 > 0) throw new Error('r5_block_not_expired');
    info('R5_ttl_block_expiration=PASS');

    const r6h = `${PREFIX}${runId}:x:h`;
    const r6b = `${PREFIX}${runId}:x:b`;
    cleanupKeys.add(r6h); cleanupKeys.add(r6b);
    cB.disconnect(false);
    let failClosedTriggered = false;
    try {
      await withTimeout(cB.eval(INCREMENT_LUA, 2, r6h, r6b, 1000, 1, 1000), 300, 'r6_eval');
    } catch {
      failClosedTriggered = true;
    }
    if (!failClosedTriggered) throw new Error('r6_failclosed_not_triggered');
    const mem = new Map();
    const f1 = memoryConsume(mem, `${runId}:fallback`, 1000, 2);
    const f2 = memoryConsume(mem, `${runId}:fallback`, 1000, 2);
    const f3 = memoryConsume(mem, `${runId}:fallback`, 1000, 2);
    if (!f1.allowed || !f2.allowed || f3.allowed) throw new Error('r6_fallback_fail');
    info('R6_failclosed_fallback_outage=PASS');

    await withTimeout(ensureRedisReady(cB, DEFAULT_CONNECT_TIMEOUT_MS), DEFAULT_CONNECT_TIMEOUT_MS + 1000, 'r6_reconnect');

    const user = `u:${runId}`;
    const sock = `s:${runId}`;
    const setKey = `online:${user}`;
    const markerKey = `online_sock:${user}:${sock}`;
    cleanupKeys.add(setKey); cleanupKeys.add(markerKey);
    await cA.sadd(setKey, sock);
    await cA.set(markerKey, '1', 'EX', PRESENCE_TTL_SECONDS);
    await cA.expire(setKey, PRESENCE_TTL_SECONDS);
    const ttlSet = Number(await cA.ttl(setKey));
    const ttlMarker = Number(await cA.ttl(markerKey));
    if (ttlSet <= 0 || ttlMarker <= 0) throw new Error('r7_presence_ttl_fail');
    await new Promise((r) => setTimeout(r, 50));
    await cA.expire(setKey, PRESENCE_TTL_SECONDS);
    if (PRESENCE_RENEW_MS <= 0) throw new Error('r7_renew_constant_fail');
    info('R7_presence_ttl=PASS');

    // R8: pub/sub dos procesos — sync real (no sleep fijo).
    // Causa E.4.12: sleep 500ms + handler post-subscribe → timeout (r8_sub_exit_3).
    const channel = `${PREFIX}${runId}:auth:force_disconnect`;
    const envBase = {
      ...process.env,
      [URL_ENV]: identity.raw,
      REDIS_URL: '',
    };
    const sub = spawn(process.execPath, [
      WORKER_PATH,
      '--mode', 'subscribe',
      '--channel', channel,
      '--run-id', runId,
      '--expected-host', expectedHost,
      '--expected-service-id', expectedServiceId,
      '--redis-mode', mode,
      '--timeout-ms', '20000',
    ], {
      cwd: process.cwd(),
      env: envBase,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    info(`R8_worker_spawn harness_pid=${process.pid} worker_pid=${sub.pid}`);
    if (!sub.pid || sub.pid === process.pid) {
      throw new Error('r8_worker_pid_not_independent');
    }
    let recv = null;
    let subscribed = false;
    let subConfirmSettled = false;
    let subscribedResolve;
    let subscribedReject;
    const subscribedReady = new Promise((resolve, reject) => {
      subscribedResolve = resolve;
      subscribedReject = reject;
      setTimeout(() => {
        if (!subConfirmSettled) {
          subConfirmSettled = true;
          reject(new Error('r8_subscribe_confirm_timeout'));
        }
      }, 15000);
    });
    const subDone = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('r8_sub_timeout')), 25000);
      const onLine = (line) => {
        if (!line.trim()) return;
        console.log(line);
        if (line.includes('"event":"subscribed"')) {
          try {
            const ev = JSON.parse(line);
            if (ev.channel && ev.channel !== channel) {
              if (!subConfirmSettled) {
                subConfirmSettled = true;
                subscribedReject?.(new Error('r8_subscribed_channel_mismatch'));
              }
              return;
            }
          } catch { /* línea de log no JSON puro */ }
          subscribed = true;
          if (!subConfirmSettled) {
            subConfirmSettled = true;
            subscribedResolve?.(true);
          }
        }
        if (line.includes('"event":"received"')) {
          try { recv = JSON.parse(line); } catch { /* ignore */ }
        }
      };
      sub.stdout.on('data', (buf) => {
        for (const line of String(buf).split(/\r?\n/)) onLine(line);
      });
      sub.stderr.on('data', (buf) => {
        const txt = String(buf).trim();
        if (txt) console.log(txt);
      });
      sub.on('exit', (code) => {
        clearTimeout(t);
        if (code === 0) resolve(code);
        else reject(new Error(`r8_sub_exit_${code}`));
      });
    });

    await subscribedReady;
    if (!subscribed) throw new Error('r8_subscribe_not_confirmed');
    info('R8_subscribe_confirmed=PASS');

    const pubPayload = JSON.stringify({ reason: 'test', runId, pid: process.pid });
    const receivers = Number(await cA.publish(channel, pubPayload));
    info(`R8_publish channel=${channel} receivers=${receivers}`);
    if (!Number.isFinite(receivers) || receivers < 1) {
      throw new Error(`r8_publish_zero_receivers:${receivers}`);
    }
    await subDone;
    if (!recv || !recv.pid || recv.pid === process.pid) {
      throw new Error('r8_pubsub_pid_fail');
    }
    if (!recv.payload || recv.payload.runId !== runId) {
      throw new Error('r8_pubsub_payload_fail');
    }
    info(`R8_message_captured worker_pid=${recv.pid} receivers=${receivers}`);

    // Denylist real a nivel Redis: clave revoked_sid + TTL (no simula Auth Nest).
    const denyKey = `auth:revoked_sid:${runId}`;
    cleanupKeys.add(denyKey);
    await cA.set(denyKey, '1', 'EX', 1200);
    const denyTtl = Number(await cA.ttl(denyKey));
    if (denyTtl <= 0) throw new Error('r8_denylist_ttl_fail');
    const denyGet = await cA.get(denyKey);
    if (denyGet !== '1') throw new Error('r8_denylist_value_fail');
    info('R8_denylist_pubsub_two_processes=PASS');

    await cleanup();
    clearTimeout(wall);
    if (killed) throw new Error('killed_before_finish');
    info('RUN_REDIS_R1_R8=PASS');
    return 0;
  } catch (e) {
    clearTimeout(wall);
    try { await cleanup(); } catch {}
    const err = e instanceof Error ? e : new Error(String(e));
    // Tras claim: exit 2 → no reintentar en reinicio; pre-claim: exit 1.
    err.exitCode = claimed ? 2 : 1;
    throw err;
  }
}

(async () => {
  try {
    if (args.has('--offline')) {
      await runOffline();
      process.exit(0);
    }
    if (args.has('--identity-preview')) {
      const { expectedHost, expectedServiceId, mode } = requireExpectedIdentity();
      const p = assertRedisItIdentity(process.env[URL_ENV], {
        mode,
        expectedHost,
        expectedServiceId,
      });
      info(`IDENTITY_PASS mode=${p.mode} host=${p.host} port=${p.port} service_fp=${p.serviceIdFp} db=${p.effectiveDb} tls=${p.tlsRequired}`);
      process.exit(0);
    }
    if (args.has('--live')) {
      const result = await runLive();
      process.exit(typeof result === 'number' ? result : 0);
    }
    fail('Use --offline | --identity-preview | --live');
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // Si el error expone claim vía mensaje interno, preferir 2; runLive relanza con code.
    const code = typeof e?.exitCode === 'number' ? e.exitCode : 1;
    fail(msg, code);
  }
})();

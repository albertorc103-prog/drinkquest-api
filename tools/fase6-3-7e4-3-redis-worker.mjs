#!/usr/bin/env node
/**
 * Worker independiente R8 (E.4.3b / E.4.12).
 * Guard de identidad + ensureRedisReady antes de cualquier comando.
 * E.4.12: registrar `message` ANTES de SUBSCRIBE; emitir evento subscribed.
 */
import {
  assertRedisItIdentity,
  extractPassword,
} from './fase6-3-7e4-3-redis-it-identity.mjs';
import {
  classifyRedisInitError,
  createSecureRedisClient,
  ensureRedisReady,
  DEFAULT_CONNECT_TIMEOUT_MS,
} from './fase6-3-7e4-3-redis-it-connect.mjs';

function info(msg) { console.log(`[e4.3-worker] ${msg}`); }
function fail(msg) { console.error(`[e4.3-worker] FAIL: ${msg}`); process.exit(1); }

const args = process.argv.slice(2);
const arg = (name, def = '') => {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : def;
};
const hasFlag = (name) => args.includes(name);

const mode = arg('--mode', 'subscribe');
const channel = arg('--channel', 'dq:e4it:test:ch');
const timeoutMs = Number(arg('--timeout-ms', '10000'));
const runId = arg('--run-id', 'e43');
const expectedHost = arg('--expected-host', '').trim().toLowerCase();
const expectedServiceId = arg('--expected-service-id', '').trim();
const redisMode = arg('--redis-mode', process.env.DRINKQUEST_IT_REDIS_MODE || 'external').trim().toLowerCase();
const identityOnly = hasFlag('--identity-only');

if (!expectedHost) fail('expected_host_required');
if (!expectedServiceId) fail('expected_service_id_required');

let identity;
try {
  identity = assertRedisItIdentity(process.env.DRINKQUEST_REDIS_IT_URL, {
    mode: redisMode,
    expectedHost,
    expectedServiceId,
  });
} catch (e) {
  fail(e instanceof Error ? e.message : String(e));
}

info(`identity_ok mode=${identity.mode} host=${identity.host} service_fp=${identity.serviceIdFp} db=${identity.effectiveDb} tls=${identity.tlsRequired}`);

if (identityOnly) {
  info('IDENTITY_ONLY_PASS');
  process.exit(0);
}

const password = extractPassword(identity.raw);
const redis = createSecureRedisClient(identity, password);

const done = async (code) => {
  try { await redis.quit(); } catch { try { redis.disconnect(false); } catch {} }
  process.exit(code);
};

const timer = setTimeout(async () => {
  info(`timeout mode=${mode} pid=${process.pid}`);
  await done(3);
}, timeoutMs);

redis.on('error', (e) => {
  const cl = classifyRedisInitError(e);
  console.error(`[e4.3-worker] redis_error category=${cl.category} msg=${cl.message}`);
});

(async () => {
  try {
    await ensureRedisReady(redis, DEFAULT_CONNECT_TIMEOUT_MS);
    await redis.ping();
    info(`ready mode=${mode} pid=${process.pid} run_id=${runId}`);
    if (mode === 'subscribe') {
      // E.4.12: handler ANTES de subscribe — evita perder el primer PUBLISH.
      redis.on('message', async (ch, msg) => {
        if (ch !== channel) return;
        let payload = null;
        try { payload = JSON.parse(msg); } catch { payload = { raw: msg }; }
        console.log(JSON.stringify({
          event: 'received',
          pid: process.pid,
          channel: ch,
          runId,
          payload,
        }));
        clearTimeout(timer);
        await done(0);
      });
      await redis.subscribe(channel);
      // Señal explícita al padre (JSON) — no depender de sleep fijo.
      console.log(JSON.stringify({
        event: 'subscribed',
        pid: process.pid,
        channel,
        runId,
      }));
      info(`subscribed channel=${channel}`);
      return;
    }

    if (mode === 'publish') {
      const msg = JSON.stringify({ runId, senderPid: process.pid, at: Date.now() });
      const receivers = await redis.publish(channel, msg);
      info(`published channel=${channel} receivers=${receivers}`);
      clearTimeout(timer);
      await done(0);
      return;
    }

    fail(`mode desconocido: ${mode}`);
  } catch (e) {
    clearTimeout(timer);
    fail(classifyRedisInitError(e).sanitized);
  }
})();

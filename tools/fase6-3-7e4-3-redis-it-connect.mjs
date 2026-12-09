#!/usr/bin/env node
/**
 * Inicialización segura ioredis para Redis IT (E.4.3b).
 *
 * Causa raíz del FAIL real (run_id=2f386dee):
 *   new Redis(...) auto-conecta en background; ping() inmediato con
 *   enableOfflineQueue=false → "Stream isn't writeable..." (carrera).
 *
 * Solución: lazyConnect=true + await ensureRedisReady() antes de comandos.
 * NO se habilita offlineQueue. NO se desactiva TLS.
 */
import { EventEmitter } from 'node:events';
import Redis from 'ioredis';

export const DEFAULT_CONNECT_TIMEOUT_MS = 10000;

/** Clasifica errores sin secretos/URLs; evita doble prefijo redis_<cat>:. */
export function classifyRedisInitError(err) {
  const raw = err instanceof Error ? err.message : String(err ?? 'unknown');
  let msg = raw.replace(/rediss?:\/\/[^\s'"]+/gi, '[redacted_url]');
  // Quitar prefijos previos de clasificación (evita redis_network: redis_network: …)
  msg = msg.replace(/^(?:redis_[a-z0-9_]+:\s*)+/i, '').trim();

  let category = 'unknown';
  if (/stream isn't writeable|enableofflinequeue/i.test(msg)) {
    category = 'init_race_before_ready';
  } else if (/timeout|timed out|etimedout|connect_timeout|ready_timeout/i.test(msg)) {
    category = 'timeout';
  } else if (/certificate|cert_|ssl|tls|self.signed|unable to verify|unauthori[sz]ed/i.test(msg)) {
    category = 'tls';
  } else if (/wrongpass|invalid password|noauth|auth|authentication/i.test(msg)) {
    category = 'auth';
  } else if (/noperm|acl|operation not permitted|noper/i.test(msg)) {
    category = 'acl';
  } else if (/econnrefused|enotfound|econnreset|ehostunreach|socket|network|getaddrinfo/i.test(msg)) {
    // ECONNRESET puede ser red o cierre post-TLS (AUTH/readyCheck); no asumir.
    category = 'network';
  } else if (/closed|end|disconnect/i.test(msg)) {
    category = 'disconnect';
  }

  return {
    category,
    message: msg.slice(0, 240),
    sanitized: `redis_${category}: ${msg.slice(0, 160)}`,
  };
}

/**
 * TLS alineado con prueba manual TLS_PASS:
 * rejectUnauthorized=true + servername/SNI explícito (= host).
 * ioredis hace Object.assign(connOpts, tls) → sin servername el SNI depende
 * del auto-fill de Node; la sonda manual lo fijó explícitamente.
 */
export function buildTlsOptions(host, overrides = {}) {
  const h = String(host || '').trim().toLowerCase();
  return {
    ...overrides,
    servername: h,
    rejectUnauthorized: true,
  };
}

export function buildSecureIoredisOptions(identity, password, overrides = {}) {
  const host = identity.host;
  const tlsRequired = identity.tlsRequired !== false && identity.mode !== 'private';
  const tlsOverride = overrides.tls && typeof overrides.tls === 'object' ? overrides.tls : {};
  const rest = { ...overrides };
  delete rest.tls;

  const opts = {
    host,
    port: identity.port,
    username: identity.username || identity.serviceId,
    password,
    db: 0,
    // Evita carrera: no auto-connect; el llamador await ensureRedisReady.
    lazyConnect: true,
    enableOfflineQueue: false,
    enableReadyCheck: true,
    maxRetriesPerRequest: 1,
    // Sin reintentos silenciosos que ocultan ECONNRESET
    retryStrategy: () => null,
    connectTimeout: rest.connectTimeout ?? DEFAULT_CONNECT_TIMEOUT_MS,
    ...rest,
    lazyConnect: true,
    enableOfflineQueue: false,
    db: 0,
  };

  if (tlsRequired) {
    // External: TLS obligatorio + SNI
    opts.tls = buildTlsOptions(host, tlsOverride);
  } else {
    // Private Render: redis:// sin TLS — no inyectar tls
    delete opts.tls;
  }
  return opts;
}

export function createSecureRedisClient(identity, password, overrides = {}) {
  const opts = buildSecureIoredisOptions(identity, password, overrides);
  if (opts.enableOfflineQueue !== false) {
    throw new Error('offline_queue_forbidden');
  }
  const tlsRequired = identity.tlsRequired !== false && identity.mode !== 'private';
  if (tlsRequired) {
    if (opts.tls?.rejectUnauthorized === false) {
      throw new Error('tls_reject_unauthorized_required');
    }
    if (!opts.tls?.servername || String(opts.tls.servername).toLowerCase() !== String(identity.host).toLowerCase()) {
      throw new Error('tls_servername_required');
    }
  } else if (opts.tls) {
    throw new Error('private_mode_must_not_set_tls');
  }
  if (opts.lazyConnect !== true) {
    throw new Error('lazy_connect_required');
  }
  return new Redis(opts);
}

/**
 * Espera estado ready antes de cualquier comando.
 * Compatible con ioredis real y con FakeRedis offline.
 */
export async function ensureRedisReady(client, timeoutMs = DEFAULT_CONNECT_TIMEOUT_MS) {
  if (!client) throw new Error('redis_client_required');
  const ms = Number(timeoutMs);
  if (!Number.isFinite(ms) || ms < 100 || ms > 120000) {
    throw new Error('connect_timeout_ms_invalid');
  }

  if (client.status === 'ready') return client;

  let settled = false;
  const wait = new Promise((resolve, reject) => {
    const onReady = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(client);
    };
    const onError = (e) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(e instanceof Error ? e : new Error(String(e)));
    };
    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('redis_connection_ended_before_ready'));
    };
    const cleanup = () => {
      client.off?.('ready', onReady);
      client.off?.('error', onError);
      client.off?.('end', onEnd);
      client.removeListener?.('ready', onReady);
      client.removeListener?.('error', onError);
      client.removeListener?.('end', onEnd);
    };

    client.once('ready', onReady);
    client.once('error', onError);
    client.once('end', onEnd);

    // Si ya está conectando/ready entre checks
    if (client.status === 'ready') {
      onReady();
      return;
    }

    // lazyConnect: conectar explícitamente
    if (typeof client.connect === 'function' && (client.status === 'wait' || client.status === 'end')) {
      Promise.resolve()
        .then(() => client.connect())
        .then(() => {
          // ioredis connect() resuelve en connect; ready puede ser posterior
          if (client.status === 'ready') onReady();
        })
        .catch(onError);
    }
  });

  let timer;
  try {
    await Promise.race([
      wait,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('redis_ready_timeout')), ms);
      }),
    ]);
  } catch (e) {
    const classified = classifyRedisInitError(e);
    throw new Error(classified.sanitized);
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (client.status !== 'ready') {
    throw new Error(classifyRedisInitError(new Error('redis_not_ready_after_wait')).sanitized);
  }
  return client;
}

/** Ejecuta fn solo tras ready; clasifica errores de init. */
export async function withRedisReady(client, timeoutMs, fn) {
  try {
    await ensureRedisReady(client, timeoutMs);
    return await fn(client);
  } catch (e) {
    const classified = classifyRedisInitError(e);
    const err = new Error(classified.sanitized);
    err.category = classified.category;
    throw err;
  }
}

/**
 * Cliente falso para pruebas offline de carrera / ready / timeout / errores.
 * No abre red.
 */
export class FakeRedis extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.status = 'wait';
    this.options = {
      enableOfflineQueue: false,
      lazyConnect: true,
      tls: { rejectUnauthorized: true, servername: 'ohio-keyvalue.render.com' },
      db: 0,
      ...opts,
    };
    this._delayMs = opts.delayMs ?? 30;
    this._failMode = opts.failMode || null; // tls|auth|timeout|disconnect|network
    this._commandsBeforeReady = 0;
    this._closed = false;
    this._keys = new Map();
  }

  async connect() {
    if (this._failMode === 'tls') {
      const e = new Error('unable to verify the first certificate');
      this.emit('error', e);
      throw e;
    }
    if (this._failMode === 'auth') {
      const e = new Error('WRONGPASS invalid username-password pair');
      this.emit('error', e);
      throw e;
    }
    if (this._failMode === 'network') {
      const e = new Error('connect ECONNREFUSED 127.0.0.1:6379');
      this.emit('error', e);
      throw e;
    }
    if (this._failMode === 'timeout') {
      // Nunca emite ready — ensureRedisReady debe hacer timeout
      this.status = 'connecting';
      return this;
    }
    this.status = 'connecting';
    await new Promise((r) => setTimeout(r, this._delayMs));
    if (this._failMode === 'disconnect') {
      this.status = 'end';
      this.emit('end');
      throw new Error('Connection is closed.');
    }
    this.status = 'ready';
    this.emit('ready');
    return this;
  }

  /** Simula comando ioredis con enableOfflineQueue=false antes de ready. */
  async ping() {
    if (this.status !== 'ready') {
      this._commandsBeforeReady += 1;
      throw new Error("Stream isn't writeable and enableOfflineQueue options is false");
    }
    return 'PONG';
  }

  async set(key, value) {
    if (this.status !== 'ready') {
      this._commandsBeforeReady += 1;
      throw new Error("Stream isn't writeable and enableOfflineQueue options is false");
    }
    this._keys.set(key, value);
    return 'OK';
  }

  async del(...keys) {
    if (this.status !== 'ready') {
      throw new Error("Stream isn't writeable and enableOfflineQueue options is false");
    }
    let n = 0;
    for (const k of keys) {
      if (this._keys.delete(k)) n += 1;
    }
    return n;
  }

  async quit() {
    this.status = 'end';
    this._closed = true;
    this.emit('end');
    return 'OK';
  }

  disconnect() {
    this.status = 'end';
    this._closed = true;
    this.emit('end');
  }
}

/** Suite offline de inicialización (sin red). */
export async function runOfflineConnectSuite() {
  const results = [];

  // 1) Conexión retardada: comando solo tras ready
  {
    const c = new FakeRedis({ delayMs: 40 });
    let earlyFail = false;
    try {
      await c.ping();
    } catch {
      earlyFail = true;
    }
    if (!earlyFail) throw new Error('offline_expected_command_before_ready_fail');
    await ensureRedisReady(c, 2000);
    const pong = await c.ping();
    if (pong !== 'PONG') throw new Error('offline_ready_ping_fail');
    await c.quit();
    results.push('delayed_ready_then_command=PASS');
  }

  // 2) Comando antes de ready (carrera documentada)
  {
    const c = new FakeRedis({ delayMs: 100 });
    const connectPromise = c.connect();
    let raced = false;
    try {
      await c.ping();
    } catch (e) {
      const cl = classifyRedisInitError(e);
      if (cl.category !== 'init_race_before_ready') throw new Error('offline_race_category_fail');
      raced = true;
    }
    await connectPromise.catch(() => {});
    // Puede ya estar ready; asegurar
    if (c.status !== 'ready') {
      try { await ensureRedisReady(c, 2000); } catch { /* ignore */ }
    }
    if (!raced) throw new Error('offline_race_not_detected');
    c.disconnect();
    results.push('command_before_ready_race=PASS');
  }

  // 3) Conexión exitosa simulada
  {
    const c = new FakeRedis({ delayMs: 5 });
    await withRedisReady(c, 2000, async (cli) => cli.set('dq:e4it:off:k', '1'));
    if (!c._keys.has('dq:e4it:off:k')) throw new Error('offline_success_set_fail');
    await c.quit();
    results.push('successful_connect_simulated=PASS');
  }

  // 4) Timeout
  {
    const c = new FakeRedis({ failMode: 'timeout' });
    let timedOut = false;
    try {
      await ensureRedisReady(c, 80);
    } catch (e) {
      const cl = classifyRedisInitError(e);
      if (cl.category !== 'timeout' && !/timeout/i.test(cl.message)) {
        throw new Error(`offline_timeout_category_fail:${cl.category}`);
      }
      timedOut = true;
    }
    if (!timedOut) throw new Error('offline_timeout_missed');
    c.disconnect();
    results.push('connect_timeout=PASS');
  }

  // 5) Error TLS
  {
    const c = new FakeRedis({ failMode: 'tls' });
    let ok = false;
    try {
      await ensureRedisReady(c, 500);
    } catch (e) {
      const cl = classifyRedisInitError(e);
      if (cl.category !== 'tls') throw new Error(`offline_tls_category_fail:${cl.category}`);
      ok = true;
    }
    if (!ok) throw new Error('offline_tls_missed');
    results.push('tls_error=PASS');
  }

  // 6) Error autenticación
  {
    const c = new FakeRedis({ failMode: 'auth' });
    let ok = false;
    try {
      await ensureRedisReady(c, 500);
    } catch (e) {
      const cl = classifyRedisInitError(e);
      if (cl.category !== 'auth') throw new Error(`offline_auth_category_fail:${cl.category}`);
      ok = true;
    }
    if (!ok) throw new Error('offline_auth_missed');
    results.push('auth_error=PASS');
  }

  // 7) Desconexión inesperada
  {
    const c = new FakeRedis({ failMode: 'disconnect' });
    let ok = false;
    try {
      await ensureRedisReady(c, 500);
    } catch (e) {
      const cl = classifyRedisInitError(e);
      if (cl.category !== 'disconnect' && cl.category !== 'unknown') {
        // message may be redis_disconnect or ended_before_ready
      }
      ok = /disconnect|closed|ended/i.test(cl.message) || cl.category === 'disconnect';
    }
    if (!ok) throw new Error('offline_disconnect_missed');
    results.push('unexpected_disconnect=PASS');
  }

  // 8) Limpieza ante fallo (claves propias + cierre)
  {
    const c = new FakeRedis({ delayMs: 5 });
    const owned = new Set();
    await ensureRedisReady(c, 2000);
    await c.set('dq:e4it:failrun:a', '1');
    owned.add('dq:e4it:failrun:a');
    let failed = false;
    try {
      c.status = 'wait'; // simula caída
      await c.set('dq:e4it:failrun:b', '1');
    } catch {
      failed = true;
    }
    if (!failed) throw new Error('offline_fail_inject_missed');
    // Recuperar y limpiar solo claves propias conocidas
    c.status = 'ready';
    const deleted = await c.del(...owned);
    if (deleted !== 1) throw new Error('offline_cleanup_owned_fail');
    if (c._keys.size !== 0) throw new Error('offline_cleanup_residual');
    await c.quit();
    results.push('cleanup_on_failure=PASS');
  }

  // 9) Invariantes de opciones seguras
  {
    const identity = {
      mode: 'external',
      host: 'ohio-keyvalue.render.com',
      port: 6379,
      serviceId: 'red-it000000000000000001',
      username: 'red-it000000000000000001',
      tlsRequired: true,
    };
    const opts = buildSecureIoredisOptions(identity, 'synthetic');
    if (opts.enableOfflineQueue !== false) throw new Error('opts_offline_queue');
    if (opts.lazyConnect !== true) throw new Error('opts_lazy');
    if (opts.tls.rejectUnauthorized !== true) throw new Error('opts_tls');
    if (opts.tls.servername !== identity.host) throw new Error('opts_servername');
    if (opts.db !== 0) throw new Error('opts_db');
    const real = createSecureRedisClient(identity, 'synthetic');
    if (real.options.enableOfflineQueue !== false) throw new Error('real_offline_queue');
    if (real.options.lazyConnect !== true) throw new Error('real_lazy');
    if (real.options.tls.servername !== identity.host) throw new Error('real_servername');
    real.disconnect();

    const priv = {
      mode: 'private',
      host: 'red-dcc7blei0phs738lpip0',
      port: 6379,
      serviceId: 'red-dcc7blei0phs738lpip0',
      username: 'default',
      tlsRequired: false,
    };
    const pOpts = buildSecureIoredisOptions(priv, 'synthetic');
    if (pOpts.tls) throw new Error('private_opts_must_omit_tls');
    const pReal = createSecureRedisClient(priv, 'synthetic');
    if (pReal.options.tls) throw new Error('private_client_must_omit_tls');
    pReal.disconnect();
    results.push('secure_options_invariants=PASS');
  }

  // 10) Sin doble prefijo en classify
  {
    const once = classifyRedisInitError(new Error('read ECONNRESET'));
    const twice = classifyRedisInitError(new Error(once.sanitized));
    if (twice.sanitized !== once.sanitized) throw new Error('classify_double_prefix');
    if ((twice.sanitized.match(/redis_network:/g) || []).length !== 1) {
      throw new Error('classify_prefix_count');
    }
    results.push('classify_no_double_prefix=PASS');
  }

  return results;
}

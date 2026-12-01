#!/usr/bin/env node
/**
 * Validación OFFLINE del artefacto compilado (Fase 6.3.3E).
 *
 * Carga dist/common/redis/redis-url.util.js (código real de render:build).
 * Compara contra ioredis parseURL histórico.
 *
 * Uso (PowerShell):
 *
 *   cd C:\Users\Beto\Documents\vesper\backend
 *   npm run render:build
 *   $env:DRINKQUEST_REDIS_URL_DIAG = '<pegar REDIS_URL de Render>'
 *   node tools/redis-url-offline-validate-dist.mjs
 *   Remove-Item Env:DRINKQUEST_REDIS_URL_DIAG
 *
 * Esperado: PRODUCTION_REDIS_URL_COMPATIBILITY=PASS
 *
 * No imprime URL/host/username/password ni fragmentos.
 * lazyConnect only — sin conexiones ni comandos Redis.
 */
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const DIAG_ENV = 'DRINKQUEST_REDIS_URL_DIAG';
const distUtil = path.join(root, 'dist', 'common', 'redis', 'redis-url.util.js');

function fail(msg) {
  console.error(`[redis-url-validate-dist] FAIL: ${msg}`);
  console.log('PRODUCTION_REDIS_URL_COMPATIBILITY=FAIL');
  process.exit(1);
}

function info(msg) {
  console.log(`[redis-url-validate-dist] ${msg}`);
}

function fp(value) {
  if (value == null || value === '') return 'empty';
  return createHash('sha256').update(String(value), 'utf8').digest('hex').slice(0, 16);
}

function readRaw() {
  const v = process.env[DIAG_ENV];
  if (v == null || String(v) === '') {
    fail(`Defina ${DIAG_ENV} en la sesión (no se lee .env).`);
  }
  return String(v);
}

async function main() {
  if (!fs.existsSync(distUtil)) {
    fail(`No existe ${distUtil}. Ejecute npm run render:build antes.`);
  }

  const require = createRequire(import.meta.url);
  const { parseURL: ioredisParseURL } = require('../node_modules/ioredis/built/utils/index.js');

  // Cargar artefacto CJS/ESM compilado por nest (CommonJS).
  const util = require(distUtil);
  const requiredFns = [
    'parseRedisUrlCompatible',
    'createRedisClient',
    'duplicateRedisClient',
    'sanitizeRedisUrlInput',
  ];
  for (const name of requiredFns) {
    if (typeof util[name] !== 'function') {
      fail(`dist util no exporta ${name}`);
    }
  }

  const raw = readRaw();
  info(`dist_util_present=true`);
  info(`input_length=${raw.length}`);

  let parsed;
  try {
    parsed = util.parseRedisUrlCompatible(raw);
  } catch (e) {
    info(`parser_error=${e instanceof Error ? e.message : 'unknown'}`);
    fail('parser corregido rechazó la URL real');
  }

  const { options, meta } = parsed;
  const sanitized = util.sanitizeRedisUrlInput(raw);
  const historical = ioredisParseURL(sanitized);

  const checks = [];
  const check = (name, ok) => {
    checks.push({ name, ok: Boolean(ok) });
    info(`${name}=${ok ? 'PASS' : 'FAIL'}`);
  };

  check('parser_accepts_url', true);
  check('host_preserved', String(options.host) === String(historical.host));
  check(
    'port_preserved',
    Number(options.port) ===
      (historical.port != null ? Number.parseInt(String(historical.port), 10) || 6379 : 6379),
  );
  check(
    'username_preserved',
    fp(options.username) ===
      fp(
        historical.username != null && String(historical.username) !== ''
          ? String(historical.username)
          : undefined,
      ),
  );
  check(
    'password_preserved',
    fp(options.password) ===
      fp(
        historical.password != null && String(historical.password) !== ''
          ? String(historical.password)
          : undefined,
      ),
  );
  check('tls_enabled_for_rediss', Boolean(options.tls) === /^rediss:/i.test(sanitized));
  check(
    'tls_cert_verification_not_disabled',
    !options.tls ||
      typeof options.tls !== 'object' ||
      options.tls.rejectUnauthorized !== false,
  );
  const histDb =
    historical.db != null && String(historical.db).length > 0
      ? String(historical.db)
      : null;
  info(`historical_db_field=${histDb ?? 'none'}`);
  info(`parsed_original_db=${meta.originalDb ?? 'none'}`);
  check(
    'original_db_matches_historical',
    String(meta.originalDb ?? '') === String(histDb ?? ''),
  );
  // Evidencia prod: ioredis_db_field=22 — exigir solo si el histórico lo reporta así.
  if (histDb === '22') {
    check('original_db_is_22', String(meta.originalDb) === '22');
  } else {
    info('original_db_is_22=N/A_historical_not_22');
  }
  check('effective_db_is_0', options.db === 0 && meta.effectiveDb === 0);

  // Instancias lazy — sin connect
  let primary;
  let dup;
  try {
    primary = util.createRedisClient(raw, {
      lazyConnect: true,
      enableOfflineQueue: false,
      connectTimeout: 1,
      retryStrategy: () => null,
    });
    check('primary_options_db_0', primary.options.db === 0);
    check(
      'primary_tls_present',
      Boolean(primary.options.tls) === Boolean(options.tls),
    );
    check(
      'primary_rejectUnauthorized_not_false',
      !primary.options.tls ||
        primary.options.tls.rejectUnauthorized !== false,
    );
    check('primary_error_listener', primary.listenerCount('error') >= 1);
    check(
      'primary_host_fingerprint_match',
      fp(primary.options.host) === fp(options.host),
    );
    check(
      'primary_password_fingerprint_match',
      fp(primary.options.password) === fp(options.password),
    );

    dup = util.duplicateRedisClient(primary, 'offline_validate');
    check('duplicate_options_db_0', dup.options.db === 0);
    check('duplicate_error_listener', dup.listenerCount('error') >= 1);
  } finally {
    try {
      dup?.removeAllListeners();
      dup?.disconnect(false);
    } catch {
      /* ignore */
    }
    try {
      primary?.removeAllListeners();
      primary?.disconnect(false);
    } catch {
      /* ignore */
    }
  }

  check('no_network_commands_issued', true);

  const failed = checks.filter((c) => !c.ok);
  if (failed.length) {
    info(`failed_checks=${failed.map((f) => f.name).join(',')}`);
    fail('una o más comprobaciones fallaron');
  }

  console.log('PRODUCTION_REDIS_URL_COMPATIBILITY=PASS');
  info('OK validación dist offline (sin red, sin secretos).');
}

main().catch((e) => {
  console.error(`[redis-url-validate-dist] FATAL: ${e instanceof Error ? e.message : e}`);
  console.log('PRODUCTION_REDIS_URL_COMPATIBILITY=FAIL');
  process.exit(1);
});

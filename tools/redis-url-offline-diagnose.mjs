#!/usr/bin/env node
/**
 * Diagnóstico OFFLINE de REDIS_URL (Fase 6.3.3D).
 *
 * Uso (PowerShell) — pegar el valor solo en la sesión, no en el repo:
 *
 *   $env:DRINKQUEST_REDIS_URL_DIAG = '<pegar REDIS_URL de Render aquí>'
 *   node tools/redis-url-offline-diagnose.mjs
 *   Remove-Item Env:DRINKQUEST_REDIS_URL_DIAG
 *
 * Alternativa:
 *   node tools/redis-url-offline-diagnose.mjs --from-env REDIS_URL
 *   (lee process.env.REDIS_URL de la sesión; no lee archivos .env)
 *
 * Nunca imprime la URL, password, username ni fragmentos.
 * No conecta a Redis.
 */
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { parseURL } = require('../node_modules/ioredis/built/utils/index.js');

const DIAG_ENV = 'DRINKQUEST_REDIS_URL_DIAG';

function fail(msg) {
  console.error(`[redis-url-diag] FAIL: ${msg}`);
  process.exit(1);
}

function info(msg) {
  console.log(`[redis-url-diag] ${msg}`);
}

function readRaw() {
  const argv = process.argv.slice(2);
  if (argv[0] === '--from-env') {
    const name = argv[1] || 'REDIS_URL';
    const v = process.env[name];
    if (v == null || String(v) === '') fail(`variable de entorno ${name} vacía o ausente`);
    return { source: `env:${name}`, raw: String(v) };
  }
  const v = process.env[DIAG_ENV];
  if (v == null || String(v) === '') {
    fail(
      `Defina ${DIAG_ENV} en la sesión o use --from-env REDIS_URL. No se leen archivos .env.`,
    );
  }
  return { source: DIAG_ENV, raw: String(v) };
}

function analyzeInvisible(raw) {
  const hasLeadingWs = /^\s/.test(raw);
  const hasTrailingWs = /\s$/.test(raw);
  const hasNewline = /[\r\n]/.test(raw);
  const hasTab = /\t/.test(raw);
  const hasBom = raw.charCodeAt(0) === 0xfeff;
  const trimmed = raw.trim();
  const hasOuterDouble = trimmed.startsWith('"') && trimmed.endsWith('"');
  const hasOuterSingle = trimmed.startsWith("'") && trimmed.endsWith("'");
  return {
    length_raw: raw.length,
    length_trim: trimmed.length,
    hasLeadingWs,
    hasTrailingWs,
    hasNewline,
    hasTab,
    hasBom,
    hasOuterDoubleQuotes: hasOuterDouble,
    hasOuterSingleQuotes: hasOuterSingle,
  };
}

function detectScheme(trimmed) {
  const m = trimmed.match(/^(rediss?):\/\//i);
  return m ? m[1].toLowerCase() : null;
}

function detectLogicalDb(trimmed) {
  try {
    const u = new URL(trimmed);
    const pathDb = u.pathname && u.pathname.length > 1 ? u.pathname.slice(1) : null;
    const queryDb = u.searchParams.get('db');
    return { pathDb, queryDb, via: 'whatwg' };
  } catch {
    const pathM = trimmed.match(/\/(\d+)(?=[?#]|$)/);
    const queryM = trimmed.match(/[?&]db=(\d+)/i);
    return {
      pathDb: pathM ? pathM[1] : null,
      queryDb: queryM ? queryM[1] : null,
      via: 'regex_fallback',
    };
  }
}

function stripOuterQuotes(s) {
  const t = s.trim();
  if (
    (t.startsWith('"') && t.endsWith('"') && t.length >= 2) ||
    (t.startsWith("'") && t.endsWith("'") && t.length >= 2)
  ) {
    return t.slice(1, -1).trim();
  }
  return t.replace(/^\uFEFF/, '');
}

/** Réplica del throw 39809bd (sin importar dist). */
function redisOptionsFromUrl_39809bd(rawUrl) {
  const stripTrailingSlashes = (value) => value.replace(/\/+$/, '');
  const normalizeRedisUrl = (raw) => {
    const trimmed = raw.trim();
    try {
      const parsed = new URL(trimmed);
      parsed.pathname = '';
      parsed.searchParams.delete('db');
      return stripTrailingSlashes(parsed.toString());
    } catch {
      return stripTrailingSlashes(
        trimmed
          .replace(/\/\d+(?=[?#]|$)/, '')
          .replace(/([?&])db=\d+(&)?/i, (_, pre, post) => (post ? pre : ''))
          .replace(/\?$/, '')
          .replace(/&&/g, '&'),
      );
    }
  };
  const normalized = normalizeRedisUrl(rawUrl);
  let parsed;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error('redis_url_invalid');
  }
  if (!parsed.hostname) throw new Error('redis_url_missing_host');
  return {
    hostPresent: Boolean(parsed.hostname),
    port: parsed.port ? parseInt(parsed.port, 10) : 6379,
    db: 0,
    hasUsername: Boolean(parsed.username),
    hasPassword: Boolean(parsed.password),
    tls: parsed.protocol === 'rediss:',
  };
}

/** Réplica beea8ee createRedisClient path (sin construir Redis). */
function beea8eePath(rawUrl) {
  const normalizeRedisUrl = (raw) => {
    const trimmed = raw.trim();
    try {
      const parsed = new URL(trimmed);
      parsed.pathname = '';
      return parsed.toString().replace(/\/$/, '');
    } catch {
      return trimmed.replace(/\/\d+(?=[?#]|$)/, '');
    }
  };
  try {
    const parsed = new URL(normalizeRedisUrl(rawUrl));
    return {
      path: 'options_object',
      hostPresent: Boolean(parsed.hostname),
      hasUsername: Boolean(parsed.username),
      hasPassword: Boolean(parsed.password),
      tls: parsed.protocol === 'rediss:',
      wouldForceDb0: true,
    };
  } catch (e) {
    return {
      path: 'url_string_fallback_defective',
      normalizeLen: normalizeRedisUrl(rawUrl).length,
      errorClass: e instanceof Error ? e.name : 'Error',
      note: 'beea8ee habría usado new Redis(urlString,{db:0}) — ioredis defaults puede conservar db del path',
    };
  }
}

function main() {
  const { source, raw } = readRaw();
  const inv = analyzeInvisible(raw);
  const trimmed = stripOuterQuotes(raw);
  const scheme = detectScheme(trimmed);
  const dbInfo = detectLogicalDb(trimmed);

  let whatwgOk = false;
  let whatwgHasUser = false;
  let whatwgHasPass = false;
  let whatwgHost = false;
  try {
    const u = new URL(trimmed);
    whatwgOk = true;
    whatwgHost = Boolean(u.hostname);
    whatwgHasUser = Boolean(u.username);
    whatwgHasPass = Boolean(u.password);
  } catch {
    whatwgOk = false;
  }

  let ioredisOk = false;
  let ioredisHasUser = false;
  let ioredisHasPass = false;
  let ioredisHost = false;
  let ioredisDb = null;
  let ioredisTlsHint = false;
  try {
    const p = parseURL(trimmed);
    ioredisOk = Boolean(p.host || p.port);
    ioredisHost = Boolean(p.host);
    ioredisHasUser = p.username != null && String(p.username).length > 0;
    ioredisHasPass = p.password != null && String(p.password).length > 0;
    ioredisDb = p.db != null ? String(p.db) : null;
    ioredisTlsHint = /^rediss:/i.test(trimmed);
  } catch {
    ioredisOk = false;
  }

  let newParser = null;
  let newErr = null;
  try {
    newParser = redisOptionsFromUrl_39809bd(raw);
  } catch (e) {
    newErr = e instanceof Error ? e.message : String(e);
  }

  const oldParser = beea8eePath(raw);

  info(`source=${source}`);
  info(`length_raw=${inv.length_raw}`);
  info(`length_trim_or_unquoted=${trimmed.length}`);
  info(`leading_ws=${inv.hasLeadingWs}`);
  info(`trailing_ws=${inv.hasTrailingWs}`);
  info(`newline=${inv.hasNewline}`);
  info(`tab=${inv.hasTab}`);
  info(`bom=${inv.hasBom}`);
  info(`outer_double_quotes=${inv.hasOuterDoubleQuotes}`);
  info(`outer_single_quotes=${inv.hasOuterSingleQuotes}`);
  info(`scheme=${scheme || 'none_or_unparsed'}`);
  info(`scheme_rediss=${scheme === 'rediss'}`);
  info(`logical_db_path=${dbInfo.pathDb ?? 'none'}`);
  info(`logical_db_query=${dbInfo.queryDb ?? 'none'}`);
  info(`logical_db_detect_via=${dbInfo.via}`);
  info(`whatwg_url_ok=${whatwgOk}`);
  info(`whatwg_host=${whatwgHost}`);
  info(`whatwg_has_username=${whatwgHasUser}`);
  info(`whatwg_has_password=${whatwgHasPass}`);
  info(`ioredis_parse_ok=${ioredisOk}`);
  info(`ioredis_host=${ioredisHost}`);
  info(`ioredis_has_username=${ioredisHasUser}`);
  info(`ioredis_has_password=${ioredisHasPass}`);
  info(`ioredis_db_field=${ioredisDb ?? 'none'}`);
  info(`ioredis_tls_scheme_hint=${ioredisTlsHint}`);
  info(`beea8ee_path=${oldParser.path}`);
  info(`parser_39809bd_ok=${newErr == null}`);
  info(`parser_39809bd_error=${newErr ?? 'none'}`);
  if (newParser) {
    info(`parser_39809bd_db=${newParser.db}`);
    info(`parser_39809bd_tls=${newParser.tls}`);
    info(`parser_39809bd_has_username=${newParser.hasUsername}`);
    info(`parser_39809bd_has_password=${newParser.hasPassword}`);
  }

  if (newErr === 'redis_url_invalid') {
    info('VERDICT=matches_production_error_redis_url_invalid');
    info(
      'CAUSE_CLASS=whatwg_rejects_after_normalize__beea8ee_used_ioredis_url_string_fallback',
    );
  } else if (newErr === 'redis_url_missing_host') {
    info('VERDICT=would_throw_redis_url_missing_host');
  } else if (newErr) {
    info(`VERDICT=other_throw:${newErr}`);
  } else {
    info('VERDICT=parser_39809bd_accepts_this_value');
  }

  info('OK diagnóstico offline (sin red, sin secretos impresos).');
}

main();

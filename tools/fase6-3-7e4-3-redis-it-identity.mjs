#!/usr/bin/env node
/**
 * Guard de identidad Redis IT (E.4.3a / E.4.7).
 *
 * Modos:
 * - external: rediss://red-<ServiceID>:PASSWORD@ohio-keyvalue.render.com:6379
 * - private:  redis://[user]:PASSWORD@red-<ServiceID>:6379  (red privada Render)
 *
 * El Service ID / host esperado se confirma independientemente en Render.
 * No imprime passwords ni URLs completas.
 */
import { createHash } from 'node:crypto';

export const PINNED_REDIS_IT_HOST = 'ohio-keyvalue.render.com';
export const PINNED_REDIS_IT_PRIVATE_HOST = 'red-dcc7blei0phs738lpip0';
export const PINNED_REDIS_IT_PORT = 6379;
export const RENDER_SERVICE_ID_RE = /^red-[a-z0-9]+$/i;

export function sanitizeRedisUrlInput(rawUrl) {
  let s = String(rawUrl ?? '');
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  s = s.trim();
  if (
    (s.startsWith('"') && s.endsWith('"') && s.length >= 2) ||
    (s.startsWith("'") && s.endsWith("'") && s.length >= 2)
  ) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

export function fingerprint(value) {
  if (value == null || value === '') return 'empty';
  return createHash('sha256').update(String(value), 'utf8').digest('hex').slice(0, 12);
}

function assertDbZero(u) {
  const path = u.pathname || '';
  const pathDb =
    path.length > 1 && /^\/\d+$/.test(path) ? path.slice(1) : path === '/' || path === '' ? null : 'invalid';
  if (pathDb === 'invalid') throw new Error('redis_path_invalid');
  if (pathDb != null && pathDb !== '0') throw new Error('redis_db_not_zero_path');
  const queryDb = u.searchParams.get('db');
  if (queryDb != null && String(queryDb) !== '0') throw new Error('redis_db_not_zero_query');
}

/**
 * @param {string} rawUrl
 * @param {{ expectedHost: string, expectedServiceId: string, mode?: 'external'|'private' }} expected
 */
export function assertRedisItIdentity(rawUrl, expected) {
  const mode = String(expected?.mode || 'external').trim().toLowerCase();
  const expectedHost = String(expected?.expectedHost ?? '').trim().toLowerCase();
  const expectedServiceId = String(expected?.expectedServiceId ?? '').trim();

  if (!expectedHost) throw new Error('expected_host_required');
  if (!expectedServiceId) throw new Error('expected_service_id_required');
  if (!RENDER_SERVICE_ID_RE.test(expectedServiceId)) {
    throw new Error('expected_service_id_invalid_format');
  }
  if (mode !== 'external' && mode !== 'private') {
    throw new Error('redis_mode_invalid');
  }

  const s = sanitizeRedisUrlInput(rawUrl);
  if (!s) throw new Error('redis_url_empty');

  let u;
  try {
    u = new URL(s);
  } catch {
    throw new Error('redis_url_invalid');
  }

  const host = String(u.hostname || '').toLowerCase();
  if (!host) throw new Error('redis_url_missing_host');
  const port = Number(u.port || String(PINNED_REDIS_IT_PORT));
  if (port !== PINNED_REDIS_IT_PORT) {
    throw new Error(`redis_port_mismatch expected=${PINNED_REDIS_IT_PORT}`);
  }

  const username = decodeURIComponent(u.username || '');
  const password = decodeURIComponent(u.password || '');
  if (!password) throw new Error('redis_url_missing_password');

  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') {
    throw new Error('redis_host_local_blocked');
  }
  if (/prod|production|drinkquest-api/i.test(host)) {
    throw new Error('redis_host_prod_pattern_blocked');
  }

  assertDbZero(u);

  if (mode === 'external') {
    if (expectedHost !== PINNED_REDIS_IT_HOST) {
      throw new Error(`expected_host_not_pinned_it got=${expectedHost}`);
    }
    if (!/^rediss:\/\//i.test(s)) throw new Error('redis_url_must_be_rediss');
    if (host !== expectedHost) throw new Error('redis_host_mismatch');
    if (!username) throw new Error('redis_url_missing_username_service_id');
    if (username.toLowerCase() === 'default') {
      throw new Error('redis_username_default_ambiguous_no_go');
    }
    if (!RENDER_SERVICE_ID_RE.test(username)) {
      throw new Error('redis_username_not_render_service_id');
    }
    if (username !== expectedServiceId) throw new Error('redis_service_id_mismatch');

    return {
      mode: 'external',
      host,
      port,
      username,
      serviceId: username,
      serviceIdFp: fingerprint(username),
      hasPassword: true,
      tlsRequired: true,
      effectiveDb: 0,
      raw: s,
    };
  }

  // private: host = Service ID en red privada Render
  if (!/^redis:\/\//i.test(s) || /^rediss:\/\//i.test(s)) {
    throw new Error('redis_url_must_be_redis_private');
  }
  if (host === PINNED_REDIS_IT_HOST || /keyvalue\.render\.com$/i.test(host)) {
    throw new Error('redis_private_rejects_external_host');
  }
  if (expectedHost !== expectedServiceId.toLowerCase()) {
    throw new Error('private_expected_host_must_equal_service_id');
  }
  if (!RENDER_SERVICE_ID_RE.test(expectedHost)) {
    throw new Error('private_expected_host_invalid_service_id');
  }
  if (host !== expectedHost) throw new Error('redis_host_mismatch');

  // Username: default | service id | vacío con solo password — host ya identifica instancia
  if (username && username.toLowerCase() !== 'default' && !RENDER_SERVICE_ID_RE.test(username)) {
    throw new Error('redis_private_username_invalid');
  }
  if (username && RENDER_SERVICE_ID_RE.test(username) && username !== expectedServiceId) {
    throw new Error('redis_service_id_mismatch');
  }

  return {
    mode: 'private',
    host,
    port,
    username: username || 'default',
    serviceId: expectedServiceId,
    serviceIdFp: fingerprint(expectedServiceId),
    hasPassword: true,
    tlsRequired: false,
    effectiveDb: 0,
    raw: s,
  };
}

/** Opciones ioredis según mode (external=TLS+SNI; private=sin TLS). */
export function buildSecureRedisOptions(identity) {
  const base = {
    host: identity.host,
    port: identity.port,
    username: identity.username || identity.serviceId,
    db: 0,
    lazyConnect: true,
    enableOfflineQueue: false,
    enableReadyCheck: true,
    maxRetriesPerRequest: 1,
    retryStrategy: () => null,
    connectTimeout: 10000,
  };
  if (identity.tlsRequired) {
    base.tls = {
      rejectUnauthorized: true,
      servername: identity.host,
    };
  }
  return base;
}

export function extractPassword(rawUrl) {
  const s = sanitizeRedisUrlInput(rawUrl);
  const u = new URL(s);
  return decodeURIComponent(u.password || '');
}

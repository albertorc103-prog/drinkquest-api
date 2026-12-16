#!/usr/bin/env node
/**
 * Guard PostgreSQL IT (E.4.7) — modo Cloud IT.
 * No imprime URLs ni passwords.
 */
import { createHash } from 'node:crypto';

export const PINNED_IT_PG_DB = 'drinkquest_integration_test';
/** Prefijo típico Render Postgres interno/externo Ohio IT documentado. */
export const IT_PG_HOST_RE = /^dpg-[a-z0-9-]+$/i;

export function fingerprint(value) {
  if (value == null || value === '') return 'empty';
  return createHash('sha256').update(String(value), 'utf8').digest('hex').slice(0, 12);
}

export function sanitizePgUrl(raw) {
  let s = String(raw ?? '');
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

/**
 * @param {string} rawUrl
 * @param {{ expectedHost?: string, expectedDb?: string, expectedUser?: string }} expected
 * expectedUser es opcional: IT-02 SHA antiguo no fija usuario; con
 * DRINKQUEST_IT_PG_USER_PIN=drinkquest_test_v2 se valida tras rotación.
 */
export function assertPostgresItIdentity(rawUrl, expected = {}) {
  const expectedDb = String(expected.expectedDb || PINNED_IT_PG_DB).trim();
  const expectedHost = String(expected.expectedHost || '').trim().toLowerCase();
  const expectedUser = String(expected.expectedUser || '').trim();

  const s = sanitizePgUrl(rawUrl);
  if (!s) throw new Error('pg_url_empty');
  if (!/^postgres(ql)?:\/\//i.test(s)) throw new Error('pg_url_must_be_postgres');

  let u;
  try {
    u = new URL(s);
  } catch {
    throw new Error('pg_url_invalid');
  }

  const host = String(u.hostname || '').toLowerCase();
  const db = decodeURIComponent((u.pathname || '').replace(/^\//, '').split('/')[0] || '');
  const user = decodeURIComponent(u.username || '');
  const password = decodeURIComponent(u.password || '');

  if (!host) throw new Error('pg_host_missing');
  if (!db) throw new Error('pg_db_missing');
  if (!user) throw new Error('pg_user_missing');
  if (!password) throw new Error('pg_password_missing');

  if (db !== expectedDb) throw new Error('pg_db_mismatch');
  if (expectedHost && host !== expectedHost) throw new Error('pg_host_mismatch');
  if (expectedUser && user !== expectedUser) throw new Error('pg_user_mismatch');
  // Credencial anterior comprometida — rechazar si se pinnea usuario o si coincide
  if (user === 'drinkquest_test') {
    throw new Error('pg_user_legacy_compromised_rejected');
  }

  // Anti-prod
  if (db === 'drinkquest' || db === 'drinkquest-db' || /prod/i.test(db)) {
    throw new Error('pg_db_prod_blocked');
  }
  if (/drinkquest-db/i.test(host) || /prod/i.test(host)) {
    throw new Error('pg_host_prod_blocked');
  }
  if (host === 'localhost' || host === '127.0.0.1') {
    throw new Error('pg_host_local_blocked');
  }

  // Cloud IT: host debe parecer instancia Render dpg-… (interno o -a.ohio…)
  const hostCore = host.split('.')[0];
  if (!IT_PG_HOST_RE.test(hostCore) && !IT_PG_HOST_RE.test(host)) {
    // Permitir pin exacto si expectedHost ya validó
    if (!expectedHost) throw new Error('pg_host_not_render_dpg_pattern');
  }

  return {
    host,
    hostFp: fingerprint(host),
    db,
    userFp: fingerprint(user),
    hasPassword: true,
    port: Number(u.port || '5432'),
  };
}

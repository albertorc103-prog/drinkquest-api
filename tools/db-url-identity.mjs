/**
 * Identidad de DATABASE_URL sin exponer secretos.
 * Fase 6.2: instancia temporal Render verificada por el propietario.
 */

/** Host exacto autorizado (verificado 2026-11-30). Sobrescribible solo para rotar IT. */
export const PINNED_IT_HOST =
  process.env.DRINKQUEST_IT_EXPECTED_HOST ||
  'dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com';

export const AUTHORIZED_IT_DATABASE =
  process.env.DRINKQUEST_IT_EXPECTED_DATABASE || 'drinkquest_integration_test';

/** Usuario IT vigente tras rotación E.9.6 (credencial anterior comprometida). */
export const PINNED_IT_USER =
  process.env.DRINKQUEST_IT_EXPECTED_USER || 'drinkquest_test_v2';

/** Nunca restaurar ni aceptar como pin operativo. */
export const LEGACY_COMPROMISED_IT_USERS = Object.freeze(['drinkquest_test']);

export const NEW_RELEASE_MIGRATIONS = [
  '20261130120000_user_account_hard_delete',
  '20261130140000_bar_account_hard_delete',
  '20261130160000_commercial_leads',
  '20261130210000_bar_deletion_assistance',
];

export function parseDatabaseUrl(raw) {
  if (!raw || typeof raw !== 'string') {
    return { ok: false, error: 'missing' };
  }
  try {
    const normalized = raw.replace(/^postgresql:/i, 'http:').replace(/^postgres:/i, 'http:');
    const u = new URL(normalized);
    const db = decodeURIComponent(u.pathname.replace(/^\//, '').split('/')[0] || '');
    return {
      ok: true,
      host: u.hostname.toLowerCase(),
      port: u.port || '5432',
      database: db,
    };
  } catch {
    return { ok: false, error: 'invalid' };
  }
}

export function isBlockedProductionLikeHost(host) {
  if (!host) return true;
  if (host.includes('drinkquest-db')) return true;
  if (/drinkquest.*prod/i.test(host) || /prod.*drinkquest/i.test(host)) return true;
  return false;
}

/**
 * Solo la instancia IT verificada: host + database exactos.
 * No acepta otros hosts Render aunque el nombre de DB coincida.
 */
export function isLegacyCompromisedItUser(user) {
  const u = String(user || '').trim().toLowerCase();
  return LEGACY_COMPROMISED_IT_USERS.some((x) => x.toLowerCase() === u);
}

export function isAuthorizedIntegrationTarget(identity) {
  if (!identity?.ok) return false;
  const { host, database } = identity;
  if (process.env.NODE_ENV === 'production') return false;
  if (isBlockedProductionLikeHost(host)) return false;
  if (host !== PINNED_IT_HOST.toLowerCase()) return false;
  if (!database || database.toLowerCase() !== AUTHORIZED_IT_DATABASE.toLowerCase()) return false;
  return true;
}

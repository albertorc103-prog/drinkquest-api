/**
 * Utilidades de identidad de DATABASE_URL sin exponer secretos.
 * Uso: importado por guards / scripts de verificación IT.
 */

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

/** Nombre autorizado de la base temporal de integración (Fase 6.2). */
export const AUTHORIZED_IT_DATABASE = 'drinkquest_integration_test';

/**
 * Permite hosts Render/dpg solo si el nombre de DB es exactamente el IT autorizado
 * y no parece el volumen de producción (drinkquest-db).
 */
export function isAuthorizedIntegrationTarget(identity) {
  if (!identity?.ok) return false;
  const { host, database } = identity;
  if (!database || database.toLowerCase() !== AUTHORIZED_IT_DATABASE) return false;
  if (host.includes('drinkquest-db')) return false;
  if (/drinkquest.*prod/i.test(host) || /prod.*drinkquest/i.test(host)) return false;
  if (process.env.NODE_ENV === 'production') return false;
  return true;
}

export function isBlockedProductionLikeHost(host) {
  if (!host) return true;
  if (host.includes('drinkquest-db')) return true;
  if (/drinkquest.*prod/i.test(host) || /prod.*drinkquest/i.test(host)) return true;
  return false;
}

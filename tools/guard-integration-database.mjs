/**
 * Impide que suites/migraciones de integración usen la DB de producción.
 *
 * Permite explícitamente la base temporal autorizada:
 *   database name = drinkquest_integration_test
 * (aunque el host sea *.onrender.com / dpg-*), porque Fase 6.2 usa Postgres
 * temporal en Render distinto del volumen drinkquest-db.
 *
 * Uso:
 *   $env:DATABASE_URL = $env:DRINKQUEST_TEST_DATABASE_URL
 *   $env:ACCOUNT_DELETION_IT = '1'
 *   node tools/guard-integration-database.mjs
 *
 * Override de emergencia (no usar en prod):
 *   ALLOW_DESTRUCTIVE_DATABASE=1
 */
import {
  AUTHORIZED_IT_DATABASE,
  isAuthorizedIntegrationTarget,
  isBlockedProductionLikeHost,
  parseDatabaseUrl,
} from './db-url-identity.mjs';

if (process.env.ALLOW_DESTRUCTIVE_DATABASE === '1') {
  console.warn(
    '[guard-integration-database] ALLOW_DESTRUCTIVE_DATABASE=1 — skip host guard (dangerous).',
  );
  process.exit(0);
}

const identity = parseDatabaseUrl(process.env.DATABASE_URL);
if (!identity.ok) {
  console.error('[guard-integration-database] DATABASE_URL ausente o inválida. Abortando.');
  process.exit(1);
}

const { host, database } = identity;

if (isBlockedProductionLikeHost(host)) {
  console.error('[guard-integration-database] BLOQUEADO: host con patrón de producción.');
  console.error(`[guard-integration-database] host=${host}`);
  process.exit(1);
}

if (process.env.NODE_ENV === 'production') {
  console.error('[guard-integration-database] BLOQUEADO: NODE_ENV=production.');
  process.exit(1);
}

if (!isAuthorizedIntegrationTarget(identity)) {
  console.error(
    '[guard-integration-database] BLOQUEADO: se requiere database exacta ' +
      `"${AUTHORIZED_IT_DATABASE}" (recibido: "${database}" @ ${host}).`,
  );
  console.error(
    '[guard-integration-database] Asigna DATABASE_URL solo desde DRINKQUEST_TEST_DATABASE_URL.',
  );
  process.exit(1);
}

if (process.env.ACCOUNT_DELETION_IT !== '1' && process.env.COMMERCIAL_LEADS_IT !== '1') {
  console.error(
    '[guard-integration-database] Requiere ACCOUNT_DELETION_IT=1 y/o COMMERCIAL_LEADS_IT=1.',
  );
  process.exit(1);
}

console.log(
  `[guard-integration-database] OK host=${host} database=${database} (IT autorizada)`,
);
process.exit(0);

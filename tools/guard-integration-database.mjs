/**
 * Guard IT Fase 6.2 — solo host+DB pinneados.
 *
 *   $env:DATABASE_URL = $env:DRINKQUEST_TEST_DATABASE_URL
 *   $env:ACCOUNT_DELETION_IT = '1'
 *   node tools/guard-integration-database.mjs
 */
import {
  AUTHORIZED_IT_DATABASE,
  PINNED_IT_HOST,
  isAuthorizedIntegrationTarget,
  isBlockedProductionLikeHost,
  parseDatabaseUrl,
} from './db-url-identity.mjs';

if (process.env.ALLOW_DESTRUCTIVE_DATABASE === '1') {
  console.warn(
    '[guard-integration-database] ALLOW_DESTRUCTIVE_DATABASE=1 — skip (dangerous).',
  );
  process.exit(0);
}

const identity = parseDatabaseUrl(process.env.DATABASE_URL);
if (!identity.ok) {
  console.error('[guard-integration-database] DATABASE_URL ausente o inválida.');
  process.exit(1);
}

const { host, database } = identity;

if (isBlockedProductionLikeHost(host) || process.env.NODE_ENV === 'production') {
  console.error('[guard-integration-database] BLOQUEADO: patrón de producción / NODE_ENV.');
  console.error(`[guard-integration-database] host=${host}`);
  process.exit(1);
}

if (!isAuthorizedIntegrationTarget(identity)) {
  console.error('[guard-integration-database] BLOQUEADO: instancia no autorizada.');
  console.error(`[guard-integration-database] host=${host} (esperado ${PINNED_IT_HOST})`);
  console.error(
    `[guard-integration-database] database=${database} (esperado ${AUTHORIZED_IT_DATABASE})`,
  );
  console.error(
    '[guard-integration-database] Usa únicamente DRINKQUEST_TEST_DATABASE_URL → DATABASE_URL.',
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
  `[guard-integration-database] OK host=${host} database=${database} (IT pinneada)`,
);
process.exit(0);

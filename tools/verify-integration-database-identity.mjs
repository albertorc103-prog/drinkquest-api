/**
 * Verificación de solo lectura — identidad IT pinneada (Fase 6.2).
 * No imprime cadenas de conexión ni secretos.
 */
import { PrismaClient } from '@prisma/client';
import {
  AUTHORIZED_IT_DATABASE,
  PINNED_IT_HOST,
  PINNED_IT_USER,
  isAuthorizedIntegrationTarget,
  parseDatabaseUrl,
} from './db-url-identity.mjs';

const identity = parseDatabaseUrl(process.env.DATABASE_URL);

if (!identity.ok) {
  console.error('[verify-it-db] DATABASE_URL ausente o inválida.');
  process.exit(1);
}

console.log(`[verify-it-db] host=${identity.host}`);
console.log(`[verify-it-db] port=${identity.port}`);
console.log(`[verify-it-db] database=${identity.database}`);
console.log(`[verify-it-db] expected_host=${PINNED_IT_HOST}`);
console.log(`[verify-it-db] expected_database=${AUTHORIZED_IT_DATABASE}`);
console.log(`[verify-it-db] expected_user=${PINNED_IT_USER}`);

if (!isAuthorizedIntegrationTarget(identity)) {
  console.error('[verify-it-db] RECHAZADO: no coincide con la instancia IT pinneada.');
  process.exit(1);
}

const prisma = new PrismaClient({
  datasources: { db: { url: process.env.DATABASE_URL } },
});

try {
  const rows = await prisma.$queryRaw`
    SELECT
      current_database() AS db,
      current_user AS usr,
      inet_server_addr()::text AS server_addr,
      current_setting('server_version') AS server_version,
      (SELECT count(*)::int FROM information_schema.tables WHERE table_schema = 'public') AS public_table_count
  `;
  const row = Array.isArray(rows) ? rows[0] : rows;
  console.log(`[verify-it-db] current_database=${row.db}`);
  console.log(`[verify-it-db] current_user=${row.usr}`);
  console.log(`[verify-it-db] server_addr=${row.server_addr ?? 'n/a'}`);
  console.log(`[verify-it-db] server_version=${row.server_version}`);
  console.log(`[verify-it-db] public_table_count=${row.public_table_count}`);

  if (String(row.db) !== AUTHORIZED_IT_DATABASE) {
    console.error('[verify-it-db] RECHAZADO: current_database() distinto del esperado.');
    process.exit(1);
  }
  if (String(row.usr) !== PINNED_IT_USER) {
    console.error(
      `[verify-it-db] RECHAZADO: current_user=${row.usr} distinto de ${PINNED_IT_USER}.`,
    );
    process.exit(1);
  }

  console.log('[verify-it-db] OK identidad IT confirmada (solo lectura).');
  process.exit(0);
} catch (err) {
  console.error(
    `[verify-it-db] ERROR: ${err instanceof Error ? err.message : 'unknown'}`,
  );
  process.exit(1);
} finally {
  await prisma.$disconnect().catch(() => undefined);
}

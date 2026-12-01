/**
 * Verifica que no haya migraciones fallidas pendientes y que el conteo aplicado sea >= 58.
 */
import { PrismaClient } from '@prisma/client';
import {
  isAuthorizedIntegrationTarget,
  parseDatabaseUrl,
} from './db-url-identity.mjs';

const identity = parseDatabaseUrl(process.env.DATABASE_URL);
if (!identity.ok || !isAuthorizedIntegrationTarget(identity)) {
  console.error('[migrate-status] DATABASE_URL no autorizada');
  process.exit(1);
}

const prisma = new PrismaClient({
  datasources: { db: { url: process.env.DATABASE_URL } },
});

try {
  const failed = await prisma.$queryRaw`
    SELECT migration_name, finished_at, rolled_back_at
    FROM _prisma_migrations
    WHERE finished_at IS NULL AND rolled_back_at IS NULL
  `;
  const failedRows = Array.isArray(failed) ? failed : [];
  if (failedRows.length > 0) {
    console.error('[migrate-status] migraciones fallidas sin resolver:');
    for (const r of failedRows) {
      console.error(`  - ${r.migration_name}`);
    }
    process.exit(1);
  }

  const applied = await prisma.$queryRaw`
    SELECT count(*)::int AS c
    FROM _prisma_migrations
    WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
  `;
  const count = Array.isArray(applied) ? applied[0].c : 0;
  console.log(`[migrate-status] applied_ok=${count}`);
  if (count < 58) {
    console.error(`[migrate-status] esperado >= 58 aplicadas; got ${count}`);
    process.exit(1);
  }
  console.log('[migrate-status] OK sin fallidas pendientes');
  process.exit(0);
} catch (err) {
  console.error(`[migrate-status] ERROR: ${err instanceof Error ? err.message : 'unknown'}`);
  process.exit(1);
} finally {
  await prisma.$disconnect().catch(() => undefined);
}

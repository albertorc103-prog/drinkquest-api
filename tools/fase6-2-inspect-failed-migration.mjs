/**
 * Solo lectura: estado de migración fallida + ausencia de cambios parciales de 120000.
 * Requiere DATABASE_URL = IT pinneada.
 */
import { PrismaClient } from '@prisma/client';
import {
  isAuthorizedIntegrationTarget,
  parseDatabaseUrl,
} from './db-url-identity.mjs';

const FAILED = '20261130120000_user_account_hard_delete';
const identity = parseDatabaseUrl(process.env.DATABASE_URL);
if (!identity.ok || !isAuthorizedIntegrationTarget(identity)) {
  console.error('[inspect-fail] DATABASE_URL no es la IT autorizada.');
  process.exit(1);
}

const prisma = new PrismaClient({
  datasources: { db: { url: process.env.DATABASE_URL } },
});

async function tableExists(name) {
  const rows = await prisma.$queryRaw`
    SELECT 1 AS ok FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = ${name} LIMIT 1`;
  return Array.isArray(rows) && rows.length > 0;
}

async function columnNullable(table, column) {
  const rows = await prisma.$queryRaw`
    SELECT is_nullable FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = ${table} AND column_name = ${column}`;
  return Array.isArray(rows) && rows[0] ? rows[0].is_nullable : null;
}

try {
  const rows = await prisma.$queryRaw`
    SELECT migration_name, finished_at, rolled_back_at, started_at, logs
    FROM _prisma_migrations
    WHERE migration_name = ${FAILED}
    ORDER BY started_at DESC
  `;
  console.log(`[inspect-fail] migration=${FAILED}`);
  console.log(`[inspect-fail] rows=${Array.isArray(rows) ? rows.length : 0}`);
  if (Array.isArray(rows)) {
    for (const r of rows) {
      console.log(
        `[inspect-fail] finished_at=${r.finished_at} rolled_back_at=${r.rolled_back_at} started_at=${r.started_at}`,
      );
      const logPreview = String(r.logs || '').slice(0, 200).replace(/\s+/g, ' ');
      console.log(`[inspect-fail] logs_preview=${logPreview}`);
    }
  }

  const audits = await tableExists('account_deletion_audits');
  const storageJobs = await tableExists('storage_deletion_jobs');
  const senderNullable = await columnNullable('chat_messages', 'sender_id');
  console.log(`[inspect-fail] table_account_deletion_audits=${audits}`);
  console.log(`[inspect-fail] table_storage_deletion_jobs=${storageJobs}`);
  console.log(`[inspect-fail] chat_messages.sender_id_nullable=${senderNullable}`);

  // Si la migración falló en el primer carácter (BOM), no debió crear tablas ni alterar sender_id.
  const partial =
    audits || storageJobs || senderNullable === 'YES';
  if (partial) {
    console.error(
      '[inspect-fail] ALERTA: hay señales de cambios parciales; no usar --rolled-back automáticamente.',
    );
    process.exit(2);
  }

  // Fixtures históricos
  const third = await prisma.user.findUnique({
    where: { id: '11111111-1111-4111-8111-111111111102' },
  });
  if (!third?.bio || !String(third.bio).includes('fase6.2')) {
    console.error('[inspect-fail] fixtures históricos no intactos (third)');
    process.exit(1);
  }
  console.log('[inspect-fail] fixtures_marker=OK');
  console.log('[inspect-fail] OK sin cambios parciales; apto para migrate resolve --rolled-back');
  process.exit(0);
} catch (err) {
  console.error(`[inspect-fail] ERROR: ${err instanceof Error ? err.message : 'unknown'}`);
  process.exit(1);
} finally {
  await prisma.$disconnect().catch(() => undefined);
}

/**
 * Comprueba presencia/ausencia de tablas clave según etapa.
 * Uso:
 *   $env:FASE62_SCHEMA_STAGE = 'historical' | 'post_new'
 *   node tools/fase6-2-check-schema.mjs
 */
import { PrismaClient } from '@prisma/client';
import {
  AUTHORIZED_IT_DATABASE,
  isAuthorizedIntegrationTarget,
  parseDatabaseUrl,
} from './db-url-identity.mjs';

const stage = (process.env.FASE62_SCHEMA_STAGE || '').trim();
if (stage !== 'historical' && stage !== 'post_new') {
  console.error('[schema-check] FASE62_SCHEMA_STAGE debe ser historical|post_new');
  process.exit(1);
}

const identity = parseDatabaseUrl(process.env.DATABASE_URL);
if (!identity.ok || !isAuthorizedIntegrationTarget(identity)) {
  console.error('[schema-check] DATABASE_URL no es la IT autorizada.');
  process.exit(1);
}

const prisma = new PrismaClient({
  datasources: { db: { url: process.env.DATABASE_URL } },
});

async function tableExists(name) {
  const rows = await prisma.$queryRaw`
    SELECT 1 AS ok
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = ${name}
    LIMIT 1
  `;
  return Array.isArray(rows) && rows.length > 0;
}

const newTables = [
  'account_deletion_audits',
  'storage_deletion_jobs',
  'subscription_cancellation_jobs',
  'commercial_leads',
  'bar_deletion_assistance_requests',
];

const historicalCore = ['users', 'bars', 'chat_messages', 'bar_reservations', 'qr_sessions'];

try {
  console.log(`[schema-check] stage=${stage} database=${AUTHORIZED_IT_DATABASE}`);

  for (const t of historicalCore) {
    if (!(await tableExists(t))) {
      console.error(`[schema-check] FALTA tabla histórica ${t}`);
      process.exit(1);
    }
  }

  for (const t of newTables) {
    const exists = await tableExists(t);
    if (stage === 'historical' && exists) {
      console.error(`[schema-check] historical: no debería existir aún ${t}`);
      process.exit(1);
    }
    if (stage === 'post_new' && !exists) {
      console.error(`[schema-check] post_new: falta ${t}`);
      process.exit(1);
    }
  }

  if (stage === 'post_new') {
    const cols = await prisma.$queryRaw`
      SELECT is_nullable
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'chat_messages'
        AND column_name = 'sender_id'
    `;
    const nullable = Array.isArray(cols) && cols[0]?.is_nullable === 'YES';
    if (!nullable) {
      console.error('[schema-check] chat_messages.sender_id debería ser nullable');
      process.exit(1);
    }
  }

  console.log(`[schema-check] OK stage=${stage}`);
  process.exit(0);
} catch (err) {
  console.error(`[schema-check] ERROR: ${err instanceof Error ? err.message : 'unknown'}`);
  process.exit(1);
} finally {
  await prisma.$disconnect().catch(() => undefined);
}

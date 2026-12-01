/**
 * Tras migraciones nuevas: comprueba que fixtures ficticios siguen íntegros.
 */
import { PrismaClient } from '@prisma/client';
import {
  isAuthorizedIntegrationTarget,
  parseDatabaseUrl,
} from './db-url-identity.mjs';

const THIRD = '11111111-1111-4111-8111-111111111102';
const MSG_THIRD = '33333333-3333-4333-8333-333333333303';
const RES = '66666666-6666-4666-8666-666666666601';

const identity = parseDatabaseUrl(process.env.DATABASE_URL);
if (!identity.ok || !isAuthorizedIntegrationTarget(identity)) {
  console.error('[assert-fixtures] DATABASE_URL no autorizada.');
  process.exit(1);
}

const prisma = new PrismaClient({
  datasources: { db: { url: process.env.DATABASE_URL } },
});

try {
  const third = await prisma.user.findUnique({ where: { id: THIRD } });
  if (!third || third.deletedAt) {
    console.error('[assert-fixtures] tercero ausente');
    process.exit(1);
  }
  if (!third.bio || !String(third.bio).includes('fase6.2')) {
    console.error('[assert-fixtures] bio/marker del tercero alterado');
    process.exit(1);
  }

  const msg = await prisma.chatMessage.findUnique({ where: { id: MSG_THIRD } });
  if (!msg || msg.senderId !== THIRD || !msg.body?.includes('tercero')) {
    console.error('[assert-fixtures] mensaje de tercero no conservado');
    process.exit(1);
  }

  const reservation = await prisma.barReservation.findUnique({ where: { id: RES } });
  if (!reservation || reservation.userId !== THIRD) {
    console.error('[assert-fixtures] reserva de tercero no conservada');
    process.exit(1);
  }

  // Integridad referencial básica: FKs de chat siguen resolviendo.
  const orphan = await prisma.$queryRaw`
    SELECT count(*)::int AS c
    FROM chat_messages m
    LEFT JOIN users u ON u.id = m.sender_id
    WHERE m.sender_id IS NOT NULL AND u.id IS NULL
  `;
  const orphanCount = Array.isArray(orphan) ? orphan[0].c : 0;
  if (orphanCount > 0) {
    console.error(`[assert-fixtures] mensajes huérfanos sender_id: ${orphanCount}`);
    process.exit(1);
  }

  console.log('[assert-fixtures] OK conservación + integridad referencial básica');
  process.exit(0);
} catch (err) {
  console.error(`[assert-fixtures] ERROR: ${err instanceof Error ? err.message : 'unknown'}`);
  process.exit(1);
} finally {
  await prisma.$disconnect().catch(() => undefined);
}

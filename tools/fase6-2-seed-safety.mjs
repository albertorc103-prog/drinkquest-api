/**
 * Compara estado admin/catálogo antes y después de un seed (sin imprimir hashes/secretos).
 * Uso:
 *   node tools/fase6-2-seed-safety.mjs          → guarda snapshot
 *   node tools/fase6-2-seed-safety.mjs --after  → compara contra snapshot
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient, Role } from '@prisma/client';
import {
  isAuthorizedIntegrationTarget,
  parseDatabaseUrl,
} from './db-url-identity.mjs';

const identity = parseDatabaseUrl(process.env.DATABASE_URL);
if (!identity.ok || !isAuthorizedIntegrationTarget(identity)) {
  console.error('[seed-safety] DATABASE_URL no autorizada');
  process.exit(1);
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const snapshotPath = path.join(__dirname, '..', '.fase6-2-seed-safety-snapshot.json');
const prisma = new PrismaClient({
  datasources: { db: { url: process.env.DATABASE_URL } },
});

const email = process.env.SEED_ADMIN_EMAIL || 'it-admin@example.test';
const afterMode = process.argv.includes('--after');

function fingerprint(value) {
  return createHash('sha256').update(String(value ?? '')).digest('hex');
}

try {
  const user = await prisma.user.findUnique({
    where: { email },
    select: {
      id: true,
      role: true,
      displayName: true,
      passwordHash: true,
      emailVerified: true,
    },
  });
  const drinks = await prisma.drink.count({ where: { deletedAt: null } });
  const missions = await prisma.mission.count();
  const usersWithEmail = await prisma.user.count({ where: { email } });

  if (!user) {
    console.error(`[seed-safety] admin ${email} no existe — ejecuta seed una vez antes`);
    process.exit(1);
  }
  if (user.role !== Role.SUPER_ADMIN && user.role !== Role.ADMIN) {
    console.error(`[seed-safety] rol inesperado: ${user.role}`);
    process.exit(1);
  }
  if (usersWithEmail !== 1) {
    console.error(`[seed-safety] duplicados de email admin: ${usersWithEmail}`);
    process.exit(1);
  }

  const hashFp = fingerprint(user.passwordHash);

  if (!afterMode) {
    const snapshot = {
      id: user.id,
      role: user.role,
      displayName: user.displayName,
      passwordHashFp: hashFp,
      drinks,
      missions,
      capturedAt: new Date().toISOString(),
    };
    fs.writeFileSync(snapshotPath, JSON.stringify(snapshot), 'utf8');
    console.log('[seed-safety] before_role=' + user.role);
    console.log('[seed-safety] before_displayName_set=' + Boolean(user.displayName));
    console.log('[seed-safety] before_drinks=' + drinks);
    console.log('[seed-safety] before_missions=' + missions);
    console.log('[seed-safety] SNAPSHOT_OK');
    process.exit(0);
  }

  if (!fs.existsSync(snapshotPath)) {
    console.error('[seed-safety] falta snapshot; ejecuta sin --after primero');
    process.exit(1);
  }
  const before = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
  const hashSame = hashFp === before.passwordHashFp;
  const resetRequested = process.env.SEED_ADMIN_RESET_PASSWORD === 'true';

  if (user.id !== before.id) {
    console.error('[seed-safety] id de admin cambió o desapareció');
    process.exit(1);
  }
  if (!resetRequested && !hashSame) {
    console.error('[seed-safety] passwordHash cambió sin SEED_ADMIN_RESET_PASSWORD=true');
    process.exit(1);
  }
  if (resetRequested && hashSame) {
    console.warn('[seed-safety] reset solicitado pero fingerprint idéntico (posible misma password)');
  }
  if (user.displayName !== before.displayName) {
    console.error('[seed-safety] displayName sobrescrito');
    process.exit(1);
  }
  if (before.role === Role.SUPER_ADMIN && user.role !== Role.SUPER_ADMIN) {
    console.error('[seed-safety] SUPER_ADMIN degradado');
    process.exit(1);
  }
  if (before.role === Role.ADMIN && user.role !== Role.ADMIN && user.role !== Role.SUPER_ADMIN) {
    console.error('[seed-safety] ADMIN degradado');
    process.exit(1);
  }
  if (drinks < before.drinks || missions < before.missions) {
    console.error('[seed-safety] pérdida de catálogo/misiones');
    process.exit(1);
  }

  console.log('[seed-safety] passwordHash_unchanged=' + hashSame);
  console.log('[seed-safety] drinks_delta=' + (drinks - before.drinks));
  console.log('[seed-safety] missions_delta=' + (missions - before.missions));
  console.log('[seed-safety] OK conservación post-seed');
  try {
    fs.unlinkSync(snapshotPath);
  } catch {
    /* ignore */
  }
  process.exit(0);
} catch (err) {
  console.error(`[seed-safety] ERROR: ${err instanceof Error ? err.message : 'unknown'}`);
  process.exit(1);
} finally {
  await prisma.$disconnect().catch(() => undefined);
}

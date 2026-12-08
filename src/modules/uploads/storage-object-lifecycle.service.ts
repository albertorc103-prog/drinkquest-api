import {
  ConflictException,
  Injectable,
  Logger,
} from '@nestjs/common';
import {
  Prisma,
  StorageObjectLifecycleStatus,
} from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import {
  ACCOUNT_DELETION_FOLDER_PREFIXES,
  extractOwnedObjectKey,
  isAccountDeletionObjectKey,
} from './utils/storage-key.util';

export type LifecycleDb = Prisma.TransactionClient | PrismaService;

/** Enforce fail-closed attach for PENDING_DELETE. Override with STORAGE_LIFECYCLE_ENFORCE=0. */
export function isStorageLifecycleEnforceEnabled(): boolean {
  const raw = (process.env.STORAGE_LIFECYCLE_ENFORCE ?? '1').trim().toLowerCase();
  return !(raw === '0' || raw === 'false' || raw === 'off');
}

export function canonicalStorageObjectKey(
  urlOrKey: string | null | undefined,
): string | null {
  if (!urlOrKey?.trim()) return null;
  const extracted = extractOwnedObjectKey(
    urlOrKey.trim(),
    ACCOUNT_DELETION_FOLDER_PREFIXES,
  );
  if (!extracted) return null;
  const key = extracted.replace(/^\//, '').trim();
  if (!isAccountDeletionObjectKey(key)) return null;
  return key;
}

export function folderFromObjectKey(objectKey: string): string {
  const folder = objectKey.replace(/^\//, '').split('/')[0] ?? 'unknown';
  return folder || 'unknown';
}

/** Claves canónicas únicas en orden lexicográfico (orden de locks estable). */
export function canonicalStorageKeysSorted(
  urls: Array<string | null | undefined>,
): string[] {
  return [
    ...new Set(
      urls
        .map((u) => canonicalStorageObjectKey(u))
        .filter((k): k is string => !!k),
    ),
  ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

const attachableLogger = new Logger('StorageObjectLifecycleService');

/**
 * Gate de writers.
 * - DELETING / DELETED: siempre rechazados (aunque STORAGE_LIFECYCLE_ENFORCE=0).
 * - PENDING_DELETE: rechazado si enforce=1; permitido si enforce=0 (rollback writers).
 * - Sin fila (legacy): permitido hasta backfill.
 * - URLs externas / clear: no-op.
 *
 * Debe ejecutarse bajo advisory lock en la misma TX que la persistencia
 * (`runWithStorageAttachGate` / `lockAndAssertAttachable`).
 */
export async function assertStorageObjectAttachable(
  db: LifecycleDb,
  urlOrKey: string | null | undefined,
): Promise<void> {
  const key = canonicalStorageObjectKey(urlOrKey);
  if (!key) return;

  const row = await db.storageObjectLifecycle.findUnique({
    where: { objectKey: key },
    select: { status: true },
  });

  if (!row) return;

  // Tombstone duro: nunca adjuntar tras inicio de borrado físico / eliminado.
  if (
    row.status === StorageObjectLifecycleStatus.DELETING ||
    row.status === StorageObjectLifecycleStatus.DELETED
  ) {
    throw new ConflictException({
      code: 'storage_object_not_attachable',
      message: 'No se puede adjuntar un objeto en eliminación o eliminado',
      status: row.status,
    });
  }

  if (row.status === StorageObjectLifecycleStatus.PENDING_DELETE) {
    if (!isStorageLifecycleEnforceEnabled()) {
      attachableLogger.debug(
        JSON.stringify({
          event: 'storage_lifecycle_attach_skip_pending_enforce_off',
          objectKeySuffix: key.slice(-24),
        }),
      );
      return;
    }
    throw new ConflictException({
      code: 'storage_object_not_attachable',
      message: 'No se puede adjuntar un objeto en eliminación o eliminado',
      status: row.status,
    });
  }
}

/**
 * Advisory xact lock canónico: storage-object:{key} (orden lexicográfico externo).
 * Solo dentro de TX cortas — nunca durante DeleteObject R2.
 */
export async function advisoryLockStorageObject(
  tx: Prisma.TransactionClient,
  objectKey: string,
): Promise<void> {
  const key = objectKey.replace(/^\//, '').trim();
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'storage-object:' + key}))`;
}

/** Lock (si hay key) + assert en la TX abierta. */
export async function lockAndAssertAttachable(
  tx: Prisma.TransactionClient,
  urlOrKey: string | null | undefined,
): Promise<string | null> {
  const key = canonicalStorageObjectKey(urlOrKey);
  if (!key) return null;
  await advisoryLockStorageObject(tx, key);
  await assertStorageObjectAttachable(tx, key);
  return key;
}

/**
 * TX única: locks lex-ordenados → assert → persistencia del writer.
 * El advisory xact lock no se libera hasta COMMIT (tras guardar refs).
 */
export async function runWithStorageAttachGate<T>(
  prisma: PrismaService,
  urls: Array<string | null | undefined>,
  write: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  const keys = canonicalStorageKeysSorted(urls);
  return prisma.$transaction(async (tx) => {
    for (const key of keys) {
      await advisoryLockStorageObject(tx, key);
      await assertStorageObjectAttachable(tx, key);
    }
    return write(tx);
  });
}

@Injectable()
export class StorageObjectLifecycleService {
  private readonly logger = new Logger(StorageObjectLifecycleService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Tras PutObject + create UploadAsset: registra ACTIVE bajo lock.
   * Rechaza si la key ya existe como DELETED/DELETING/PENDING_DELETE.
   */
  async ensureActiveOnUpload(
    db: LifecycleDb,
    params: { objectKey: string; ownerUserId: string; folder: string },
  ): Promise<void> {
    const objectKey = params.objectKey.replace(/^\//, '').trim();
    if (!isAccountDeletionObjectKey(objectKey)) {
      throw new ConflictException({
        code: 'storage_object_key_invalid',
        message: 'objectKey no válido para lifecycle',
      });
    }

    // Si db es TransactionClient, el lock se mantiene hasta COMMIT con UploadAsset.
    if ('$executeRaw' in db) {
      await advisoryLockStorageObject(db as Prisma.TransactionClient, objectKey);
    }

    const existing = await db.storageObjectLifecycle.findUnique({
      where: { objectKey },
      select: { status: true },
    });
    if (existing) {
      if (existing.status !== StorageObjectLifecycleStatus.ACTIVE) {
        throw new ConflictException({
          code: 'storage_object_not_reusable',
          message: 'objectKey no reutilizable',
          status: existing.status,
        });
      }
      return;
    }

    await db.storageObjectLifecycle.create({
      data: {
        objectKey,
        status: StorageObjectLifecycleStatus.ACTIVE,
        ownerUserId: params.ownerUserId,
        folder: params.folder || folderFromObjectKey(objectKey),
      },
    });
  }

  /**
   * Gate de lectura (sin lock). Preferir `runWithAttachGate` / `lockAndAssert`
   * cuando se persiste una referencia nueva.
   */
  async assertAttachable(
    db: LifecycleDb,
    urlOrKey: string | null | undefined,
  ): Promise<void> {
    return assertStorageObjectAttachable(db, urlOrKey);
  }

  async lockAndAssert(
    tx: Prisma.TransactionClient,
    urlOrKey: string | null | undefined,
  ): Promise<string | null> {
    return lockAndAssertAttachable(tx, urlOrKey);
  }

  /**
   * assert + advisory lock + persistencia en la misma TX.
   */
  async runWithAttachGate<T>(
    urls: Array<string | null | undefined>,
    write: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return runWithStorageAttachGate(this.prisma, urls, write);
  }

  /** Marca PENDING_DELETE (idempotente). No revierte DELETING/DELETED. */
  async markPendingDelete(
    db: LifecycleDb,
    objectKey: string,
    jobId?: string | null,
  ): Promise<StorageObjectLifecycleStatus> {
    const key = objectKey.replace(/^\//, '').trim();
    const now = new Date();
    const existing = await db.storageObjectLifecycle.findUnique({
      where: { objectKey: key },
    });

    if (!existing) {
      await db.storageObjectLifecycle.create({
        data: {
          objectKey: key,
          status: StorageObjectLifecycleStatus.PENDING_DELETE,
          folder: folderFromObjectKey(key),
          pendingDeleteAt: now,
          lastJobId: jobId ?? null,
        },
      });
      return StorageObjectLifecycleStatus.PENDING_DELETE;
    }

    if (
      existing.status === StorageObjectLifecycleStatus.DELETED ||
      existing.status === StorageObjectLifecycleStatus.DELETING
    ) {
      return existing.status;
    }

    if (existing.status === StorageObjectLifecycleStatus.PENDING_DELETE) {
      if (jobId) {
        await db.storageObjectLifecycle.update({
          where: { objectKey: key },
          data: { lastJobId: jobId },
        });
      }
      return StorageObjectLifecycleStatus.PENDING_DELETE;
    }

    await db.storageObjectLifecycle.update({
      where: { objectKey: key },
      data: {
        status: StorageObjectLifecycleStatus.PENDING_DELETE,
        pendingDeleteAt: now,
        lastJobId: jobId ?? existing.lastJobId,
      },
    });
    return StorageObjectLifecycleStatus.PENDING_DELETE;
  }

  /**
   * TX corta: lock + (caller re-scan refs bajo el mismo lock) → DELETING.
   * No llamar con TX abierta hacia R2.
   */
  async transitionToDeleting(
    tx: Prisma.TransactionClient,
    objectKey: string,
    jobId: string,
  ): Promise<'ok' | 'already_deleting' | 'already_deleted' | 'not_pending'> {
    const key = objectKey.replace(/^\//, '').trim();
    await advisoryLockStorageObject(tx, key);

    const row = await tx.storageObjectLifecycle.findUnique({
      where: { objectKey: key },
    });

    if (!row) {
      await tx.storageObjectLifecycle.create({
        data: {
          objectKey: key,
          status: StorageObjectLifecycleStatus.DELETING,
          folder: folderFromObjectKey(key),
          deletingAt: new Date(),
          pendingDeleteAt: new Date(),
          lastJobId: jobId,
        },
      });
      return 'ok';
    }

    if (row.status === StorageObjectLifecycleStatus.DELETED) return 'already_deleted';
    if (row.status === StorageObjectLifecycleStatus.DELETING) {
      await tx.storageObjectLifecycle.update({
        where: { objectKey: key },
        data: { lastJobId: jobId },
      });
      return 'already_deleting';
    }
    if (row.status !== StorageObjectLifecycleStatus.PENDING_DELETE) {
      return 'not_pending';
    }

    await tx.storageObjectLifecycle.update({
      where: { objectKey: key },
      data: {
        status: StorageObjectLifecycleStatus.DELETING,
        deletingAt: new Date(),
        lastJobId: jobId,
      },
    });
    return 'ok';
  }

  /**
   * Lock + re-scan de refs + transición DELETING en la misma TX.
   * Si aún hay refs → no pasa a DELETING (caller marca DEFERRED).
   */
  async transitionToDeletingIfUnreferenced(
    tx: Prisma.TransactionClient,
    objectKey: string,
    jobId: string,
    findLiveRef: (key: string) => Promise<string | null>,
  ): Promise<
    | { outcome: 'ok' | 'already_deleting' | 'already_deleted' | 'not_pending' }
    | { outcome: 'still_referenced'; reason: string }
  > {
    const key = objectKey.replace(/^\//, '').trim();
    await advisoryLockStorageObject(tx, key);

    const liveReason = await findLiveRef(key);
    if (liveReason) {
      return { outcome: 'still_referenced', reason: liveReason };
    }

    // Ya bajo lock: no volver a tomar lock en transitionToDeleting.
    const row = await tx.storageObjectLifecycle.findUnique({
      where: { objectKey: key },
    });

    if (!row) {
      await tx.storageObjectLifecycle.create({
        data: {
          objectKey: key,
          status: StorageObjectLifecycleStatus.DELETING,
          folder: folderFromObjectKey(key),
          deletingAt: new Date(),
          pendingDeleteAt: new Date(),
          lastJobId: jobId,
        },
      });
      return { outcome: 'ok' };
    }

    if (row.status === StorageObjectLifecycleStatus.DELETED) {
      return { outcome: 'already_deleted' };
    }
    if (row.status === StorageObjectLifecycleStatus.DELETING) {
      await tx.storageObjectLifecycle.update({
        where: { objectKey: key },
        data: { lastJobId: jobId },
      });
      return { outcome: 'already_deleting' };
    }
    if (row.status !== StorageObjectLifecycleStatus.PENDING_DELETE) {
      return { outcome: 'not_pending' };
    }

    await tx.storageObjectLifecycle.update({
      where: { objectKey: key },
      data: {
        status: StorageObjectLifecycleStatus.DELETING,
        deletingAt: new Date(),
        lastJobId: jobId,
      },
    });
    return { outcome: 'ok' };
  }

  /** Tras DeleteObject OK/404. Nunca vuelve a ACTIVE. */
  async markDeleted(
    tx: Prisma.TransactionClient,
    objectKey: string,
    jobId: string,
  ): Promise<void> {
    const key = objectKey.replace(/^\//, '').trim();
    await advisoryLockStorageObject(tx, key);
    const row = await tx.storageObjectLifecycle.findUnique({
      where: { objectKey: key },
    });
    if (!row) {
      await tx.storageObjectLifecycle.create({
        data: {
          objectKey: key,
          status: StorageObjectLifecycleStatus.DELETED,
          folder: folderFromObjectKey(key),
          deletedAt: new Date(),
          deletingAt: new Date(),
          lastJobId: jobId,
        },
      });
      return;
    }
    if (row.status === StorageObjectLifecycleStatus.DELETED) return;
    // DELETING → DELETED; también PENDING_DELETE por carrera rara post-404
    await tx.storageObjectLifecycle.update({
      where: { objectKey: key },
      data: {
        status: StorageObjectLifecycleStatus.DELETED,
        deletedAt: new Date(),
        lastJobId: jobId,
      },
    });
  }
}

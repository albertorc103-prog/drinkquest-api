import { ConflictException } from '@nestjs/common';
import { StorageObjectLifecycleStatus } from '@prisma/client';
import {
  assertStorageObjectAttachable,
  StorageObjectLifecycleService,
} from './storage-object-lifecycle.service';

describe('StorageObjectLifecycleService (SEC-7A-09)', () => {
  const prevEnforce = process.env.STORAGE_LIFECYCLE_ENFORCE;

  afterEach(() => {
    process.env.STORAGE_LIFECYCLE_ENFORCE = prevEnforce;
  });

  function buildDb(row: { status: StorageObjectLifecycleStatus } | null = null) {
    return {
      storageObjectLifecycle: {
        findUnique: jest.fn().mockResolvedValue(row),
        create: jest.fn().mockResolvedValue({}),
        update: jest.fn().mockResolvedValue({}),
      },
      $executeRaw: jest.fn().mockResolvedValue(undefined),
    };
  }

  it('assertAttachable: ACTIVE permite attach', async () => {
    process.env.STORAGE_LIFECYCLE_ENFORCE = '1';
    const db = buildDb({ status: StorageObjectLifecycleStatus.ACTIVE });
    await expect(
      assertStorageObjectAttachable(db as any, 'avatars/u1/uuid.jpg'),
    ).resolves.toBeUndefined();
  });

  it('assertAttachable: PENDING_DELETE/DELETING/DELETED → ConflictException', async () => {
    process.env.STORAGE_LIFECYCLE_ENFORCE = '1';
    for (const status of [
      StorageObjectLifecycleStatus.PENDING_DELETE,
      StorageObjectLifecycleStatus.DELETING,
      StorageObjectLifecycleStatus.DELETED,
    ]) {
      const db = buildDb({ status });
      await expect(
        assertStorageObjectAttachable(db as any, 'https://cdn.example/avatars/u1/uuid.jpg'),
      ).rejects.toBeInstanceOf(ConflictException);
    }
  });

  it('assertAttachable: URL externa no parseable → no-op', async () => {
    process.env.STORAGE_LIFECYCLE_ENFORCE = '1';
    const db = buildDb({ status: StorageObjectLifecycleStatus.DELETED });
    await expect(
      assertStorageObjectAttachable(db as any, 'https://other.cdn/img.png'),
    ).resolves.toBeUndefined();
  });

  it('assertAttachable: legacy sin fila lifecycle → permite', async () => {
    process.env.STORAGE_LIFECYCLE_ENFORCE = '1';
    const db = buildDb(null);
    await expect(
      assertStorageObjectAttachable(db as any, 'feed/u1/uuid.jpg'),
    ).resolves.toBeUndefined();
  });

  it('assertAttachable: enforce=0 aún rechaza DELETING/DELETED', async () => {
    process.env.STORAGE_LIFECYCLE_ENFORCE = '0';
    for (const status of [
      StorageObjectLifecycleStatus.DELETING,
      StorageObjectLifecycleStatus.DELETED,
    ]) {
      const db = buildDb({ status });
      await expect(
        assertStorageObjectAttachable(db as any, 'avatars/u1/uuid.jpg'),
      ).rejects.toBeInstanceOf(ConflictException);
    }
  });

  it('assertAttachable: enforce=0 permite PENDING_DELETE', async () => {
    process.env.STORAGE_LIFECYCLE_ENFORCE = '0';
    const db = buildDb({ status: StorageObjectLifecycleStatus.PENDING_DELETE });
    await expect(
      assertStorageObjectAttachable(db as any, 'avatars/u1/uuid.jpg'),
    ).resolves.toBeUndefined();
  });

  it('ensureActiveOnUpload rechaza reutilización DELETED', async () => {
    const db = buildDb({ status: StorageObjectLifecycleStatus.DELETED });
    const svc = new StorageObjectLifecycleService({} as any);
    await expect(
      svc.ensureActiveOnUpload(db as any, {
        objectKey: 'avatars/u1/uuid.jpg',
        ownerUserId: 'u1',
        folder: 'avatars',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('markPendingDelete no revierte DELETING a ACTIVE ni PENDING', async () => {
    const db = buildDb({ status: StorageObjectLifecycleStatus.DELETING });
    db.storageObjectLifecycle.findUnique = jest.fn().mockResolvedValue({
      status: StorageObjectLifecycleStatus.DELETING,
      lastJobId: null,
    });
    const svc = new StorageObjectLifecycleService({} as any);
    const status = await svc.markPendingDelete(db as any, 'avatars/u1/uuid.jpg', 'job-1');
    expect(status).toBe(StorageObjectLifecycleStatus.DELETING);
    expect(db.storageObjectLifecycle.update).not.toHaveBeenCalled();
  });

  it('transitionToDeleting: PENDING_DELETE → DELETING bajo lock', async () => {
    const db: any = buildDb(null);
    db.storageObjectLifecycle.findUnique = jest.fn().mockResolvedValue({
      status: StorageObjectLifecycleStatus.PENDING_DELETE,
      lastJobId: null,
    });
    const svc = new StorageObjectLifecycleService({} as any);
    const r = await svc.transitionToDeleting(db, 'avatars/u1/uuid.jpg', 'job-1');
    expect(r).toBe('ok');
    expect(db.$executeRaw).toHaveBeenCalled();
    expect(db.storageObjectLifecycle.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: StorageObjectLifecycleStatus.DELETING }),
      }),
    );
  });

  it('markDeleted: nunca escribe ACTIVE', async () => {
    const db: any = buildDb(null);
    db.storageObjectLifecycle.findUnique = jest.fn().mockResolvedValue({
      status: StorageObjectLifecycleStatus.DELETING,
    });
    const svc = new StorageObjectLifecycleService({} as any);
    await svc.markDeleted(db, 'avatars/u1/uuid.jpg', 'job-1');
    expect(db.storageObjectLifecycle.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: StorageObjectLifecycleStatus.DELETED }),
      }),
    );
  });
});

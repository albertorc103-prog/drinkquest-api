import { ConflictException } from '@nestjs/common';
import { StorageDeletionJobStatus, StorageObjectLifecycleStatus } from '@prisma/client';
import {
  assertStorageObjectAttachable,
  canonicalStorageKeysSorted,
  canonicalStorageObjectKey,
  runWithStorageAttachGate,
  StorageObjectLifecycleService,
} from './storage-object-lifecycle.service';
import { StorageDeletionService } from './storage-deletion.service';

describe('SEC-7A-09 adversarial (D.12.3)', () => {
  const prevEnforce = process.env.STORAGE_LIFECYCLE_ENFORCE;

  afterEach(() => {
    process.env.STORAGE_LIFECYCLE_ENFORCE = prevEnforce;
  });

  it('claves y URLs equivalentes → misma objectKey canónica', () => {
    const key = 'avatars/u1/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jpg';
    expect(canonicalStorageObjectKey(key)).toBe(key);
    expect(
      canonicalStorageObjectKey(`https://cdn.example/${key}`),
    ).toBe(key);
    expect(
      canonicalStorageObjectKey(`https://cdn.example/${key}?x=1`),
    ).toBe(key);
    expect(
      canonicalStorageKeysSorted([
        `https://cdn.example/feed/u1/b.jpg`,
        'avatars/u1/a.jpg',
        'feed/u1/b.jpg',
      ]),
    ).toEqual(['avatars/u1/a.jpg', 'feed/u1/b.jpg']);
  });

  it('runWithAttachGate: lock lex-ordenado + assert + write en la misma TX', async () => {
    process.env.STORAGE_LIFECYCLE_ENFORCE = '1';
    const lockOrder: string[] = [];
    const tx: any = {
      $executeRaw: jest.fn(async () => {
        lockOrder.push('lock');
      }),
      storageObjectLifecycle: {
        findUnique: jest.fn(async ({ where }: any) => {
          lockOrder.push(`assert:${where.objectKey}`);
          return { status: StorageObjectLifecycleStatus.ACTIVE };
        }),
      },
      user: {
        update: jest.fn(async () => {
          lockOrder.push('persist');
          return { id: 'u1' };
        }),
      },
    };
    const prisma: any = {
      $transaction: jest.fn(async (fn: any) => fn(tx)),
    };

    await runWithStorageAttachGate(
      prisma,
      ['feed/u1/z.jpg', 'avatars/u1/a.jpg', 'https://cdn.example/avatars/u1/a.jpg'],
      async (inner) => inner.user.update({ where: { id: 'u1' }, data: {} }),
    );

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(2); // a then z
    expect(lockOrder).toEqual([
      'lock',
      'assert:avatars/u1/a.jpg',
      'lock',
      'assert:feed/u1/z.jpg',
      'persist',
    ]);
  });

  it('writer no puede adjuntar DELETING aunque enforce=0', async () => {
    process.env.STORAGE_LIFECYCLE_ENFORCE = '0';
    const db = {
      storageObjectLifecycle: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ status: StorageObjectLifecycleStatus.DELETING }),
      },
    };
    await expect(
      assertStorageObjectAttachable(db as any, 'avatars/u1/x.jpg'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('writer no puede adjuntar DELETED aunque enforce=0 (no resucita)', async () => {
    process.env.STORAGE_LIFECYCLE_ENFORCE = '0';
    const db = {
      storageObjectLifecycle: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ status: StorageObjectLifecycleStatus.DELETED }),
      },
    };
    await expect(
      assertStorageObjectAttachable(db as any, 'avatars/u1/x.jpg'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('enforce=0 permite PENDING_DELETE (rollback writers) pero DELETING sigue bloqueado', async () => {
    process.env.STORAGE_LIFECYCLE_ENFORCE = '0';
    const pending = {
      storageObjectLifecycle: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ status: StorageObjectLifecycleStatus.PENDING_DELETE }),
      },
    };
    await expect(
      assertStorageObjectAttachable(pending as any, 'avatars/u1/x.jpg'),
    ).resolves.toBeUndefined();
  });

  it('legacy sin fila lifecycle sigue válido (no bloquea referencias existentes)', async () => {
    process.env.STORAGE_LIFECYCLE_ENFORCE = '1';
    const db = {
      storageObjectLifecycle: { findUnique: jest.fn().mockResolvedValue(null) },
    };
    await expect(
      assertStorageObjectAttachable(db as any, 'avatars/u1/legacy.jpg'),
    ).resolves.toBeUndefined();
  });

  it('ensureActiveOnUpload rechaza reutilizar clave DELETED', async () => {
    const db: any = {
      $executeRaw: jest.fn(),
      storageObjectLifecycle: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ status: StorageObjectLifecycleStatus.DELETED }),
        create: jest.fn(),
      },
    };
    const svc = new StorageObjectLifecycleService({} as any);
    await expect(
      svc.ensureActiveOnUpload(db, {
        objectKey: 'avatars/u1/uuid.jpg',
        ownerUserId: 'u1',
        folder: 'avatars',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(db.storageObjectLifecycle.create).not.toHaveBeenCalled();
  });

  it('transitionToDeletingIfUnreferenced: refs vivas bajo lock → still_referenced (no DELETING)', async () => {
    const tx: any = {
      $executeRaw: jest.fn(),
      storageObjectLifecycle: {
        findUnique: jest.fn(),
        update: jest.fn(),
        create: jest.fn(),
      },
    };
    const svc = new StorageObjectLifecycleService({} as any);
    const r = await svc.transitionToDeletingIfUnreferenced(
      tx,
      'avatars/u1/shared.jpg',
      'job-1',
      async () => 'user_avatar',
    );
    expect(r).toEqual({ outcome: 'still_referenced', reason: 'user_avatar' });
    expect(tx.storageObjectLifecycle.update).not.toHaveBeenCalled();
    expect(tx.$executeRaw).toHaveBeenCalled();
  });

  it('timeout ambiguo R2: DELETING permanece; markDeleted no corre', async () => {
    const emptyFirst = () => jest.fn().mockResolvedValue(null);
    const prisma: any = {
      storageDeletionJob: {
        findMany: jest.fn().mockResolvedValue([{ id: 'job-t' }]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUnique: jest.fn().mockResolvedValue({
          id: 'job-t',
          objectKey: 'avatars/user-1/a.jpg',
          formerUserId: 'user-1',
          attempts: 0,
        }),
        update: jest.fn(),
        count: jest.fn().mockResolvedValue(1),
      },
      uploadAsset: { findFirst: emptyFirst() },
      drink: { findFirst: emptyFirst() },
      user: { findFirst: emptyFirst() },
      bar: { findFirst: emptyFirst() },
      barPromotion: { findFirst: emptyFirst() },
      barSpecialDrink: { findFirst: emptyFirst() },
      barVenueEvent: { findFirst: emptyFirst() },
      barRooftopPackage: { findFirst: emptyFirst() },
      globalEvent: { findFirst: emptyFirst() },
      feedPost: { findFirst: emptyFirst() },
      chatMessage: { findFirst: emptyFirst() },
      chatRoom: { findFirst: emptyFirst() },
      magazineEditorial: { findFirst: emptyFirst() },
      barMissionMedalVersion: { findFirst: emptyFirst() },
      barMedalDesignProposal: { findFirst: emptyFirst() },
      subscriptionCancellationJob: { count: jest.fn().mockResolvedValue(0) },
      accountDeletionAudit: { updateMany: jest.fn() },
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
    };
    const lifecycle = {
      markPendingDelete: jest.fn(),
      transitionToDeletingIfUnreferenced: jest
        .fn()
        .mockResolvedValue({ outcome: 'ok' }),
      markDeleted: jest.fn(),
    };
    const storage = {
      deleteObject: jest.fn().mockRejectedValue(new Error('timeout ambiguous')),
    };
    const service = new StorageDeletionService(
      prisma as any,
      storage as any,
      lifecycle as any,
    );
    (service as any).running = false;
    const result = await service.processPendingBatch();
    expect(result.failed).toBe(1);
    expect(lifecycle.markDeleted).not.toHaveBeenCalled();
    expect(prisma.storageDeletionJob.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: StorageDeletionJobStatus.FAILED,
        }),
      }),
    );
  });

  it('dos workers: claim count=0 → segundo no DeleteObject', async () => {
    const emptyFirst = () => jest.fn().mockResolvedValue(null);
    const prisma: any = {
      storageDeletionJob: {
        findMany: jest.fn().mockResolvedValue([{ id: 'job-1' }]),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        findUnique: jest.fn(),
        update: jest.fn(),
        count: jest.fn().mockResolvedValue(0),
      },
      uploadAsset: { findFirst: emptyFirst() },
      drink: { findFirst: emptyFirst() },
      user: { findFirst: emptyFirst() },
      bar: { findFirst: emptyFirst() },
      barPromotion: { findFirst: emptyFirst() },
      barSpecialDrink: { findFirst: emptyFirst() },
      barVenueEvent: { findFirst: emptyFirst() },
      barRooftopPackage: { findFirst: emptyFirst() },
      globalEvent: { findFirst: emptyFirst() },
      feedPost: { findFirst: emptyFirst() },
      chatMessage: { findFirst: emptyFirst() },
      chatRoom: { findFirst: emptyFirst() },
      magazineEditorial: { findFirst: emptyFirst() },
      barMissionMedalVersion: { findFirst: emptyFirst() },
      barMedalDesignProposal: { findFirst: emptyFirst() },
      subscriptionCancellationJob: { count: jest.fn().mockResolvedValue(0) },
      accountDeletionAudit: { updateMany: jest.fn() },
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
    };
    const storage = { deleteObject: jest.fn() };
    const lifecycle = {
      transitionToDeletingIfUnreferenced: jest.fn(),
      markDeleted: jest.fn(),
      markPendingDelete: jest.fn(),
    };
    const service = new StorageDeletionService(
      prisma as any,
      storage as any,
      lifecycle as any,
    );
    (service as any).running = false;
    const result = await service.processPendingBatch();
    expect(result.processed).toBe(0);
    expect(storage.deleteObject).not.toHaveBeenCalled();
    expect(lifecycle.transitionToDeletingIfUnreferenced).not.toHaveBeenCalled();
  });

  it('writer antes del worker: still_referenced bajo lock → DEFERRED (archivo compartido)', async () => {
    const emptyFirst = () => jest.fn().mockResolvedValue(null);
    const prisma: any = {
      storageDeletionJob: {
        findMany: jest.fn().mockResolvedValue([{ id: 'job-share' }]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUnique: jest.fn().mockResolvedValue({
          id: 'job-share',
          objectKey: 'promotions/user-1/shared.jpg',
          formerUserId: 'user-1',
          attempts: 0,
        }),
        update: jest.fn(),
        count: jest.fn().mockResolvedValue(1),
      },
      uploadAsset: { findFirst: emptyFirst() },
      drink: { findFirst: emptyFirst() },
      user: { findFirst: emptyFirst() },
      bar: { findFirst: emptyFirst() },
      barPromotion: { findFirst: jest.fn().mockResolvedValue({ id: 'promo-1' }) },
      barSpecialDrink: { findFirst: emptyFirst() },
      barVenueEvent: { findFirst: emptyFirst() },
      barRooftopPackage: { findFirst: emptyFirst() },
      globalEvent: { findFirst: emptyFirst() },
      feedPost: { findFirst: emptyFirst() },
      chatMessage: { findFirst: emptyFirst() },
      chatRoom: { findFirst: emptyFirst() },
      magazineEditorial: { findFirst: emptyFirst() },
      barMissionMedalVersion: { findFirst: emptyFirst() },
      barMedalDesignProposal: { findFirst: emptyFirst() },
      subscriptionCancellationJob: { count: jest.fn().mockResolvedValue(0) },
      accountDeletionAudit: { updateMany: jest.fn() },
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
    };
    const lifecycle = {
      markPendingDelete: jest.fn().mockResolvedValue('PENDING_DELETE'),
      transitionToDeletingIfUnreferenced: jest.fn(
        async (
          _tx: unknown,
          key: string,
          _jobId: string,
          findLive: (k: string) => Promise<string | null>,
        ) => {
          const reason = await findLive(key);
          if (reason) return { outcome: 'still_referenced', reason };
          return { outcome: 'ok' };
        },
      ),
      markDeleted: jest.fn(),
    };
    const storage = { deleteObject: jest.fn() };
    const service = new StorageDeletionService(
      prisma as any,
      storage as any,
      lifecycle as any,
    );
    (service as any).running = false;
    const result = await service.processPendingBatch();
    expect(result.failed).toBe(1);
    expect(storage.deleteObject).not.toHaveBeenCalled();
    expect(prisma.storageDeletionJob.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: StorageDeletionJobStatus.DEFERRED,
          lastError: 'still_referenced:bar_promotion',
        }),
      }),
    );
  });

  it('DEFERRED permanece elegible: claim incluye DEFERRED', async () => {
    const emptyFirst = () => jest.fn().mockResolvedValue(null);
    const prisma: any = {
      storageDeletionJob: {
        findMany: jest.fn().mockResolvedValue([{ id: 'job-def' }]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUnique: jest.fn().mockResolvedValue({
          id: 'job-def',
          objectKey: 'avatars/user-1/a.jpg',
          formerUserId: 'user-1',
          attempts: 2,
        }),
        update: jest.fn(),
        count: jest.fn().mockResolvedValue(0),
      },
      uploadAsset: { findFirst: emptyFirst() },
      drink: { findFirst: emptyFirst() },
      user: { findFirst: emptyFirst() },
      bar: { findFirst: emptyFirst() },
      barPromotion: { findFirst: emptyFirst() },
      barSpecialDrink: { findFirst: emptyFirst() },
      barVenueEvent: { findFirst: emptyFirst() },
      barRooftopPackage: { findFirst: emptyFirst() },
      globalEvent: { findFirst: emptyFirst() },
      feedPost: { findFirst: emptyFirst() },
      chatMessage: { findFirst: emptyFirst() },
      chatRoom: { findFirst: emptyFirst() },
      magazineEditorial: { findFirst: emptyFirst() },
      barMissionMedalVersion: { findFirst: emptyFirst() },
      barMedalDesignProposal: { findFirst: emptyFirst() },
      subscriptionCancellationJob: { count: jest.fn().mockResolvedValue(0) },
      accountDeletionAudit: { updateMany: jest.fn() },
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
    };
    const lifecycle = {
      markPendingDelete: jest.fn(),
      transitionToDeletingIfUnreferenced: jest
        .fn()
        .mockResolvedValue({ outcome: 'ok' }),
      markDeleted: jest.fn().mockResolvedValue(undefined),
    };
    const storage = {
      deleteObject: jest.fn().mockResolvedValue({ deleted: true }),
    };
    const service = new StorageDeletionService(
      prisma as any,
      storage as any,
      lifecycle as any,
    );
    (service as any).running = false;
    await service.processPendingBatch();
    expect(prisma.storageDeletionJob.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: {
            in: [
              StorageDeletionJobStatus.PENDING,
              StorageDeletionJobStatus.FAILED,
              StorageDeletionJobStatus.DEFERRED,
            ],
          },
        }),
      }),
    );
    expect(storage.deleteObject).toHaveBeenCalled();
  });
});

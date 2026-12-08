import { StorageDeletionJobStatus } from '@prisma/client';
import { StorageDeletionService } from './storage-deletion.service';

function buildLifecycle() {
  return {
    markPendingDelete: jest.fn().mockResolvedValue('PENDING_DELETE'),
    transitionToDeleting: jest.fn().mockResolvedValue('ok'),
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
    markDeleted: jest.fn().mockResolvedValue(undefined),
    assertAttachable: jest.fn(),
    ensureActiveOnUpload: jest.fn(),
  };
}

function buildPrisma(overrides: {
  candidates?: Array<{ id: string }>;
  claimedJob?: {
    id: string;
    objectKey: string;
    formerUserId: string | null;
    attempts: number;
  } | null;
  claimCount?: number;
  pendingCount?: number;
}) {
  const claimedJob =
    overrides.claimedJob === undefined
      ? {
          id: 'job-1',
          objectKey: 'avatars/user-1/a.jpg',
          formerUserId: 'user-1',
          attempts: 1,
        }
      : overrides.claimedJob;

  const emptyFirst = () => jest.fn().mockResolvedValue(null);
  const prisma: any = {
    storageDeletionJob: {
      findMany: jest.fn().mockResolvedValue(overrides.candidates ?? [{ id: 'job-1' }]),
      updateMany: jest.fn().mockResolvedValue({ count: overrides.claimCount ?? 1 }),
      findUnique: jest.fn().mockResolvedValue(claimedJob),
      update: jest.fn(),
      count: jest.fn().mockResolvedValue(overrides.pendingCount ?? 0),
      create: jest.fn().mockResolvedValue({ id: 'job-1' }),
    },
    storageObjectLifecycle: {
      findUnique: emptyFirst(),
      create: jest.fn(),
      update: jest.fn(),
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
    subscriptionCancellationJob: {
      count: jest.fn().mockResolvedValue(0),
    },
    accountDeletionAudit: {
      updateMany: jest.fn(),
    },
    $executeRaw: jest.fn().mockResolvedValue(undefined),
    $transaction: jest.fn(async (fn: any) => fn(prisma)),
  };
  return prisma;
}

describe('StorageDeletionService', () => {
  it('16. claim atómico + COMPLETED tras deleteObject exitoso (DELETING→DELETED)', async () => {
    const prisma = buildPrisma({});
    const storage = {
      deleteObject: jest.fn().mockResolvedValue({ deleted: true }),
    };
    const lifecycle = buildLifecycle();
    const service = new StorageDeletionService(prisma as any, storage as any, lifecycle as any);
    (service as any).running = false;

    const result = await service.processPendingBatch();
    expect(result.processed).toBe(1);
    expect(lifecycle.transitionToDeletingIfUnreferenced).toHaveBeenCalled();
    expect(storage.deleteObject).toHaveBeenCalledWith('avatars/user-1/a.jpg');
    expect(lifecycle.markDeleted).toHaveBeenCalled();
    expect(prisma.accountDeletionAudit.updateMany).toHaveBeenCalled();
  });

  it('16b. ante fallo de storage incrementa attempts y deja FAILED; lifecycle permanece DELETING', async () => {
    const prisma = buildPrisma({
      claimedJob: {
        id: 'job-2',
        objectKey: 'feed/user-1/x.jpg',
        formerUserId: 'user-1',
        attempts: 0,
      },
    });
    const storage = {
      deleteObject: jest.fn().mockRejectedValue(new Error('S3 down')),
    };
    const lifecycle = buildLifecycle();
    const service = new StorageDeletionService(prisma as any, storage as any, lifecycle as any);
    (service as any).running = false;

    const result = await service.processPendingBatch();
    expect(result.failed).toBe(1);
    expect(lifecycle.transitionToDeletingIfUnreferenced).toHaveBeenCalled();
    expect(lifecycle.markDeleted).not.toHaveBeenCalled();
    expect(prisma.storageDeletionJob.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: StorageDeletionJobStatus.FAILED,
          nextAttemptAt: expect.any(Date),
        }),
      }),
    );
  });

  it('16c. tras MAX_ATTEMPTS marca ABANDONED y NO cierra auditoría', async () => {
    const prisma = buildPrisma({
      claimedJob: {
        id: 'job-3',
        objectKey: 'chat/user-1/y.jpg',
        formerUserId: 'user-1',
        attempts: 7,
      },
      pendingCount: 0,
    });
    prisma.storageDeletionJob.count = jest
      .fn()
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(1);
    const storage = {
      deleteObject: jest.fn().mockRejectedValue(new Error('permanent')),
    };
    const lifecycle = buildLifecycle();
    const service = new StorageDeletionService(prisma as any, storage as any, lifecycle as any);
    (service as any).running = false;

    const result = await service.processPendingBatch();
    expect(result.abandoned).toBe(1);
    expect(prisma.accountDeletionAudit.updateMany).not.toHaveBeenCalled();
  });

  it('16d. no procesa si otro worker ya reclamó el job', async () => {
    const prisma = buildPrisma({ claimCount: 0 });
    const storage = { deleteObject: jest.fn() };
    const lifecycle = buildLifecycle();
    const service = new StorageDeletionService(prisma as any, storage as any, lifecycle as any);
    (service as any).running = false;

    const result = await service.processPendingBatch();
    expect(result.processed).toBe(0);
    expect(storage.deleteObject).not.toHaveBeenCalled();
  });

  it('C.4: objectKey inválido/externo → ABANDONED sin deleteObject', async () => {
    const prisma = buildPrisma({
      claimedJob: {
        id: 'job-bad',
        objectKey: 'https://evil.example/x.jpg',
        formerUserId: 'user-1',
        attempts: 0,
      },
    });
    const storage = { deleteObject: jest.fn() };
    const lifecycle = buildLifecycle();
    const service = new StorageDeletionService(prisma as any, storage as any, lifecycle as any);
    (service as any).running = false;

    const result = await service.processPendingBatch();
    expect(result.abandoned).toBe(1);
    expect(storage.deleteObject).not.toHaveBeenCalled();
  });

  it('D.12.2: UploadAsset aún referenciado → DEFERRED (no COMPLETED)', async () => {
    const prisma = buildPrisma({
      claimedJob: {
        id: 'job-ref',
        objectKey: 'promotions/user-1/uuid.jpg',
        formerUserId: 'user-1',
        attempts: 0,
      },
    });
    prisma.uploadAsset.findFirst.mockResolvedValue({ id: 'asset-1' });
    const storage = { deleteObject: jest.fn() };
    const lifecycle = buildLifecycle();
    const service = new StorageDeletionService(prisma as any, storage as any, lifecycle as any);
    (service as any).running = false;

    const result = await service.processPendingBatch();
    expect(result.failed).toBe(1);
    expect(storage.deleteObject).not.toHaveBeenCalled();
    expect(lifecycle.markPendingDelete).toHaveBeenCalled();
    expect(prisma.storageDeletionJob.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: StorageDeletionJobStatus.DEFERRED,
          lastError: 'still_referenced:upload_asset',
        }),
      }),
    );
  });

  it('D.12.2: ref viva Drink → DEFERRED still_referenced', async () => {
    const prisma = buildPrisma({
      claimedJob: {
        id: 'job-drink',
        objectKey: 'drinks/user-1/uuid.png',
        formerUserId: 'user-1',
        attempts: 0,
      },
    });
    prisma.drink.findFirst.mockResolvedValue({ id: 'drink-1' });
    const storage = { deleteObject: jest.fn() };
    const lifecycle = buildLifecycle();
    const service = new StorageDeletionService(prisma as any, storage as any, lifecycle as any);
    (service as any).running = false;

    const result = await service.processPendingBatch();
    expect(result.failed).toBe(1);
    expect(storage.deleteObject).not.toHaveBeenCalled();
    expect(prisma.storageDeletionJob.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: StorageDeletionJobStatus.DEFERRED,
          lastError: 'still_referenced:drink_catalog',
        }),
      }),
    );
  });

  it('D.12.2: ChatRoom cover referenciado → DEFERRED', async () => {
    const prisma = buildPrisma({
      claimedJob: {
        id: 'job-room',
        objectKey: 'chat/user-1/cover.jpg',
        formerUserId: 'user-1',
        attempts: 0,
      },
    });
    prisma.chatRoom.findFirst.mockResolvedValue({ id: 'room-1' });
    const storage = { deleteObject: jest.fn() };
    const lifecycle = buildLifecycle();
    const service = new StorageDeletionService(prisma as any, storage as any, lifecycle as any);
    (service as any).running = false;

    const result = await service.processPendingBatch();
    expect(result.failed).toBe(1);
    expect(prisma.storageDeletionJob.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          lastError: 'still_referenced:chat_room',
        }),
      }),
    );
  });

  it('C.4.1: objectKey canónico de otro usuario → ABANDONED sin delete', async () => {
    const prisma = buildPrisma({
      claimedJob: {
        id: 'job-scope',
        objectKey: 'avatars/other-user/uuid.jpg',
        formerUserId: 'user-1',
        attempts: 0,
      },
    });
    const storage = { deleteObject: jest.fn() };
    const lifecycle = buildLifecycle();
    const service = new StorageDeletionService(prisma as any, storage as any, lifecycle as any);
    (service as any).running = false;

    const result = await service.processPendingBatch();
    expect(result.abandoned).toBe(1);
    expect(storage.deleteObject).not.toHaveBeenCalled();
  });

  it('C.4/D.12.2: enqueueKeys marca PENDING_DELETE e idempotente P2002', async () => {
    const { Prisma } = await import('@prisma/client');
    const create = jest
      .fn()
      .mockResolvedValueOnce({ id: 'j1' })
      .mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'test' }),
      );
    const tx = {
      storageDeletionJob: {
        create,
        findUnique: jest.fn().mockResolvedValue({ id: 'j-existing' }),
      },
    };
    const lifecycle = buildLifecycle();
    const service = new StorageDeletionService({} as any, {} as any, lifecycle as any);
    const n = await service.enqueueKeys(
      tx as any,
      [
        'avatars/user-1/a.jpg',
        'avatars/user-1/a.jpg',
        'https://evil/x',
        'promotions/user-1/b.jpg',
        '../escape',
      ],
      'user-1',
    );
    expect(n).toBe(1);
    expect(create).toHaveBeenCalledTimes(2);
    expect(lifecycle.markPendingDelete).toHaveBeenCalled();
  });
});

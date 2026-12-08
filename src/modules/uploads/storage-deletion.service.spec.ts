import { StorageDeletionJobStatus } from '@prisma/client';
import { StorageDeletionService } from './storage-deletion.service';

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
          objectKey: 'avatars/a.jpg',
          formerUserId: 'user-1',
          attempts: 1,
        }
      : overrides.claimedJob;

  const emptyFirst = () => jest.fn().mockResolvedValue(null);
  return {
    storageDeletionJob: {
      findMany: jest.fn().mockResolvedValue(overrides.candidates ?? [{ id: 'job-1' }]),
      updateMany: jest.fn().mockResolvedValue({ count: overrides.claimCount ?? 1 }),
      findUnique: jest.fn().mockResolvedValue(claimedJob),
      update: jest.fn(),
      count: jest.fn().mockResolvedValue(overrides.pendingCount ?? 0),
      create: jest.fn(),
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
    subscriptionCancellationJob: {
      count: jest.fn().mockResolvedValue(0),
    },
    accountDeletionAudit: {
      updateMany: jest.fn(),
    },
  };
}

describe('StorageDeletionService', () => {
  it('16. claim atómico + COMPLETED tras deleteObject exitoso', async () => {
    const prisma = buildPrisma({ claimedJob: {
      id: 'job-1',
      objectKey: 'avatars/a.jpg',
      formerUserId: 'user-1',
      attempts: 1,
    }});
    const storage = {
      deleteObject: jest.fn().mockResolvedValue({ deleted: true }),
    };
    const service = new StorageDeletionService(prisma as any, storage as any);
    (service as any).running = false;

    const result = await service.processPendingBatch();
    expect(result.processed).toBe(1);
    expect(prisma.storageDeletionJob.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: StorageDeletionJobStatus.PROCESSING },
      }),
    );
    expect(storage.deleteObject).toHaveBeenCalledWith('avatars/a.jpg');
    expect(prisma.storageDeletionJob.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'job-1' },
        data: expect.objectContaining({ status: StorageDeletionJobStatus.COMPLETED }),
      }),
    );
    expect(prisma.accountDeletionAudit.updateMany).toHaveBeenCalled();
  });

  it('16b. ante fallo de storage incrementa attempts y deja FAILED con backoff', async () => {
    const prisma = buildPrisma({
      claimedJob: {
        id: 'job-2',
        objectKey: 'feed/x.jpg',
        formerUserId: 'user-1',
        attempts: 0,
      },
    });
    const storage = {
      deleteObject: jest.fn().mockRejectedValue(new Error('S3 down')),
    };
    const service = new StorageDeletionService(prisma as any, storage as any);
    (service as any).running = false;

    const result = await service.processPendingBatch();
    expect(result.failed).toBe(1);
    expect(prisma.storageDeletionJob.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: StorageDeletionJobStatus.FAILED,
          nextAttemptAt: expect.any(Date),
        }),
      }),
    );
  });

  it('16c. tras MAX_ATTEMPTS marca ABANDONED y NO cierra auditoría (purga incompleta)', async () => {
    const prisma = buildPrisma({
      claimedJob: {
        id: 'job-3',
        objectKey: 'chat/y.jpg',
        formerUserId: 'user-1',
        attempts: 7,
      },
      pendingCount: 0,
    });
    // pending=0, abandoned=1 → retención de auditoría
    prisma.storageDeletionJob.count = jest
      .fn()
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(1);
    const storage = {
      deleteObject: jest.fn().mockRejectedValue(new Error('permanent')),
    };
    const service = new StorageDeletionService(prisma as any, storage as any);
    (service as any).running = false;

    const result = await service.processPendingBatch();
    expect(result.abandoned).toBe(1);
    expect(prisma.storageDeletionJob.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: StorageDeletionJobStatus.ABANDONED }),
      }),
    );
    expect(prisma.accountDeletionAudit.updateMany).not.toHaveBeenCalled();
  });

  it('16d. no procesa si otro worker ya reclamó el job', async () => {
    const prisma = buildPrisma({ claimCount: 0 });
    const storage = { deleteObject: jest.fn() };
    const service = new StorageDeletionService(prisma as any, storage as any);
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
    const service = new StorageDeletionService(prisma as any, storage as any);
    (service as any).running = false;

    const result = await service.processPendingBatch();
    expect(result.abandoned).toBe(1);
    expect(storage.deleteObject).not.toHaveBeenCalled();
  });

  it('C.4: UploadAsset aún referenciado → COMPLETED sin borrar físico', async () => {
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
    const service = new StorageDeletionService(prisma as any, storage as any);
    (service as any).running = false;

    const result = await service.processPendingBatch();
    expect(result.processed).toBe(1);
    expect(storage.deleteObject).not.toHaveBeenCalled();
    expect(prisma.storageDeletionJob.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: StorageDeletionJobStatus.COMPLETED,
          lastError: 'skipped_still_referenced:upload_asset',
        }),
      }),
    );
  });

  it('C.4.1: ref viva en catálogo Drink entre rechequeo y delete → skip', async () => {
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
    const service = new StorageDeletionService(prisma as any, storage as any);
    (service as any).running = false;

    const result = await service.processPendingBatch();
    expect(result.processed).toBe(1);
    expect(storage.deleteObject).not.toHaveBeenCalled();
    expect(prisma.storageDeletionJob.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          lastError: 'skipped_still_referenced:drink_catalog',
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
    const service = new StorageDeletionService(prisma as any, storage as any);
    (service as any).running = false;

    const result = await service.processPendingBatch();
    expect(result.abandoned).toBe(1);
    expect(storage.deleteObject).not.toHaveBeenCalled();
    expect(prisma.storageDeletionJob.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: StorageDeletionJobStatus.ABANDONED,
          lastError: 'object_key_owner_scope_mismatch',
        }),
      }),
    );
  });

  it('C.4: enqueueKeys idempotente (P2002) y filtra keys externas', async () => {
    const { Prisma } = await import('@prisma/client');
    const create = jest
      .fn()
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'test' }),
      );
    const tx = { storageDeletionJob: { create } };
    const service = new StorageDeletionService({} as any, {} as any);
    const n = await service.enqueueKeys(
      tx as any,
      [
        'avatars/a.jpg',
        'avatars/a.jpg',
        'https://evil/x',
        'promotions/b.jpg',
        '../escape',
      ],
      'user-1',
    );
    // unique válidas: avatars/a.jpg + promotions/b.jpg; segundo create P2002 no cuenta
    expect(n).toBe(1);
    expect(create).toHaveBeenCalledTimes(2);
  });
});

import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { Role } from '@prisma/client';

const verifyPassword = jest.fn();

jest.mock('../../common/utils/crypto.util', () => ({
  verifyPassword: (...args: unknown[]) => verifyPassword(...args),
}));

import { AccountDeletionService } from './account-deletion.service';

/**
 * Pruebas de concurrencia a nivel de servicio (mocks).
 * No sustituyen una prueba de integridad referencial real en PostgreSQL.
 */
describe('AccountDeletionService concurrency (mocked)', () => {
  beforeEach(() => {
    verifyPassword.mockReset();
    verifyPassword.mockResolvedValue(true);
  });

  it('17. segunda eliminación concurrente falla si el usuario ya no existe', async () => {
    let calls = 0;
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(undefined),
      user: {
        findFirst: jest.fn().mockImplementation(async () => {
          calls += 1;
          if (calls === 1) {
            return {
              id: 'user-1',
              passwordHash: 'h',
              role: Role.USER,
              avatarUrl: null,
            };
          }
          return null;
        }),
        delete: jest.fn().mockResolvedValue({}),
      },
      feedPost: { findMany: jest.fn().mockResolvedValue([]), deleteMany: jest.fn() },
      chatMessage: { findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn() },
      barReservation: { findMany: jest.fn().mockResolvedValue([]), update: jest.fn() },
      messageReaction: { deleteMany: jest.fn() },
      messageRead: { deleteMany: jest.fn() },
      chatParticipant: { deleteMany: jest.fn() },
      chatRoom: { updateMany: jest.fn() },
      placeVisit: { deleteMany: jest.fn() },
      placeReview: { deleteMany: jest.fn() },
      gamificationReward: { deleteMany: jest.fn() },
      uploadAsset: {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn(),
      },
      drink: { findMany: jest.fn().mockResolvedValue([]) },
      globalEvent: { findMany: jest.fn().mockResolvedValue([]) },
      bar: { findUnique: jest.fn() },
      barPromotion: { findMany: jest.fn().mockResolvedValue([]) },
      barSpecialDrink: { findMany: jest.fn().mockResolvedValue([]) },
      barVenueEvent: { findMany: jest.fn().mockResolvedValue([]) },
      barRooftopPackage: { findMany: jest.fn().mockResolvedValue([]) },
      userNotificationPreferences: { deleteMany: jest.fn() },
      promotionAnalyticsEvent: { updateMany: jest.fn() },
      postLike: { deleteMany: jest.fn() },
      postCommentLike: { deleteMany: jest.fn() },
      postComment: { deleteMany: jest.fn() },
      userDrinkUnlock: { deleteMany: jest.fn() },
      drinkHistoryEntry: { deleteMany: jest.fn() },
      userFavoriteDrink: { deleteMany: jest.fn() },
      userMission: { deleteMany: jest.fn() },
      userAchievement: { deleteMany: jest.fn() },
      userBarMissionProgress: { deleteMany: jest.fn() },
      userBarMedal: { deleteMany: jest.fn() },
      userGlobalEventProgress: { deleteMany: jest.fn() },
      userGlobalEventMedal: { deleteMany: jest.fn() },
      notification: { deleteMany: jest.fn() },
      userPromotionActivation: { deleteMany: jest.fn() },
      friendship: { deleteMany: jest.fn() },
      friendRequest: { deleteMany: jest.fn() },
      userBlock: { deleteMany: jest.fn() },
      refreshToken: { updateMany: jest.fn(), deleteMany: jest.fn() },
      deviceToken: { deleteMany: jest.fn() },
      passwordReset: { deleteMany: jest.fn() },
      emailVerification: { deleteMany: jest.fn() },
      report: { updateMany: jest.fn() },
      qrSession: { updateMany: jest.fn() },
      accountDeletionAudit: { create: jest.fn() },
    };

    const prisma = {
      $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    const storageDeletion = { enqueueKeys: jest.fn().mockResolvedValue(0) };
    const accessRevocation = {
      markRevoked: jest.fn().mockResolvedValue(true),
      forceDisconnect: jest.fn(),
      clearRevoked: jest.fn(),
    };

    const service = new AccountDeletionService(
      prisma as any,
      storageDeletion as any,
      accessRevocation as any,
      { deleteOwnBarAccount: jest.fn() } as any,
    );

    await service.deleteOwnUserAccount('user-1', 'ok');
    await expect(service.deleteOwnUserAccount('user-1', 'ok')).rejects.toThrow();
  });

  it('18. register assertion bloquea soft-deleted durante carrera conceptual', () => {
    const service = new AccountDeletionService({} as any, {} as any, {} as any, {} as any);
    expect(() =>
      service.assertEmailAvailableForNewRegistration({
        id: 'soft',
        deletedAt: new Date(),
      }),
    ).toThrow();
  });

  it('flujo USER interno rechaza BAR', async () => {
    const tx = {
      $executeRaw: jest.fn(),
      user: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'bar-1',
          passwordHash: 'h',
          role: Role.BAR,
          avatarUrl: null,
        }),
      },
    };
    const prisma = {
      $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    const service = new AccountDeletionService(prisma as any, { enqueueKeys: jest.fn() } as any, {
      markRevoked: jest.fn().mockResolvedValue(true),
      forceDisconnect: jest.fn(),
      clearRevoked: jest.fn(),
    } as any, { deleteOwnBarAccount: jest.fn() } as any);
    await expect(service.deleteOwnUserAccount('bar-1', 'x')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('password vacía', async () => {
    const service = new AccountDeletionService({} as any, {} as any, {} as any, {} as any);
    await expect(service.deleteOwnUserAccount('u', '   ')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
});

import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { AccountDeletionStatus, BarReservationStatus, Role } from '@prisma/client';

const verifyPassword = jest.fn();

jest.mock('../../common/utils/crypto.util', () => ({
  verifyPassword: (...args: unknown[]) => verifyPassword(...args),
}));

import { AccountDeletionService } from './account-deletion.service';

describe('AccountDeletionService', () => {
  const passwordHash = 'hash';
  let prisma: any;
  let storageDeletion: { enqueueKeys: jest.Mock };
  let accessRevocation: {
    markRevoked: jest.Mock;
    forceDisconnect: jest.Mock;
    isRevoked: jest.Mock;
    clearRevoked: jest.Mock;
  };
  let service: AccountDeletionService;

  const userRow = {
    id: 'user-1',
    passwordHash,
    role: Role.USER,
    avatarUrl: 'https://cdn.example.com/avatars/u1.jpg',
  };

  beforeEach(() => {
    verifyPassword.mockReset();
    verifyPassword.mockResolvedValue(true);

    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(undefined),
      user: {
        findFirst: jest.fn().mockResolvedValue(userRow),
        delete: jest.fn().mockResolvedValue(userRow),
        update: jest.fn(),
      },
      feedPost: {
        findMany: jest.fn().mockResolvedValue([
          { imageUrl: 'https://cdn.example.com/feed/p1.jpg', imageKey: 'feed/p1.jpg' },
        ]),
        deleteMany: jest.fn(),
      },
      chatMessage: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'm1',
            imageKey: 'chat/img1.jpg',
            imageUrl: null,
            audioUrl: 'https://cdn.example.com/chat/a1.m4a',
          },
        ]),
        updateMany: jest.fn(),
      },
      barReservation: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'r-future',
            status: BarReservationStatus.CONFIRMED,
            reservedFor: new Date(Date.now() + 86_400_000),
          },
          {
            id: 'r-past',
            status: BarReservationStatus.COMPLETED,
            reservedFor: new Date(Date.now() - 86_400_000),
          },
        ]),
        update: jest.fn(),
      },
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
      storageDeletionJob: { create: jest.fn() },
    };

    prisma = {
      $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
      user: tx.user,
    };
    (prisma as any).__tx = tx;

    storageDeletion = {
      enqueueKeys: jest.fn().mockResolvedValue(3),
    };
    accessRevocation = {
      markRevoked: jest.fn().mockResolvedValue(true),
      forceDisconnect: jest.fn().mockResolvedValue(undefined),
      isRevoked: jest.fn().mockResolvedValue(false),
      clearRevoked: jest.fn().mockResolvedValue(undefined),
    };

    service = new AccountDeletionService(
      prisma,
      storageDeletion as any,
      accessRevocation as any,
      { deleteOwnBarAccount: jest.fn() } as any,
    );
  });

  it('1. elimina con contraseña correcta (USER hard delete)', async () => {
    const result = await service.deleteOwnUserAccount('user-1', 'Secret123!');
    expect(result.deleted).toBe(true);
    expect(result.purgeStatus).toBe('storage_pending');
    expect(prisma.__tx.user.delete).toHaveBeenCalledWith({ where: { id: 'user-1' } });
    expect(accessRevocation.markRevoked).toHaveBeenCalledWith('user-1');
    expect(accessRevocation.forceDisconnect).toHaveBeenCalledWith('user-1');
  });

  it('2. rechaza contraseña incorrecta', async () => {
    verifyPassword.mockResolvedValue(false);
    await expect(service.deleteOwnUserAccount('user-1', 'wrong')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(prisma.__tx.user.delete).not.toHaveBeenCalled();
  });

  it('5-6. limpia progreso y encola archivos personales propios', async () => {
    await service.deleteOwnUserAccount('user-1', 'Secret123!');
    expect(prisma.__tx.userDrinkUnlock.deleteMany).toHaveBeenCalled();
    expect(prisma.__tx.feedPost.deleteMany).toHaveBeenCalledWith({
      where: { authorId: 'user-1' },
    });
    expect(storageDeletion.enqueueKeys).toHaveBeenCalled();
    const keys: string[] = [...storageDeletion.enqueueKeys.mock.calls[0][1]];
    expect(keys.some((k) => k.startsWith('avatars/'))).toBe(true);
    expect(keys.some((k) => k.startsWith('feed/'))).toBe(true);
    expect(keys.some((k) => k.startsWith('chat/'))).toBe(true);
  });

  it('7. revoca y borra refresh tokens', async () => {
    await service.deleteOwnUserAccount('user-1', 'Secret123!');
    expect(prisma.__tx.refreshToken.updateMany).toHaveBeenCalled();
    expect(prisma.__tx.refreshToken.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'user-1' },
    });
  });

  it('8. marca revocación inmediata de access (sin ventana residual)', async () => {
    const order: string[] = [];
    accessRevocation.markRevoked.mockImplementation(async () => {
      order.push('revoke');
    });
    prisma.__tx.user.delete.mockImplementation(async () => {
      order.push('delete');
      return userRow;
    });
    await service.deleteOwnUserAccount('user-1', 'Secret123!');
    expect(order.indexOf('revoke')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('revoke')).toBeLessThan(order.indexOf('delete'));
  });

  it('9. fuerza desconexión WebSocket', async () => {
    await service.deleteOwnUserAccount('user-1', 'Secret123!');
    expect(accessRevocation.forceDisconnect).toHaveBeenCalledWith('user-1');
  });

  it('12-13. no borra salas; anonimiza mensajes propios y retira participación', async () => {
    await service.deleteOwnUserAccount('user-1', 'Secret123!');
    expect(prisma.__tx.chatMessage.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { senderId: 'user-1' },
        data: expect.objectContaining({ senderId: null, body: null }),
      }),
    );
    expect(prisma.__tx.chatParticipant.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'user-1' },
    });
    expect(prisma.__tx.chatRoom.deleteMany).toBeUndefined();
  });

  it('14. cancela reservas futuras y anonimiza históricas del mismo usuario', async () => {
    await service.deleteOwnUserAccount('user-1', 'Secret123!');
    expect(prisma.__tx.barReservation.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'r-future' },
        data: expect.objectContaining({
          userId: null,
          guestName: 'Usuario eliminado',
          status: BarReservationStatus.CANCELLED,
        }),
      }),
    );
    expect(prisma.__tx.barReservation.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'r-past' },
        data: expect.objectContaining({
          userId: null,
          guestName: 'Usuario eliminado',
        }),
      }),
    );
  });

  it('15. encola UploadAsset propio (incl. drinks/) y no URLs externas inventadas', async () => {
    prisma.__tx.uploadAsset.findMany.mockResolvedValue([
      {
        objectKey: 'drinks/user-1/capture.png',
        barMedalDesignProposals: [],
      },
      {
        objectKey: 'promotions/hijack.jpg',
        barMedalDesignProposals: [{ id: 'medal-ref' }],
      },
    ]);
    await service.deleteOwnUserAccount('user-1', 'Secret123!');
    const keys: string[] = [...storageDeletion.enqueueKeys.mock.calls[0][1]];
    expect(keys).toEqual(
      expect.arrayContaining(['avatars/u1.jpg', 'feed/p1.jpg', 'chat/img1.jpg', 'drinks/user-1/capture.png']),
    );
    expect(keys).not.toContain('promotions/hijack.jpg');
    expect(prisma.__tx.uploadAsset.findMany).toHaveBeenCalled();
    expect(prisma.__tx.uploadAsset.deleteMany).toHaveBeenCalledWith({
      where: {
        ownerUserId: 'user-1',
        barMedalDesignProposals: { none: {} },
      },
    });
  });

  it('15b. excluye objectKey aún referenciado por catálogo global Drink', async () => {
    prisma.__tx.uploadAsset.findMany.mockResolvedValue([
      { objectKey: 'drinks/user-1/catalog-leak.png', barMedalDesignProposals: [] },
    ]);
    prisma.__tx.drink.findMany.mockResolvedValue([
      { imageKey: 'drinks/user-1/catalog-leak.png', imageUrl: null },
    ]);
    await service.deleteOwnUserAccount('user-1', 'Secret123!');
    const keys: string[] = [...storageDeletion.enqueueKeys.mock.calls[0][1]];
    expect(keys).not.toContain('drinks/user-1/catalog-leak.png');
  });

  it('19. flujo USER interno rechaza rol BAR', async () => {
    prisma.__tx.user.findFirst.mockResolvedValue({ ...userRow, role: Role.BAR });
    await expect(service.deleteOwnUserAccount('user-1', 'Secret123!')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('20. protege cuentas ADMIN en dispatcher', async () => {
    prisma.user = {
      findFirst: jest.fn().mockResolvedValue({ id: 'admin-1', role: Role.ADMIN }),
    };
    await expect(service.deleteOwnAccount('admin-1', 'Secret123!')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('20b. dispatcher BAR delega a BarAccountDeletionService', async () => {
    const barDeletion = { deleteOwnBarAccount: jest.fn().mockResolvedValue({ deleted: true, purgeStatus: 'completed' }) };
    service = new AccountDeletionService(
      {
        user: { findFirst: jest.fn().mockResolvedValue({ id: 'bar-1', role: Role.BAR }) },
      } as any,
      storageDeletion as any,
      accessRevocation as any,
      barDeletion as any,
    );
    await service.deleteOwnAccount('bar-1', 'Secret123!');
    expect(barDeletion.deleteOwnBarAccount).toHaveBeenCalledWith('bar-1', 'Secret123!');
  });

  it('21. admin soft-delete no hard-deletea', async () => {
    prisma.__tx.user.findFirst.mockResolvedValue({ id: 'user-1', role: Role.USER });
    await service.adminDeactivateUser('user-1');
    expect(prisma.__tx.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ deletedAt: expect.any(Date) }),
      }),
    );
    expect(prisma.__tx.user.delete).not.toHaveBeenCalled();
  });

  it('10. registro posterior: soft-deleted no se reactiva', () => {
    expect(() =>
      service.assertEmailAvailableForNewRegistration({
        id: 'old',
        deletedAt: new Date(),
      }),
    ).toThrow(ConflictException);
  });

  it('10b. email libre tras hard delete permite nuevo registro', () => {
    expect(() => service.assertEmailAvailableForNewRegistration(null)).not.toThrow();
  });

  it('usuario inexistente', async () => {
    prisma.__tx.user.findFirst.mockResolvedValue(null);
    await expect(service.deleteOwnUserAccount('missing', 'x')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('purgeStatus completed cuando no hay jobs de storage', async () => {
    storageDeletion.enqueueKeys.mockResolvedValue(0);
    const result = await service.deleteOwnUserAccount('user-1', 'Secret123!');
    expect(result.purgeStatus).toBe('completed');
    expect(prisma.__tx.accountDeletionAudit.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: AccountDeletionStatus.COMPLETED }),
      }),
    );
  });

  it('2.1.1 clearRevoked si la TX falla tras markRevoked (no bloquea usuario activo)', async () => {
    prisma.__tx.user.delete.mockRejectedValue(new Error('db boom'));
    await expect(service.deleteOwnUserAccount('user-1', 'Secret123!')).rejects.toThrow('db boom');
    expect(accessRevocation.clearRevoked).toHaveBeenCalledWith('user-1');
  });

  it('2.1.1 no clearRevoked si commit OK', async () => {
    await service.deleteOwnUserAccount('user-1', 'Secret123!');
    expect(accessRevocation.clearRevoked).not.toHaveBeenCalled();
  });
});

import {
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  AccountDeletionStatus,
  BarReservationStatus,
  PromotionStatus,
  QrSessionStatus,
  Role,
  SubscriptionStatus,
} from '@prisma/client';

const verifyPassword = jest.fn();

jest.mock('../../common/utils/crypto.util', () => ({
  verifyPassword: (...args: unknown[]) => verifyPassword(...args),
}));

import { BarAccountDeletionService } from './bar-account-deletion.service';

describe('BarAccountDeletionService', () => {
  const passwordHash = 'hash';
  let prisma: any;
  let tx: any;
  let storageDeletion: { enqueueKeys: jest.Mock };
  let accessRevocation: {
    markRevoked: jest.Mock;
    forceDisconnect: jest.Mock;
    clearRevoked: jest.Mock;
  };
  let subscriptionCancellation: { enqueueForBar: jest.Mock };
  let notifications: { create: jest.Mock };
  let userDeletion: {
    anonymizeChatForUserPublic: jest.Mock;
    wipeUserOwnedData: jest.Mock;
  };
  let service: BarAccountDeletionService;

  const barOwner = {
    id: 'bar-owner-1',
    passwordHash,
    role: Role.BAR,
    avatarUrl: 'https://cdn.example.com/avatars/bo.jpg',
  };

  beforeEach(() => {
    verifyPassword.mockReset();
    verifyPassword.mockResolvedValue(true);

    tx = {
      $executeRaw: jest.fn().mockResolvedValue(undefined),
      user: {
        findFirst: jest.fn().mockResolvedValue(barOwner),
        delete: jest.fn().mockResolvedValue(barOwner),
      },
      bar: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'bar-1',
          deletedAt: null,
          isActive: true,
          phone: '555',
        }),
        update: jest.fn(),
      },
      qrSession: { updateMany: jest.fn() },
      barPromotion: { updateMany: jest.fn() },
      barSpecialDrink: { updateMany: jest.fn() },
      barVenueEvent: { updateMany: jest.fn() },
      barRooftopPackage: { updateMany: jest.fn() },
      barMissionSeason: { updateMany: jest.fn() },
      barMenuItem: { updateMany: jest.fn() },
      barReservation: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'res-1', userId: 'guest-1' },
        ]),
        update: jest.fn(),
      },
      barSubscription: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'sub-1',
          status: SubscriptionStatus.ACTIVE,
          canceledAt: null,
          stripeSubscriptionId: 'sub_stripe',
          stripeCustomerId: 'cus_1',
        }),
        update: jest.fn(),
      },
      barSubscriptionEvent: { create: jest.fn() },
      refreshToken: { updateMany: jest.fn(), deleteMany: jest.fn() },
      deviceToken: { deleteMany: jest.fn() },
      passwordReset: { deleteMany: jest.fn() },
      emailVerification: { deleteMany: jest.fn() },
      report: { updateMany: jest.fn() },
      accountDeletionAudit: { create: jest.fn() },
    };

    prisma = {
      $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    };

    storageDeletion = { enqueueKeys: jest.fn().mockResolvedValue(1) };
    accessRevocation = {
      markRevoked: jest.fn().mockResolvedValue(true),
      forceDisconnect: jest.fn(),
      clearRevoked: jest.fn(),
    };
    subscriptionCancellation = {
      enqueueForBar: jest.fn().mockResolvedValue('pending'),
    };
    notifications = { create: jest.fn().mockResolvedValue({}) };
    userDeletion = {
      anonymizeChatForUserPublic: jest.fn(),
      wipeUserOwnedData: jest.fn(),
    };

    service = new BarAccountDeletionService(
      prisma,
      storageDeletion as any,
      accessRevocation as any,
      subscriptionCancellation as any,
      notifications as any,
      userDeletion as any,
    );
  });

  it('1. elimina BAR con contraseña correcta', async () => {
    const result = await service.deleteOwnBarAccount('bar-owner-1', 'Secret123!');
    expect(result.deleted).toBe(true);
    expect(result.purgeStatus).toBe('pending');
    expect(tx.user.delete).toHaveBeenCalledWith({ where: { id: 'bar-owner-1' } });
    expect(tx.bar.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ ownerUserId: null, isActive: false }),
      }),
    );
  });

  it('2. rechaza contraseña incorrecta', async () => {
    verifyPassword.mockResolvedValue(false);
    await expect(service.deleteOwnBarAccount('bar-owner-1', 'wrong')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(tx.user.delete).not.toHaveBeenCalled();
  });

  it('3. revoca sesiones y fuerza disconnect', async () => {
    await service.deleteOwnBarAccount('bar-owner-1', 'Secret123!');
    expect(accessRevocation.markRevoked).toHaveBeenCalledWith('bar-owner-1');
    expect(accessRevocation.forceDisconnect).toHaveBeenCalledWith('bar-owner-1');
    expect(tx.refreshToken.deleteMany).toHaveBeenCalled();
  });

  it('4. elimina datos personales del titular', async () => {
    await service.deleteOwnBarAccount('bar-owner-1', 'Secret123!');
    expect(userDeletion.wipeUserOwnedData).toHaveBeenCalled();
    expect(userDeletion.anonymizeChatForUserPublic).toHaveBeenCalled();
  });

  it('5. no hay co-propietarios: cierra el local del único owner', async () => {
    await service.deleteOwnBarAccount('bar-owner-1', 'Secret123!');
    expect(tx.bar.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { ownerUserId: 'bar-owner-1' } }),
    );
  });

  it('6. cancela suscripción local y encola proveedor (mock)', async () => {
    await service.deleteOwnBarAccount('bar-owner-1', 'Secret123!');
    expect(tx.barSubscription.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: SubscriptionStatus.CANCELED,
          qrEnabled: false,
          promoEnabled: false,
        }),
      }),
    );
    expect(subscriptionCancellation.enqueueForBar).toHaveBeenCalled();
  });

  it('7. sin Stripe id → purge sin subscription_pending si no hay storage', async () => {
    tx.barSubscription.findUnique.mockResolvedValue({
      id: 'sub-1',
      status: SubscriptionStatus.TRIAL,
      canceledAt: null,
      stripeSubscriptionId: null,
      stripeCustomerId: null,
    });
    subscriptionCancellation.enqueueForBar.mockResolvedValue('completed');
    storageDeletion.enqueueKeys.mockResolvedValue(0);
    const result = await service.deleteOwnBarAccount('bar-owner-1', 'Secret123!');
    expect(result.purgeStatus).toBe('completed');
  });

  it('8. invalida QR ACTIVE', async () => {
    await service.deleteOwnBarAccount('bar-owner-1', 'Secret123!');
    expect(tx.qrSession.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { barId: 'bar-1', status: QrSessionStatus.ACTIVE },
        data: { status: QrSessionStatus.EXPIRED },
      }),
    );
  });

  it('10. desactiva promociones y menú', async () => {
    await service.deleteOwnBarAccount('bar-owner-1', 'Secret123!');
    expect(tx.barPromotion.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: PromotionStatus.PAUSED },
      }),
    );
    expect(tx.barMenuItem.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { active: false } }),
    );
  });

  it('11-12. no borra UserBarMedal de terceros (no hay deleteMany medals)', async () => {
    await service.deleteOwnBarAccount('bar-owner-1', 'Secret123!');
    expect(tx.userBarMedal).toBeUndefined();
  });

  it('13. cancela reservas futuras y notifica', async () => {
    await service.deleteOwnBarAccount('bar-owner-1', 'Secret123!');
    expect(tx.barReservation.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'res-1' },
        data: expect.objectContaining({ status: BarReservationStatus.CANCELLED }),
      }),
    );
    expect(notifications.create).toHaveBeenCalledWith(
      'guest-1',
      expect.anything(),
      expect.any(String),
      expect.any(String),
      expect.any(Object),
    );
  });

  it('16. solo encola avatar personal (no logo comercial)', async () => {
    await service.deleteOwnBarAccount('bar-owner-1', 'Secret123!');
    const keys: string[] = storageDeletion.enqueueKeys.mock.calls[0][1];
    expect(keys.every((k) => k.startsWith('avatars/'))).toBe(true);
  });

  it('19. protege ADMIN', async () => {
    tx.user.findFirst.mockResolvedValue({ ...barOwner, role: Role.ADMIN });
    await expect(service.deleteOwnBarAccount('a1', 'Secret123!')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('clearRevoked si falla la TX', async () => {
    tx.user.delete.mockRejectedValue(new Error('boom'));
    await expect(service.deleteOwnBarAccount('bar-owner-1', 'Secret123!')).rejects.toThrow('boom');
    expect(accessRevocation.clearRevoked).toHaveBeenCalledWith('bar-owner-1');
  });

  it('bar ausente', async () => {
    tx.bar.findFirst.mockResolvedValue(null);
    await expect(service.deleteOwnBarAccount('bar-owner-1', 'Secret123!')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('auditoría marca SUBSCRIPTION_PENDING', async () => {
    await service.deleteOwnBarAccount('bar-owner-1', 'Secret123!');
    expect(tx.accountDeletionAudit.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          accountRole: Role.BAR,
          formerBarId: 'bar-1',
          status: AccountDeletionStatus.SUBSCRIPTION_PENDING,
        }),
      }),
    );
  });
});

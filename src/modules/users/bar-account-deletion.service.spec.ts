import {
  ConflictException,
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
  let mail: {
    isMailEnabled: jest.Mock;
    isConfigured: jest.Mock;
    sendOperationalEmail: jest.Mock;
  };
  let config: { get: jest.Mock };
  let userDeletion: {
    anonymizeChatForUserPublic: jest.Mock;
    wipeUserOwnedData: jest.Mock;
    collectOwnedStorageKeys: jest.Mock;
  };
  let service: BarAccountDeletionService;

  const barOwner = {
    id: 'bar-owner-1',
    passwordHash,
    role: Role.BAR,
    avatarUrl: 'https://cdn.example.com/avatars/bo.jpg',
    email: 'bar@example.com',
  };

  const localOnlySub = {
    id: 'sub-1',
    status: SubscriptionStatus.TRIAL,
    canceledAt: null,
    stripeSubscriptionId: null as string | null,
    stripeCustomerId: null as string | null,
  };

  beforeEach(() => {
    verifyPassword.mockReset();
    verifyPassword.mockResolvedValue(true);
    delete process.env.BAR_HARD_DELETE_ALLOW_STRIPE_LINKED;
    delete process.env.STRIPE_CANCEL_IMPLEMENTED;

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
          businessName: 'Bar Test',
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
        findUnique: jest.fn().mockResolvedValue({ ...localOnlySub }),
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
      user: { findFirst: jest.fn().mockResolvedValue(barOwner) },
      bar: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'bar-1',
          businessName: 'Bar Test',
        }),
      },
      barSubscription: {
        findUnique: jest.fn().mockResolvedValue({
          ...localOnlySub,
          stripeSubscriptionId: 'sub_stripe',
          stripeCustomerId: 'cus_1',
          status: SubscriptionStatus.ACTIVE,
        }),
      },
      barDeletionAssistanceRequest: {
        create: jest.fn().mockImplementation(async ({ data }: any) => data),
        update: jest.fn(),
      },
    };

    storageDeletion = { enqueueKeys: jest.fn().mockResolvedValue(1) };
    accessRevocation = {
      markRevoked: jest.fn().mockResolvedValue(true),
      forceDisconnect: jest.fn(),
      clearRevoked: jest.fn(),
    };
    subscriptionCancellation = {
      enqueueForBar: jest.fn().mockResolvedValue('completed'),
    };
    notifications = { create: jest.fn().mockResolvedValue({}) };
    mail = {
      isMailEnabled: jest.fn(() => false),
      isConfigured: jest.fn(() => false),
      sendOperationalEmail: jest.fn(),
    };
    config = { get: jest.fn(() => undefined) };
    userDeletion = {
      anonymizeChatForUserPublic: jest.fn(),
      wipeUserOwnedData: jest.fn(),
      collectOwnedStorageKeys: jest.fn().mockResolvedValue(new Set(['avatars/bo.jpg'])),
    };

    service = new BarAccountDeletionService(
      prisma,
      storageDeletion as any,
      accessRevocation as any,
      subscriptionCancellation as any,
      notifications as any,
      mail as any,
      config as any,
      userDeletion as any,
    );
  });

  it('1. elimina BAR con contraseña correcta (sin Stripe)', async () => {
    const result = await service.deleteOwnBarAccount('bar-owner-1', 'Secret123!');
    expect(result.deleted).toBe(true);
    expect(result.purgeStatus).toBe('storage_pending');
    expect(tx.user.delete).toHaveBeenCalledWith({ where: { id: 'bar-owner-1' } });
    expect(tx.bar.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ ownerUserId: null, isActive: false }),
      }),
    );
  });

  it('1b. bloquea hard-delete BAR con Stripe vinculado (409)', async () => {
    tx.barSubscription.findUnique.mockResolvedValue({
      id: 'sub-1',
      status: SubscriptionStatus.ACTIVE,
      stripeSubscriptionId: 'sub_stripe',
      stripeCustomerId: 'cus_1',
    });
    await expect(service.deleteOwnBarAccount('bar-owner-1', 'Secret123!')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(tx.user.delete).not.toHaveBeenCalled();
    expect(accessRevocation.markRevoked).not.toHaveBeenCalled();
  });

  it('1c. solicitud asistida no elimina la cuenta', async () => {
    const res = await service.requestAssistedDeletion('bar-owner-1', 'Secret123!', 'ayuda');
    expect(res.requested).toBe(true);
    expect(res.requestId).toBeTruthy();
    expect(prisma.barDeletionAssistanceRequest.create).toHaveBeenCalled();
    expect(tx.user.delete).not.toHaveBeenCalled();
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

  it('6. cancela suscripción local y encola proveedor (mock) sin Stripe id', async () => {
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

  it('16. encola keys de collectOwnedStorageKeys (sin inventar logo comercial)', async () => {
    userDeletion.collectOwnedStorageKeys.mockResolvedValue(
      new Set(['avatars/bo.jpg', 'feed/bar-owner/post1.jpg']),
    );
    await service.deleteOwnBarAccount('bar-owner-1', 'Secret123!');
    expect(userDeletion.collectOwnedStorageKeys).toHaveBeenCalledWith(
      expect.anything(),
      'bar-owner-1',
      barOwner.avatarUrl,
      { barId: 'bar-1' },
    );
    const keys: string[] = storageDeletion.enqueueKeys.mock.calls[0][1];
    expect(keys).toEqual(expect.arrayContaining(['avatars/bo.jpg', 'feed/bar-owner/post1.jpg']));
    expect(keys.some((k) => k.includes('logo') || k.startsWith('promotions/'))).toBe(false);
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

  it('auditoría marca STORAGE_PENDING cuando solo hay outbox de archivos', async () => {
    await service.deleteOwnBarAccount('bar-owner-1', 'Secret123!');
    expect(tx.accountDeletionAudit.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          accountRole: Role.BAR,
          formerBarId: 'bar-1',
          status: AccountDeletionStatus.STORAGE_PENDING,
        }),
      }),
    );
  });

  it('override BAR_HARD_DELETE_ALLOW_STRIPE_LINKED permite delete con Stripe', async () => {
    process.env.BAR_HARD_DELETE_ALLOW_STRIPE_LINKED = '1';
    tx.barSubscription.findUnique.mockResolvedValue({
      id: 'sub-1',
      status: SubscriptionStatus.ACTIVE,
      canceledAt: null,
      stripeSubscriptionId: 'sub_stripe',
      stripeCustomerId: 'cus_1',
    });
    subscriptionCancellation.enqueueForBar.mockResolvedValue('pending');
    const result = await service.deleteOwnBarAccount('bar-owner-1', 'Secret123!');
    expect(result.deleted).toBe(true);
    expect(result.purgeStatus).toBe('pending');
  });
});

describe('E.9.18.7 BarAccountDeletionService con Stripe vinculado y cancelación verificada', () => {
  // Reutiliza el arnés del describe principal re-creando solo lo necesario.
  function harness(cancelOutcome: 'canceled' | 'blocked') {
    const owner = { id: 'o1', passwordHash: 'h', role: Role.BAR, avatarUrl: null, email: 'b@x.invalid' };
    const linkedSub = {
      id: 'sub-1',
      status: SubscriptionStatus.CANCELED,
      canceledAt: null,
      stripeSubscriptionId: 'sub_stripe',
      stripeCustomerId: 'cus_1',
    };
    const t: any = {
      $executeRaw: jest.fn(),
      user: { findFirst: jest.fn().mockResolvedValue(owner), delete: jest.fn() },
      bar: {
        findFirst: jest.fn().mockResolvedValue({ id: 'bar-1', deletedAt: null, isActive: true, phone: '1' }),
        update: jest.fn(),
      },
      qrSession: { updateMany: jest.fn() },
      barPromotion: { updateMany: jest.fn() },
      barSpecialDrink: { updateMany: jest.fn() },
      barVenueEvent: { updateMany: jest.fn() },
      barRooftopPackage: { updateMany: jest.fn() },
      barMissionSeason: { updateMany: jest.fn() },
      barMenuItem: { updateMany: jest.fn() },
      barReservation: { findMany: jest.fn().mockResolvedValue([]), update: jest.fn() },
      barSubscription: { findUnique: jest.fn().mockResolvedValue(linkedSub), update: jest.fn() },
      barSubscriptionEvent: { create: jest.fn() },
      refreshToken: { updateMany: jest.fn(), deleteMany: jest.fn() },
      deviceToken: { deleteMany: jest.fn() },
      passwordReset: { deleteMany: jest.fn() },
      emailVerification: { deleteMany: jest.fn() },
      report: { updateMany: jest.fn() },
      qrSessionX: undefined,
      accountDeletionAudit: { create: jest.fn() },
    };
    const prismaMock: any = {
      $transaction: jest.fn(async (fn: (x: any) => Promise<unknown>) => fn(t)),
      user: { findFirst: jest.fn() },
    };
    const cancellation = {
      cancelStripeBeforeHardDelete: jest.fn().mockResolvedValue(cancelOutcome),
      enqueueForBar: jest.fn().mockResolvedValue('completed'),
    };
    const revocation = {
      markRevoked: jest.fn().mockResolvedValue(true),
      forceDisconnect: jest.fn(),
      clearRevoked: jest.fn(),
    };
    const svc = new BarAccountDeletionService(
      prismaMock,
      { enqueueKeys: jest.fn().mockResolvedValue(0) } as any,
      revocation as any,
      cancellation as any,
      { create: jest.fn() } as any,
      { isMailEnabled: jest.fn(), isConfigured: jest.fn(), sendOperationalEmail: jest.fn() } as any,
      { get: jest.fn() } as any,
      {
        anonymizeChatForUserPublic: jest.fn(),
        wipeUserOwnedData: jest.fn(),
        collectOwnedStorageKeys: jest.fn().mockResolvedValue(new Set()),
      } as any,
    );
    return { svc, t, cancellation, revocation };
  }

  beforeEach(() => {
    verifyPassword.mockReset();
    verifyPassword.mockResolvedValue(true);
    delete process.env.BAR_HARD_DELETE_ALLOW_STRIPE_LINKED;
  });

  it('POSITIVO: Stripe confirma cancelación → elimina, purgeStatus completed y job proveedor COMPLETED', async () => {
    const { svc, t, cancellation } = harness('canceled');
    const res = await svc.deleteOwnBarAccount('o1', 'Secret123!');
    expect(res.deleted).toBe(true);
    expect(res.purgeStatus).toBe('completed');
    expect(t.user.delete).toHaveBeenCalled();
    expect(cancellation.enqueueForBar).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        stripeSubscriptionId: 'sub_stripe',
        stripeCustomerId: 'cus_1',
        providerConfirmedCanceled: true,
      }),
    );
  });

  it('NEGATIVO: sin confirmación → 409 BAR_DELETION_REQUIRES_ASSISTANCE, sin revocar ni borrar', async () => {
    const { svc, t, revocation } = harness('blocked');
    await expect(svc.deleteOwnBarAccount('o1', 'Secret123!')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(t.user.delete).not.toHaveBeenCalled();
    expect(revocation.markRevoked).not.toHaveBeenCalled();
  });

  it('override legado NO marca confirmación del proveedor (job sigue PENDING)', async () => {
    process.env.BAR_HARD_DELETE_ALLOW_STRIPE_LINKED = '1';
    const { svc, cancellation } = harness('blocked');
    await svc.deleteOwnBarAccount('o1', 'Secret123!');
    expect(cancellation.cancelStripeBeforeHardDelete).not.toHaveBeenCalled();
    expect(cancellation.enqueueForBar).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ providerConfirmedCanceled: false }),
    );
  });
});
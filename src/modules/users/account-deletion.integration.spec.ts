/**
 * Integración PostgreSQL real — Fase 6.2 / 6.2.3
 *
 * Requiere ACCOUNT_DELETION_IT=1 + DATABASE_URL pinneada (IT).
 * Cada describe crea fixtures propios (runId) → repetible sin depender de filas consumidas.
 */
import { ConflictException, ForbiddenException } from '@nestjs/common';
import {
  BarReservationStatus,
  PrismaClient,
  QrSessionStatus,
  Role,
  StorageDeletionJobStatus,
} from '@prisma/client';
import { Reflector } from '@nestjs/core';
import { AuthForbiddenException } from '../auth/exceptions/auth-forbidden.exception';
import { AuthPermission } from '../auth/permissions/auth-permission.enum';
import { PERMISSIONS_KEY } from '../auth/decorators/require-permissions.decorator';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { CommercialLeadsService } from '../commercial-leads/commercial-leads.service';
import { StorageDeletionService } from '../uploads/storage-deletion.service';
import { SubscriptionCancellationService } from '../subscriptions/subscription-cancellation.service';
import { SubscriptionProviderCancellationPort } from '../subscriptions/subscription-provider-cancellation.port';
import { AccountDeletionService } from './account-deletion.service';
import { BarAccountDeletionService } from './bar-account-deletion.service';
import {
  IT_PASSWORD,
  cleanupItFixtureSet,
  createItFixtureSet,
  type ItFixtureSet,
} from './fase6-2-it-fixtures';

const enabled = process.env.ACCOUNT_DELETION_IT === '1';
const AUTHORIZED_IT_DATABASE = 'drinkquest_integration_test';
const PINNED_HOST = 'dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com';

function assertPinnedItUrl(): void {
  const raw = process.env.DATABASE_URL ?? '';
  let host = '';
  let database = '';
  try {
    const u = new URL(raw.replace(/^postgresql:/i, 'http:').replace(/^postgres:/i, 'http:'));
    host = u.hostname.toLowerCase();
    database = decodeURIComponent(u.pathname.replace(/^\//, '').split('/')[0] || '');
  } catch {
    throw new Error('DATABASE_URL inválida');
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('NODE_ENV=production prohibido');
  }
  if (host !== PINNED_HOST || database !== AUTHORIZED_IT_DATABASE) {
    throw new Error(`IT no pinneada: ${host}/${database}`);
  }
}

function buildServices(prisma: PrismaClient) {
  const accessRevocation = {
    markRevoked: jest.fn(async () => true),
    forceDisconnect: jest.fn(async () => undefined),
    clearRevoked: jest.fn(async () => undefined),
  };
  const storage = { deleteObject: jest.fn(async () => undefined) };
  const storageDeletion = new StorageDeletionService(prisma as any, storage as any, { markPendingDelete: async () => undefined, transitionToDeleting: async () => 'ok', markDeleted: async () => undefined } as any);
  const provider = new SubscriptionProviderCancellationPort({ get: () => undefined } as any);
  const subscriptionCancellation = new SubscriptionCancellationService(prisma as any, provider);
  subscriptionCancellation.onModuleDestroy();
  storageDeletion.onModuleDestroy();

  const notifications = { create: jest.fn(async () => ({})) };
  const mail = {
    isMailEnabled: jest.fn(() => false),
    isConfigured: jest.fn(() => false),
    sendOperationalEmail: jest.fn(async () => undefined),
  };
  const config = {
    get: (key: string) => {
      if (key === 'commercialLeads.notifyTo') return 'it-notify@example.test';
      if (key === 'commercialLeads.privacyPolicyVersion') return '2026-11-web';
      return undefined;
    },
  };

  const barDeletion = new BarAccountDeletionService(
    prisma as any,
    storageDeletion,
    accessRevocation as any,
    subscriptionCancellation,
    notifications as any,
    mail as any,
    config as any,
    null as any,
  );
  const accountDeletion = new AccountDeletionService(
    prisma as any,
    storageDeletion,
    accessRevocation as any,
    barDeletion,
  );
  (barDeletion as any).userDeletion = accountDeletion;
  const commercialLeads = new CommercialLeadsService(prisma as any, mail as any, config as any);
  return { accountDeletion, barDeletion, commercialLeads, storageDeletion, mail, accessRevocation };
}

(enabled ? describe : describe.skip)('Fase 6.2 PostgreSQL integration', () => {
  let prisma: PrismaClient;
  let accountDeletion: AccountDeletionService;
  let barDeletion: BarAccountDeletionService;
  let commercialLeads: CommercialLeadsService;
  let mail: { isMailEnabled: jest.Mock; isConfigured: jest.Mock; sendOperationalEmail: jest.Mock };
  let fx: ItFixtureSet;

  beforeAll(async () => {
    assertPinnedItUrl();
    prisma = new PrismaClient();
    await prisma.$connect();
    const built = buildServices(prisma);
    accountDeletion = built.accountDeletion;
    barDeletion = built.barDeletion;
    commercialLeads = built.commercialLeads;
    mail = built.mail;
  }, 120_000);

  beforeEach(async () => {
    fx = await createItFixtureSet(prisma);
  }, 120_000);

  afterEach(async () => {
    if (fx) await cleanupItFixtureSet(prisma, fx);
  }, 120_000);

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it('identidad pinneada', async () => {
    const rows = await prisma.$queryRaw`SELECT current_database() AS db`;
    expect((rows as any)[0].db).toBe(AUTHORIZED_IT_DATABASE);
  });

  it('fixtures de terceros presentes', async () => {
    const third = await prisma.user.findUnique({ where: { id: fx.thirdId } });
    expect(third?.bio).toContain('fase6.2');
    const msg = await prisma.chatMessage.findUnique({ where: { id: fx.msgThirdId } });
    expect(msg?.senderId).toBe(fx.thirdId);
  });

  it('ADMIN no puede hard-delete', async () => {
    await expect(
      accountDeletion.deleteOwnAccount(fx.adminId, IT_PASSWORD),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('USER hard-delete: tercero/chat/coleccion/report/QR; re-registro nuevo id; storage outbox', async () => {
    const unlockBefore = await prisma.userDrinkUnlock.findFirst({
      where: { userId: fx.thirdId, drinkId: fx.drinkId },
    });
    expect(unlockBefore).toBeTruthy();

    const result = await accountDeletion.deleteOwnAccount(fx.userId, IT_PASSWORD);
    expect(result.deleted).toBe(true);
    expect(result.purgeStatus).toBe('storage_pending');

    expect(await prisma.user.findUnique({ where: { id: fx.userId } })).toBeNull();

    const afterMsg = await prisma.chatMessage.findUnique({ where: { id: fx.msgThirdId } });
    expect(afterMsg?.senderId).toBe(fx.thirdId);
    expect(afterMsg?.body).toContain('tercero');

    expect(
      await prisma.userDrinkUnlock.findFirst({
        where: { userId: fx.thirdId, drinkId: fx.drinkId },
      }),
    ).toBeTruthy();

    const report = await prisma.report.findUnique({ where: { id: fx.reportId } });
    expect(report).toBeTruthy();
    expect(report?.targetUserId).toBeNull();

    const qr = await prisma.qrSession.findUnique({ where: { id: fx.qrId } });
    expect(qr?.scannedById).toBeNull();

    const ownRes = await prisma.barReservation.findUnique({
      where: { id: fx.userReservationId },
    });
    expect(ownRes).toBeTruthy();
    expect(ownRes?.userId).toBeNull();
    expect(ownRes?.guestName).toBe('Usuario eliminado');

    const jobs = await prisma.storageDeletionJob.findMany({
      where: { formerUserId: fx.userId },
    });
    expect(jobs.length).toBeGreaterThanOrEqual(1);
    for (const j of jobs) {
      expect(j.status).toBe(StorageDeletionJobStatus.PENDING);
      expect(j.objectKey).toContain('avatars/');
    }

    const re = await prisma.user.create({
      data: {
        email: `user.${fx.runId}@it.fixture.test`,
        passwordHash: (await prisma.user.findUnique({ where: { id: fx.thirdId } }))!.passwordHash,
        displayName: 'IT User Rereg',
        role: Role.USER,
      },
    });
    expect(re.id).not.toBe(fx.userId);
    await prisma.user.delete({ where: { id: re.id } });
  }, 120_000);

  it('BAR sin Stripe: cierra local, QR ACTIVE→EXPIRED, reserva tercero', async () => {
    const result = await accountDeletion.deleteOwnAccount(fx.barOwnerId, IT_PASSWORD);
    expect(result.deleted).toBe(true);

    const bar = await prisma.bar.findUnique({ where: { id: fx.barId } });
    expect(bar?.ownerUserId).toBeNull();
    expect(bar?.isActive).toBe(false);

    const qr = await prisma.qrSession.findUnique({ where: { id: fx.qrId } });
    expect(qr?.status).toBe(QrSessionStatus.EXPIRED);

    const reservation = await prisma.barReservation.findUnique({
      where: { id: fx.reservationId },
    });
    expect(reservation).toBeTruthy();
    expect(reservation?.userId).toBe(fx.thirdId);
    expect(reservation?.guestName).toContain('tercero');
    expect(reservation?.status).toBe(BarReservationStatus.CANCELLED);
  }, 120_000);

  it('BAR con Stripe: 409 + assistance idempotente (doble request)', async () => {
    await expect(
      accountDeletion.deleteOwnAccount(fx.barOwnerStripeId, IT_PASSWORD),
    ).rejects.toBeInstanceOf(ConflictException);

    const a = await barDeletion.requestAssistedDeletion(
      fx.barOwnerStripeId,
      IT_PASSWORD,
      `note-${fx.runId}`,
    );
    expect(a.requested).toBe(true);
    const b = await barDeletion.requestAssistedDeletion(
      fx.barOwnerStripeId,
      IT_PASSWORD,
      `note2-${fx.runId}`,
    );
    expect(b.requested).toBe(true);
    expect(b.requestId).not.toBe(a.requestId);
    expect(await prisma.user.findUnique({ where: { id: fx.barOwnerStripeId } })).toBeTruthy();
  }, 120_000);

  it('CommercialLead: persistencia, honeypot, idempotencia, dedupe, mail fail, sin BAR', async () => {
    const barsBefore = await prisma.bar.count();
    const payload = {
      establishmentName: `IT Lead ${fx.runId}`,
      contactName: 'Lead Contact',
      email: `lead.${fx.runId}@it.fixture.test`,
      phone: '5512345678',
      cityState: 'CDMX',
      planInterest: 'explorer',
      privacyAccepted: true,
      message: `fase6.2 ${fx.runId}`,
    };

    expect(await commercialLeads.submitPublic(payload, `key-${fx.runId}`)).toEqual({
      received: true,
    });
    expect(
      await prisma.commercialLead.count({ where: { email: payload.email } }),
    ).toBe(1);

    expect(await commercialLeads.submitPublic(payload, `key-${fx.runId}`)).toEqual({
      received: true,
    });
    expect(
      await prisma.commercialLead.count({ where: { email: payload.email } }),
    ).toBe(1);

    // Dedupe diario mismo email+establecimiento con otra key
    expect(
      await commercialLeads.submitPublic(
        { ...payload, message: 'otra' },
        `key2-${fx.runId}`,
      ),
    ).toEqual({ received: true });
    expect(
      await prisma.commercialLead.count({ where: { email: payload.email } }),
    ).toBe(1);

    expect(
      await commercialLeads.submitPublic(
        { ...payload, email: `honey.${fx.runId}@it.fixture.test`, website: 'http://bot' },
        `honey-${fx.runId}`,
      ),
    ).toEqual({ received: true });
    expect(
      await prisma.commercialLead.count({
        where: { email: `honey.${fx.runId}@it.fixture.test` },
      }),
    ).toBe(0);

    expect(await prisma.bar.count()).toBe(barsBefore);

    // Persistencia ante fallo de correo (mail mock lanza)
    mail.isMailEnabled.mockReturnValue(true);
    mail.isConfigured.mockReturnValue(true);
    mail.sendOperationalEmail.mockRejectedValueOnce(new Error('smtp down'));
    const email2 = `lead-mailfail.${fx.runId}@it.fixture.test`;
    await commercialLeads.submitPublic(
      { ...payload, email: email2, establishmentName: `IT Lead Mail ${fx.runId}` },
      `mailfail-${fx.runId}`,
    );
    const lead = await prisma.commercialLead.findFirst({ where: { email: email2 } });
    expect(lead).toBeTruthy();
    expect(['FAILED', 'SKIPPED', 'SENT', 'PENDING']).toContain(lead!.notifyStatus);
    mail.isMailEnabled.mockReturnValue(false);
    mail.isConfigured.mockReturnValue(false);
  }, 120_000);

  it('permiso admin commercial leads: USER/BAR rechazados, ADMIN OK', () => {
    const reflector = new Reflector();
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([AuthPermission.MANAGE_BARS]);
    const guard = new PermissionsGuard(reflector);
    const ctx = (role: Role, permissions?: string[]) =>
      ({
        getHandler: () => ({}),
        getClass: () => ({}),
        switchToHttp: () => ({ getRequest: () => ({ user: { sub: '1', role, permissions } }) }),
      }) as any;

    expect(() => guard.canActivate(ctx(Role.USER, []))).toThrow(AuthForbiddenException);
    expect(() =>
      guard.canActivate(ctx(Role.BAR, [AuthPermission.MANAGE_BAR])),
    ).toThrow(AuthForbiddenException);
    expect(guard.canActivate(ctx(Role.ADMIN))).toBe(true);
    expect(reflector.getAllAndOverride).toHaveBeenCalledWith(PERMISSIONS_KEY, expect.anything());
  });

  it('concurrencia: dos deletes USER concurrentes', async () => {
    const results = await Promise.allSettled([
      accountDeletion.deleteOwnAccount(fx.userId, IT_PASSWORD),
      accountDeletion.deleteOwnAccount(fx.userId, IT_PASSWORD),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled').length).toBeGreaterThanOrEqual(1);
    expect(await prisma.user.findUnique({ where: { id: fx.userId } })).toBeNull();
  }, 120_000);

  it('concurrencia + dedupe CommercialLead', async () => {
    const email = `lead-conc.${fx.runId}@it.fixture.test`;
    const payload = {
      establishmentName: `IT Conc Lead ${fx.runId}`,
      contactName: 'Lead Conc',
      email,
      phone: '5511112233',
      cityState: 'CDMX',
      planInterest: 'explorer',
      privacyAccepted: true,
      message: `conc ${fx.runId}`,
    };
    const results = await Promise.all([
      commercialLeads.submitPublic(payload, `conc-a-${fx.runId}`),
      commercialLeads.submitPublic(payload, `conc-b-${fx.runId}`),
    ]);
    expect(results.every((r) => r.received === true)).toBe(true);
    expect(await prisma.commercialLead.count({ where: { email } })).toBe(1);
  }, 120_000);

  it('rollback: clearRevoked si falla tras markRevoked (USER)', async () => {
    const built = buildServices(prisma);
    const access = built.accessRevocation as {
      markRevoked: jest.Mock;
      clearRevoked: jest.Mock;
    };
    const originalEnqueue = built.storageDeletion.enqueueKeys.bind(built.storageDeletion);
    built.storageDeletion.enqueueKeys = jest.fn(async () => {
      throw new Error('forced_tx_fail');
    }) as any;

    await expect(
      built.accountDeletion.deleteOwnAccount(fx.userId, IT_PASSWORD),
    ).rejects.toThrow('forced_tx_fail');
    expect(access.markRevoked).toHaveBeenCalledWith(fx.userId);
    expect(access.clearRevoked).toHaveBeenCalledWith(fx.userId);
    expect(await prisma.user.findUnique({ where: { id: fx.userId } })).toBeTruthy();

    built.storageDeletion.enqueueKeys = originalEnqueue;
  }, 120_000);
});

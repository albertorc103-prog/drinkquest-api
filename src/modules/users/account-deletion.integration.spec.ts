/**
 * Integración PostgreSQL real — Fase 6.2
 *
 * Requiere:
 *   DATABASE_URL = DRINKQUEST_TEST_DATABASE_URL (drinkquest_integration_test pinneada)
 *   ACCOUNT_DELETION_IT=1
 *   COMMERCIAL_LEADS_IT=1
 *   NODE_ENV=test
 *   MAIL_ENABLED=false (y sin Stripe/Storage reales)
 *
 * Ejecutar vía tools/fase6-2-run.ps1
 */
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { PrismaClient, Role, CommercialLeadStatus } from '@prisma/client';
import { AccountDeletionService } from './account-deletion.service';
import { BarAccountDeletionService } from './bar-account-deletion.service';
import { CommercialLeadsService } from '../commercial-leads/commercial-leads.service';
import { StorageDeletionService } from '../uploads/storage-deletion.service';
import { SubscriptionCancellationService } from '../subscriptions/subscription-cancellation.service';
import { SubscriptionProviderCancellationPort } from '../subscriptions/subscription-provider-cancellation.port';

const enabled = process.env.ACCOUNT_DELETION_IT === '1';
const AUTHORIZED_IT_DATABASE = 'drinkquest_integration_test';
const PINNED_HOST = 'dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com';
const FIX_PASSWORD = 'ItFixturePass123!';

const IDS = {
  user: '11111111-1111-4111-8111-111111111101',
  third: '11111111-1111-4111-8111-111111111102',
  barOwner: '11111111-1111-4111-8111-111111111103',
  barOwnerStripe: '11111111-1111-4111-8111-111111111104',
  admin: '11111111-1111-4111-8111-111111111105',
  bar: '22222222-2222-4222-8222-222222222201',
  msgThird: '33333333-3333-4333-8333-333333333303',
};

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

(enabled ? describe : describe.skip)('Fase 6.2 PostgreSQL integration', () => {
  let prisma: PrismaClient;
  let accountDeletion: AccountDeletionService;
  let barDeletion: BarAccountDeletionService;
  let commercialLeads: CommercialLeadsService;

  beforeAll(async () => {
    assertPinnedItUrl();
    prisma = new PrismaClient();
    await prisma.$connect();

    const accessRevocation = {
      markRevoked: jest.fn(async () => true),
      forceDisconnect: jest.fn(async () => undefined),
      clearRevoked: jest.fn(async () => undefined),
    };
    const storage = { deleteObject: jest.fn() };
    const storageDeletion = new StorageDeletionService(prisma as any, storage as any);
    const provider = new SubscriptionProviderCancellationPort({
      get: () => undefined,
    } as any);
    const subscriptionCancellation = new SubscriptionCancellationService(
      prisma as any,
      provider,
    );
    // No arrancar workers de polling en IT.
    subscriptionCancellation.onModuleDestroy();
    storageDeletion.onModuleDestroy();

    const notifications = { create: jest.fn(async () => ({})) };
    const mail = {
      isMailEnabled: () => false,
      isConfigured: () => false,
      sendOperationalEmail: jest.fn(),
    };
    const config = {
      get: (key: string) => {
        if (key === 'commercialLeads.notifyTo') return 'it-notify@example.test';
        if (key === 'commercialLeads.privacyPolicyVersion') return '2026-11-web';
        return undefined;
      },
    };

    barDeletion = new BarAccountDeletionService(
      prisma as any,
      storageDeletion,
      accessRevocation as any,
      subscriptionCancellation,
      notifications as any,
      mail as any,
      config as any,
      null as any,
    );
    accountDeletion = new AccountDeletionService(
      prisma as any,
      storageDeletion,
      accessRevocation as any,
      barDeletion,
    );
    // Resolver forwardRef circular.
    (barDeletion as any).userDeletion = accountDeletion;

    commercialLeads = new CommercialLeadsService(prisma as any, mail as any, config as any);
  }, 120_000);

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it('identidad pinneada', async () => {
    const rows = await prisma.$queryRaw`SELECT current_database() AS db`;
    expect((rows as any)[0].db).toBe(AUTHORIZED_IT_DATABASE);
  });

  it('fixtures terceros presentes antes de deletes', async () => {
    const third = await prisma.user.findUnique({ where: { id: IDS.third } });
    expect(third?.bio).toContain('fase6.2');
    const msg = await prisma.chatMessage.findUnique({ where: { id: IDS.msgThird } });
    expect(msg?.senderId).toBe(IDS.third);
  });

  it('ADMIN no puede hard-delete por /me/delete', async () => {
    await expect(
      accountDeletion.deleteOwnAccount(IDS.admin, FIX_PASSWORD),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('USER hard-delete + conserva mensaje de tercero + libera email', async () => {
    const beforeMsg = await prisma.chatMessage.findUnique({ where: { id: IDS.msgThird } });
    expect(beforeMsg?.body).toContain('tercero');

    const result = await accountDeletion.deleteOwnAccount(IDS.user, FIX_PASSWORD);
    expect(result.deleted).toBe(true);

    const gone = await prisma.user.findUnique({ where: { id: IDS.user } });
    expect(gone).toBeNull();

    const afterMsg = await prisma.chatMessage.findUnique({ where: { id: IDS.msgThird } });
    expect(afterMsg?.senderId).toBe(IDS.third);
    expect(afterMsg?.body).toContain('tercero');

    // Re-registro mismo email → nuevo id
    const re = await prisma.user.create({
      data: {
        email: 'user.it.fixture@example.test',
        passwordHash: (await prisma.user.findUnique({ where: { id: IDS.third } }))!
          .passwordHash,
        displayName: 'IT User Rereg',
        role: Role.USER,
      },
    });
    expect(re.id).not.toBe(IDS.user);
    await prisma.user.delete({ where: { id: re.id } });
  }, 120_000);

  it('BAR sin Stripe: hard-delete cierra local y conserva reserva de tercero', async () => {
    const result = await accountDeletion.deleteOwnAccount(IDS.barOwner, FIX_PASSWORD);
    expect(result.deleted).toBe(true);

    const bar = await prisma.bar.findUnique({ where: { id: IDS.bar } });
    expect(bar?.ownerUserId).toBeNull();
    expect(bar?.isActive).toBe(false);

    const reservation = await prisma.barReservation.findFirst({
      where: { barId: IDS.bar, guestName: 'Invitado tercero' },
    });
    expect(reservation).toBeTruthy();
    // Puede estar CANCELLED por cierre comercial; userId de tercero se conserva o null según flujo.
    expect(reservation?.userId === IDS.third || reservation?.userId == null).toBe(true);
  }, 120_000);

  it('BAR con Stripe: bloqueo 409 + assistance request', async () => {
    await expect(
      accountDeletion.deleteOwnAccount(IDS.barOwnerStripe, FIX_PASSWORD),
    ).rejects.toBeInstanceOf(ConflictException);

    const still = await prisma.user.findUnique({ where: { id: IDS.barOwnerStripe } });
    expect(still).toBeTruthy();

    const assist = await barDeletion.requestAssistedDeletion(
      IDS.barOwnerStripe,
      FIX_PASSWORD,
      'fase6.2 it',
    );
    expect(assist.requested).toBe(true);
    const row = await prisma.barDeletionAssistanceRequest.findUnique({
      where: { id: assist.requestId },
    });
    expect(row?.barId).toBeTruthy();
    expect(row?.stripeSubscriptionId).toBe('sub_it_fixture_fake');
  }, 120_000);

  it('commercial lead: persistencia, honeypot, idempotencia, sin crear BAR', async () => {
    const barsBefore = await prisma.bar.count();
    const payload = {
      establishmentName: 'IT Lead Bar',
      contactName: 'Lead Contact',
      email: 'lead.it@example.test',
      phone: '5512345678',
      cityState: 'CDMX',
      planInterest: 'explorer',
      privacyAccepted: true,
      message: 'fase6.2',
    };

    const a = await commercialLeads.submitPublic(payload, 'it-key-1');
    expect(a).toEqual({ received: true });
    const count1 = await prisma.commercialLead.count({
      where: { email: 'lead.it@example.test' },
    });
    expect(count1).toBe(1);

    const b = await commercialLeads.submitPublic(payload, 'it-key-1');
    expect(b).toEqual({ received: true });
    expect(
      await prisma.commercialLead.count({ where: { email: 'lead.it@example.test' } }),
    ).toBe(1);

    const honey = await commercialLeads.submitPublic(
      { ...payload, email: 'honey@example.test', website: 'http://bot' },
      'it-honey',
    );
    expect(honey).toEqual({ received: true });
    expect(
      await prisma.commercialLead.count({ where: { email: 'honey@example.test' } }),
    ).toBe(0);

    expect(await prisma.bar.count()).toBe(barsBefore);

    const listed = await commercialLeads.listAdmin({
      status: CommercialLeadStatus.NEW,
      page: 1,
      limit: 10,
    });
    expect(listed.total).toBeGreaterThanOrEqual(1);
  }, 120_000);

  it('concurrencia: dos deletes USER no tumba la TX (advisory lock)', async () => {
    const hash = (await prisma.user.findUnique({ where: { id: IDS.third } }))!.passwordHash;
    const u1 = await prisma.user.create({
      data: {
        email: 'conc1.it@example.test',
        passwordHash: hash,
        displayName: 'C1',
        role: Role.USER,
      },
    });
    // Un solo usuario: dos llamadas concurrentes — una gana, la otra NotFound/ok idempotente.
    const results = await Promise.allSettled([
      accountDeletion.deleteOwnAccount(u1.id, FIX_PASSWORD),
      accountDeletion.deleteOwnAccount(u1.id, FIX_PASSWORD),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    expect(fulfilled.length).toBeGreaterThanOrEqual(1);
    expect(await prisma.user.findUnique({ where: { id: u1.id } })).toBeNull();
  }, 120_000);
});

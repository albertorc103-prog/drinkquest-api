/**
 * Fixtures ficticios sobre esquema histórico (pre 20261130120000) o ya migrado.
 * Solo IT pinneada. No usa Stripe/Storage/mail reales.
 *
 * Escribe marker en tabla users (emails *.it.fixture) para comprobaciones posteriores.
 */
import { createHash, randomUUID } from 'crypto';
import bcrypt from 'bcrypt';
import { PrismaClient, Role, SubscriptionStatus, QrSessionStatus, BarReservationStatus, ChatRoomType } from '@prisma/client';
import {
  isAuthorizedIntegrationTarget,
  parseDatabaseUrl,
} from './db-url-identity.mjs';

const PASSWORD = 'ItFixturePass123!';
const identity = parseDatabaseUrl(process.env.DATABASE_URL);
if (!identity.ok || !isAuthorizedIntegrationTarget(identity)) {
  console.error('[fixtures] DATABASE_URL no autorizada.');
  process.exit(1);
}

const prisma = new PrismaClient({
  datasources: { db: { url: process.env.DATABASE_URL } },
});

const IDS = {
  user: '11111111-1111-4111-8111-111111111101',
  third: '11111111-1111-4111-8111-111111111102',
  barOwner: '11111111-1111-4111-8111-111111111103',
  barOwnerStripe: '11111111-1111-4111-8111-111111111104',
  admin: '11111111-1111-4111-8111-111111111105',
  bar: '22222222-2222-4222-8222-222222222201',
  barStripe: '22222222-2222-4222-8222-222222222202',
  room: '33333333-3333-4333-8333-333333333301',
  msgUser: '33333333-3333-4333-8333-333333333302',
  msgThird: '33333333-3333-4333-8333-333333333303',
  drinkCat: '44444444-4444-4444-8444-444444444401',
  drink: '44444444-4444-4444-8444-444444444402',
  qr: '55555555-5555-4555-8555-555555555501',
  reservation: '66666666-6666-4666-8666-666666666601',
};

async function upsertUser(id, email, role, displayName) {
  const passwordHash = await bcrypt.hash(PASSWORD, 10);
  await prisma.user.upsert({
    where: { id },
    create: {
      id,
      email,
      passwordHash,
      displayName,
      role,
      emailVerified: true,
      emailVerifiedAt: new Date(),
    },
    update: {
      email,
      passwordHash,
      displayName,
      role,
      deletedAt: null,
    },
  });
}

try {
  console.log('[fixtures] creando datos ficticios…');

  await prisma.drinkCategory.upsert({
    where: { slug: 'it-cat' },
    create: { id: IDS.drinkCat, slug: 'it-cat', name: 'IT Category', sortOrder: 0 },
    update: { name: 'IT Category' },
  });

  const cat = await prisma.drinkCategory.findFirst({ where: { slug: 'it-cat' } });
  if (!cat) throw new Error('drink category missing');

  await prisma.drink.upsert({
    where: { slug: 'it-fixture-drink' },
    create: {
      id: IDS.drink,
      slug: 'it-fixture-drink',
      name: 'IT Fixture Drink',
      categoryId: cat.id,
      rarity: 'COMMON',
      description: 'fixture',
      ingredients: 'agua',
      xpReward: 10,
    },
    update: { name: 'IT Fixture Drink', categoryId: cat.id },
  });

  await upsertUser(IDS.user, 'user.it.fixture@example.test', Role.USER, 'IT User');
  await upsertUser(IDS.third, 'third.it.fixture@example.test', Role.USER, 'IT Third Party');
  await upsertUser(IDS.barOwner, 'bar.it.fixture@example.test', Role.BAR, 'IT Bar Owner');
  await upsertUser(
    IDS.barOwnerStripe,
    'bar-stripe.it.fixture@example.test',
    Role.BAR,
    'IT Bar Stripe',
  );
  await upsertUser(IDS.admin, 'admin.it.fixture@example.test', Role.ADMIN, 'IT Admin');

  await prisma.bar.upsert({
    where: { id: IDS.bar },
    create: {
      id: IDS.bar,
      ownerUserId: IDS.barOwner,
      businessName: 'IT Bar Local',
      slug: 'it-bar-local',
      isActive: true,
    },
    update: {
      ownerUserId: IDS.barOwner,
      businessName: 'IT Bar Local',
      isActive: true,
      deletedAt: null,
    },
  });

  await prisma.bar.upsert({
    where: { id: IDS.barStripe },
    create: {
      id: IDS.barStripe,
      ownerUserId: IDS.barOwnerStripe,
      businessName: 'IT Bar Stripe',
      slug: 'it-bar-stripe',
      isActive: true,
    },
    update: {
      ownerUserId: IDS.barOwnerStripe,
      businessName: 'IT Bar Stripe',
      isActive: true,
      deletedAt: null,
    },
  });

  await prisma.barSubscription.upsert({
    where: { barId: IDS.bar },
    create: {
      barId: IDS.bar,
      status: SubscriptionStatus.TRIAL,
      stripeSubscriptionId: null,
      stripeCustomerId: null,
    },
    update: {
      status: SubscriptionStatus.TRIAL,
      stripeSubscriptionId: null,
      stripeCustomerId: null,
      canceledAt: null,
    },
  });

  await prisma.barSubscription.upsert({
    where: { barId: IDS.barStripe },
    create: {
      barId: IDS.barStripe,
      status: SubscriptionStatus.ACTIVE,
      stripeSubscriptionId: 'sub_it_fixture_fake',
      stripeCustomerId: 'cus_it_fixture_fake',
    },
    update: {
      status: SubscriptionStatus.ACTIVE,
      stripeSubscriptionId: 'sub_it_fixture_fake',
      stripeCustomerId: 'cus_it_fixture_fake',
      canceledAt: null,
    },
  });

  await prisma.chatRoom.upsert({
    where: { id: IDS.room },
    create: {
      id: IDS.room,
      type: ChatRoomType.DIRECT,
      createdById: IDS.user,
    },
    update: {},
  });

  for (const uid of [IDS.user, IDS.third]) {
    await prisma.chatParticipant.upsert({
      where: { roomId_userId: { roomId: IDS.room, userId: uid } },
      create: { roomId: IDS.room, userId: uid },
      update: {},
    });
  }

  await prisma.chatMessage.upsert({
    where: { id: IDS.msgUser },
    create: {
      id: IDS.msgUser,
      roomId: IDS.room,
      senderId: IDS.user,
      body: 'mensaje del usuario fixture',
    },
    update: { body: 'mensaje del usuario fixture', senderId: IDS.user, deletedAt: null },
  });

  await prisma.chatMessage.upsert({
    where: { id: IDS.msgThird },
    create: {
      id: IDS.msgThird,
      roomId: IDS.room,
      senderId: IDS.third,
      body: 'mensaje de tercero fixture — debe conservarse',
    },
    update: {
      body: 'mensaje de tercero fixture — debe conservarse',
      senderId: IDS.third,
      deletedAt: null,
    },
  });

  const drink = await prisma.drink.findFirst({ where: { slug: 'it-fixture-drink' } });
  await prisma.qrSession.upsert({
    where: { id: IDS.qr },
    create: {
      id: IDS.qr,
      barId: IDS.bar,
      drinkId: drink.id,
      tokenHash: createHash('sha256').update('it-qr-token').digest('hex'),
      status: QrSessionStatus.ACTIVE,
      expiresAt: new Date(Date.now() + 86_400_000),
      scannedById: IDS.user,
    },
    update: {
      status: QrSessionStatus.ACTIVE,
      scannedById: IDS.user,
    },
  });

  await prisma.barReservation.upsert({
    where: { id: IDS.reservation },
    create: {
      id: IDS.reservation,
      barId: IDS.bar,
      userId: IDS.third,
      guestName: 'Invitado tercero',
      partySize: 2,
      reservedFor: new Date(Date.now() + 7 * 86_400_000),
      status: BarReservationStatus.CONFIRMED,
    },
    update: {
      userId: IDS.third,
      guestName: 'Invitado tercero',
      status: BarReservationStatus.CONFIRMED,
    },
  });

  // Marker JSON en bio del third para integridad post-migrate.
  await prisma.user.update({
    where: { id: IDS.third },
    data: {
      bio: JSON.stringify({
        fixture: 'fase6.2',
        preserve: true,
        token: randomUUID(),
      }),
    },
  });

  console.log('[fixtures] OK');
  console.log('[fixtures] password=REDACTED (ver constante FIX_PASSWORD en suite IT)');
  console.log(`[fixtures] ids_user=${IDS.user}`);
  console.log(`[fixtures] ids_third=${IDS.third}`);
  console.log(`[fixtures] ids_barOwner=${IDS.barOwner}`);
  console.log(`[fixtures] ids_barOwnerStripe=${IDS.barOwnerStripe}`);
  process.exit(0);
} catch (err) {
  console.error(`[fixtures] ERROR: ${err instanceof Error ? err.message : 'unknown'}`);
  process.exit(1);
} finally {
  await prisma.$disconnect().catch(() => undefined);
}

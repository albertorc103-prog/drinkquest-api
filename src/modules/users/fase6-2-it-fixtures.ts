/**
 * Fixtures aislados por ejecución para IT PostgreSQL (Fase 6.2.3).
 * Solo crea/limpia filas con emails/ids del prefijo de corrida — no TRUNCATE.
 */
import {
  BarReservationStatus,
  ChatRoomType,
  PrismaClient,
  QrSessionStatus,
  ReportStatus,
  ReportTargetType,
  Role,
  SubscriptionStatus,
} from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { createHash, randomUUID } from 'crypto';

export const IT_PASSWORD = 'ItFixturePass123!';

export type ItFixtureSet = {
  runId: string;
  userId: string;
  thirdId: string;
  barOwnerId: string;
  barOwnerStripeId: string;
  adminId: string;
  barId: string;
  barStripeId: string;
  roomId: string;
  msgUserId: string;
  msgThirdId: string;
  drinkId: string;
  qrId: string;
  reservationId: string;
  userReservationId: string;
  reportId: string;
};

function id(): string {
  return randomUUID();
}

export async function createItFixtureSet(prisma: PrismaClient): Promise<ItFixtureSet> {
  const runId = randomUUID().slice(0, 8);
  const passwordHash = await bcrypt.hash(IT_PASSWORD, 10);
  const set: ItFixtureSet = {
    runId,
    userId: id(),
    thirdId: id(),
    barOwnerId: id(),
    barOwnerStripeId: id(),
    adminId: id(),
    barId: id(),
    barStripeId: id(),
    roomId: id(),
    msgUserId: id(),
    msgThirdId: id(),
    drinkId: id(),
    qrId: id(),
    reservationId: id(),
    userReservationId: id(),
    reportId: id(),
  };

  const cat =
    (await prisma.drinkCategory.findFirst({ where: { slug: 'it-cat' } })) ||
    (await prisma.drinkCategory.create({
      data: { slug: 'it-cat', name: 'IT Category', sortOrder: 0 },
    }));

  const drink =
    (await prisma.drink.findFirst({ where: { slug: 'it-fixture-drink' } })) ||
    (await prisma.drink.create({
      data: {
        id: set.drinkId,
        slug: 'it-fixture-drink',
        name: 'IT Fixture Drink',
        categoryId: cat.id,
        rarity: 'COMMON',
        description: 'fixture',
        ingredients: 'agua',
        xpReward: 10,
      },
    }));
  set.drinkId = drink.id;

  const users: Array<{ id: string; email: string; role: Role; name: string }> = [
    { id: set.userId, email: `user.${runId}@it.fixture.test`, role: Role.USER, name: 'IT User' },
    { id: set.thirdId, email: `third.${runId}@it.fixture.test`, role: Role.USER, name: 'IT Third' },
    { id: set.barOwnerId, email: `bar.${runId}@it.fixture.test`, role: Role.BAR, name: 'IT Bar' },
    {
      id: set.barOwnerStripeId,
      email: `bar-stripe.${runId}@it.fixture.test`,
      role: Role.BAR,
      name: 'IT Bar Stripe',
    },
    { id: set.adminId, email: `admin.${runId}@it.fixture.test`, role: Role.ADMIN, name: 'IT Admin' },
  ];
  for (const u of users) {
    await prisma.user.create({
      data: {
        id: u.id,
        email: u.email,
        passwordHash,
        displayName: u.name,
        role: u.role,
        emailVerified: true,
        emailVerifiedAt: new Date(),
        bio: u.id === set.thirdId ? JSON.stringify({ fixture: 'fase6.2', runId }) : null,
        // Avatar propio → fuerza outbox Storage real en hard-delete USER.
        avatarUrl:
          u.id === set.userId ? `avatars/it-${runId}/avatar.png` : null,
      },
    });
  }

  await prisma.bar.create({
    data: {
      id: set.barId,
      ownerUserId: set.barOwnerId,
      businessName: `IT Bar ${runId}`,
      slug: `it-bar-${runId}`,
      isActive: true,
    },
  });
  await prisma.bar.create({
    data: {
      id: set.barStripeId,
      ownerUserId: set.barOwnerStripeId,
      businessName: `IT Bar Stripe ${runId}`,
      slug: `it-bar-stripe-${runId}`,
      isActive: true,
    },
  });

  await prisma.barSubscription.create({
    data: {
      barId: set.barId,
      status: SubscriptionStatus.TRIAL,
      stripeSubscriptionId: null,
      stripeCustomerId: null,
    },
  });
  await prisma.barSubscription.create({
    data: {
      barId: set.barStripeId,
      status: SubscriptionStatus.ACTIVE,
      stripeSubscriptionId: `sub_it_${runId}`,
      stripeCustomerId: `cus_it_${runId}`,
    },
  });

  await prisma.chatRoom.create({
    data: { id: set.roomId, type: ChatRoomType.DIRECT, createdById: set.userId },
  });
  for (const uid of [set.userId, set.thirdId]) {
    await prisma.chatParticipant.create({
      data: { roomId: set.roomId, userId: uid },
    });
  }
  await prisma.chatMessage.create({
    data: {
      id: set.msgUserId,
      roomId: set.roomId,
      senderId: set.userId,
      body: `msg user ${runId}`,
    },
  });
  await prisma.chatMessage.create({
    data: {
      id: set.msgThirdId,
      roomId: set.roomId,
      senderId: set.thirdId,
      body: `mensaje de tercero fixture ${runId}`,
    },
  });

  await prisma.qrSession.create({
    data: {
      id: set.qrId,
      barId: set.barId,
      drinkId: set.drinkId,
      tokenHash: createHash('sha256').update(`it-qr-${runId}`).digest('hex'),
      status: QrSessionStatus.ACTIVE,
      expiresAt: new Date(Date.now() + 86_400_000),
      scannedById: set.userId,
    },
  });

  await prisma.barReservation.create({
    data: {
      id: set.reservationId,
      barId: set.barId,
      userId: set.thirdId,
      guestName: `Invitado tercero ${runId}`,
      partySize: 2,
      reservedFor: new Date(Date.now() + 7 * 86_400_000),
      status: BarReservationStatus.CONFIRMED,
    },
  });
  // Reserva del USER bajo prueba (debe anonimizarse en hard-delete USER).
  await prisma.barReservation.create({
    data: {
      id: set.userReservationId,
      barId: set.barId,
      userId: set.userId,
      guestName: `Invitado user ${runId}`,
      partySize: 1,
      reservedFor: new Date(Date.now() + 7 * 86_400_000),
      status: BarReservationStatus.CONFIRMED,
    },
  });

  // Colección / unlock del tercero (debe sobrevivir deletes ajenos).
  await prisma.userDrinkUnlock.create({
    data: {
      userId: set.thirdId,
      drinkId: set.drinkId,
      barId: set.barId,
      xpEarned: 10,
    },
  });

  await prisma.report.create({
    data: {
      id: set.reportId,
      reporterId: set.thirdId,
      targetUserId: set.userId,
      targetType: ReportTargetType.USER,
      reason: 'SPAM',
      status: ReportStatus.OPEN,
    },
  });

  return set;
}

/** Limpieza acotada a emails de la corrida (best-effort; no falla la suite). */
export async function cleanupItFixtureSet(prisma: PrismaClient, set: ItFixtureSet): Promise<void> {
  const emails = [
    `user.${set.runId}@it.fixture.test`,
    `third.${set.runId}@it.fixture.test`,
    `bar.${set.runId}@it.fixture.test`,
    `bar-stripe.${set.runId}@it.fixture.test`,
    `admin.${set.runId}@it.fixture.test`,
  ];
  try {
    await prisma.commercialLead.deleteMany({
      where: { email: { endsWith: `@it.fixture.test` }, comments: { contains: set.runId } },
    });
  } catch {
    /* ignore */
  }
  try {
    await prisma.barDeletionAssistanceRequest.deleteMany({
      where: { contactEmail: { in: emails } },
    });
  } catch {
    /* ignore */
  }
  // Users CASCADE limpia mucho; bares soft-closed pueden quedar — OK para IT.
  await prisma.user.deleteMany({ where: { email: { in: emails } } });
}

import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  FeedPostType,
  NotificationType,
  QrSessionStatus,
  Role,
  SpecialDrinkApprovalStatus,
  SpecialDrinkStatus,
} from '@prisma/client';
import { resolveAppNow } from '../../common/time/app-clock.util';
import { PrismaService } from '../../database/prisma.service';
import { randomToken, sha256 } from '../../common/utils/crypto.util';
import { NotificationsService } from '../notifications/notifications.service';
import { MissionsService } from '../missions/missions.service';
import { BarMissionsService } from '../bar-missions/bar-missions.service';
import { GlobalEventsService } from '../global-events/global-events.service';
import {
  evaluateSubscriptionActive,
  SUBSCRIPTION_ACCESS_SELECT,
} from '../subscriptions/bar-access.rules';
import { BarAccessService } from '../subscriptions/bar-access.service';
import { BarAccessDeniedException } from '../subscriptions/exceptions/bar-access-denied.exception';
import {
  normalizeSubscriptionPlan,
  shapeAnalyticsForPlan,
} from '../subscriptions/subscription-plan.util';
import { FeedService } from '../feed/feed.service';
import { levelFromTotalXp } from '../../common/utils/level-from-xp.util';
import { assertAgeGateForSensitiveAction } from '../../common/utils/age-gate.util';

export interface QrPayloadResponse {
  sessionId: string;
  businessId: string;
  drinkId: string;
  drinkName: string;
  timestamp: number;
  expiresAt: number;
  token: string;
  isSpecial?: boolean;
  specialDrinkId?: string | null;
  isLimitedEdition?: boolean;
  venueLabel?: string | null;
}

@Injectable()
export class QrService {
  private readonly logger = new Logger(QrService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly notifications: NotificationsService,
    private readonly missions: MissionsService,
    private readonly barMissions: BarMissionsService,
    private readonly globalEvents: GlobalEventsService,
    private readonly barAccess: BarAccessService,
    private readonly feed: FeedService,
  ) {}

  async createSession(
    barOwnerId: string,
    opts: { drinkId?: string; legacyDrinkId?: number; specialDrinkId?: string },
  ): Promise<QrPayloadResponse> {
    const { bar } = await this.barAccess.assertOwnerCanGenerateQr(barOwnerId);

    let drink =
      opts.specialDrinkId != null
        ? await this.resolveSpecialDrink(bar.id, opts.specialDrinkId)
        : opts.drinkId
          ? await this.prisma.drink.findFirst({ where: { id: opts.drinkId, deletedAt: null } })
          : await this.prisma.drink.findFirst({
              where: { legacyId: opts.legacyDrinkId, deletedAt: null },
            });
    if (!drink) throw new NotFoundException('Bebida no encontrada');
    const drinkId = drink.id;
    const isSpecial = !!drink.sourceSpecialDrinkId;

    const menuItem = await this.prisma.barMenuItem.findFirst({
      where: { barId: bar.id, drinkId, active: true, deletedAt: null },
      include: { drink: true },
    });
    if (!menuItem) throw new BadRequestException('Bebida no autorizada en este bar');

    const ttlMin = this.config.get<number>('app.qrSessionTtlMinutes', 10);
    const now = Date.now();
    const expiresAt = new Date(now + ttlMin * 60_000);
    const token = randomToken(24);

    // Un solo QR activo por bebida: regenerar invalida los ACTIVE previos del mismo drink.
    await this.prisma.qrSession.updateMany({
      where: {
        barId: bar.id,
        drinkId,
        status: QrSessionStatus.ACTIVE,
      },
      data: { status: QrSessionStatus.EXPIRED },
    });

    const session = await this.prisma.qrSession.create({
      data: {
        barId: bar.id,
        drinkId,
        tokenHash: sha256(token),
        expiresAt,
        status: QrSessionStatus.ACTIVE,
      },
    });

    this.logger.log(
      JSON.stringify({
        event: 'qr_generate',
        ownerUserId: barOwnerId,
        barId: bar.id,
        sessionId: session.id,
        drinkId,
        isSpecial,
        specialDrinkId: drink.sourceSpecialDrinkId,
      }),
    );

    return {
      sessionId: session.id,
      businessId: bar.id,
      drinkId,
      drinkName: menuItem.drink.name,
      timestamp: now,
      expiresAt: expiresAt.getTime(),
      token,
      isSpecial,
      specialDrinkId: drink.sourceSpecialDrinkId,
      isLimitedEdition: isSpecial,
      venueLabel: isSpecial ? bar.businessName : null,
    };
  }

  private async resolveSpecialDrink(barId: string, specialDrinkId: string) {
    const special = await this.prisma.barSpecialDrink.findFirst({
      where: {
        id: specialDrinkId,
        barId,
        deletedAt: null,
        approvalStatus: SpecialDrinkApprovalStatus.APPROVED,
        status: SpecialDrinkStatus.ACTIVE,
      },
    });
    if (!special) {
      throw new BadRequestException(
        'Bebida especializada no disponible. Debe estar aprobada y activa.',
      );
    }
    const drink = await this.prisma.drink.findFirst({
      where: { sourceSpecialDrinkId: special.id, deletedAt: null },
    });
    if (!drink) {
      throw new BadRequestException(
        'La bebida especializada aún no está lista para QR. Contacta a soporte.',
      );
    }
    return drink;
  }

  async redeem(
    userId: string,
    payload: Pick<QrPayloadResponse, 'sessionId' | 'businessId' | 'drinkId' | 'token' | 'expiresAt'>,
  ) {
    const now = new Date();
    if (Date.now() > payload.expiresAt) {
      await this.markExpired(payload.sessionId);
      throw new BadRequestException('Código QR expirado');
    }

    const actor = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: { id: true, role: true, ageVerifiedAt: true, createdAt: true },
    });
    if (!actor) throw new ForbiddenException('Usuario no autorizado');
    // Defensa en profundidad: solo Role.USER puede canjear (además de RolesGuard en el controller).
    if (actor.role !== Role.USER) {
      throw new ForbiddenException(
        'Esta acción solo está disponible para cuentas de usuario.',
      );
    }
    // Legacy (ageVerifiedAt null) permitido; cuentas nuevas FASE 2 siempre lo tienen.
    assertAgeGateForSensitiveAction(actor);

    const session = await this.prisma.qrSession.findUnique({
      where: { id: payload.sessionId },
      include: { bar: true, drink: true },
    });
    if (!session) throw new NotFoundException('Sesión no encontrada');
    if (session.barId !== payload.businessId || session.drinkId !== payload.drinkId) {
      throw new BadRequestException('Payload inválido');
    }
    if (session.tokenHash !== sha256(payload.token)) {
      throw new BadRequestException('Token de seguridad inválido');
    }
    if (session.status === QrSessionStatus.USED) {
      throw new BadRequestException('Este código ya fue utilizado');
    }
    if (session.status === QrSessionStatus.EXPIRED || session.expiresAt < now) {
      throw new BadRequestException('Código QR expirado');
    }
    if (session.bar.deletedAt || !session.bar.isActive) {
      throw new BadRequestException('El establecimiento no está disponible para canjes.');
    }

    // Estado comercial del local (suscripción + qrEnabled) antes de abrir la transacción.
    const accessCtx = await this.barAccess.resolveByBarId(session.barId);
    this.barAccess.assertCanGenerateQr(accessCtx, now);

    const menuOk = await this.prisma.barMenuItem.findFirst({
      where: { barId: session.barId, drinkId: session.drinkId, active: true, deletedAt: null },
    });
    if (!menuOk) throw new BadRequestException('Bebida no autorizada');

    const existing = await this.prisma.userDrinkUnlock.findUnique({
      where: { userId_drinkId: { userId, drinkId: session.drinkId } },
    });
    if (existing) throw new BadRequestException('Ya desbloqueaste esta bebida');

    const xp = session.drink.xpReward;

    const result = await this.prisma.$transaction(async (tx) => {
      // Revalidación atómica ante cancelación/cierre concurrente del BAR.
      const liveBar = await tx.bar.findFirst({
        where: { id: session.barId, deletedAt: null, isActive: true },
        select: { id: true },
      });
      if (!liveBar) {
        throw new BadRequestException('El establecimiento no está disponible para canjes.');
      }

      const liveSubscription = await tx.barSubscription.findUnique({
        where: { barId: session.barId },
      });
      this.barAccess.assertCanGenerateQr(
        { bar: accessCtx.bar, subscription: liveSubscription },
        new Date(),
      );

      const liveMenu = await tx.barMenuItem.findFirst({
        where: {
          barId: session.barId,
          drinkId: session.drinkId,
          active: true,
          deletedAt: null,
        },
        select: { id: true },
      });
      if (!liveMenu) {
        throw new BadRequestException('Bebida no autorizada');
      }

      // Reclamo condicional: solo una solicitud concurrente puede completar el canje.
      const claimed = await tx.qrSession.updateMany({
        where: {
          id: session.id,
          status: QrSessionStatus.ACTIVE,
          expiresAt: { gt: new Date() },
        },
        data: {
          status: QrSessionStatus.USED,
          scannedById: userId,
          usedAt: new Date(),
        },
      });
      if (claimed.count !== 1) {
        const latest = await tx.qrSession.findUnique({
          where: { id: session.id },
          select: { status: true, expiresAt: true },
        });
        if (!latest || latest.status === QrSessionStatus.EXPIRED || latest.expiresAt < new Date()) {
          throw new BadRequestException('Código QR expirado');
        }
        throw new BadRequestException('Este código ya fue utilizado');
      }

      await tx.userDrinkUnlock.create({
        data: { userId, drinkId: session.drinkId, barId: session.barId, xpEarned: xp },
      });
      await tx.drinkHistoryEntry.create({
        data: { userId, drinkId: session.drinkId, barId: session.barId },
      });
      const current = await tx.user.findUnique({
        where: { id: userId },
        select: { totalXp: true },
      });
      const totalXp = (current?.totalXp ?? 0) + xp;
      return tx.user.update({
        where: { id: userId },
        data: { totalXp, level: levelFromTotalXp(totalXp) },
      });
    });

    // Efectos externos best-effort ÚNICAMENTE después del COMMIT.
    // Un fallo aquí no debe convertir un canje ya confirmado en error HTTP engañoso
    // ni permitir repetir el canje (sesión USED + unlock único por bebida).
    await this.runPostCommitSideEffects(userId, session, xp);

    this.logger.log(
      JSON.stringify({
        event: 'qr_redeem',
        userId,
        sessionId: session.id,
        barId: session.barId,
        drinkId: session.drinkId,
      }),
    );

    return {
      drinkId: session.drinkId,
      legacyDrinkId: session.drink.legacyId,
      drinkName: session.drink.name,
      businessId: session.barId,
      businessName: session.bar.businessName,
      xpEarned: xp,
      rarity: session.drink.rarity,
      totalXp: result.totalXp,
      isSpecial: !!session.drink.sourceSpecialDrinkId,
      specialDrinkId: session.drink.sourceSpecialDrinkId,
      isLimitedEdition: !!session.drink.sourceSpecialDrinkId,
      venueLabel: session.drink.sourceSpecialDrinkId
        ? session.bar.businessName
        : null,
      venueLogoUrl: session.drink.sourceSpecialDrinkId
        ? (session.bar.logoUrl ?? null)
        : null,
      venueBannerUrl: session.drink.sourceSpecialDrinkId
        ? (session.bar.bannerUrl ?? null)
        : null,
      venueImageUrl: session.drink.sourceSpecialDrinkId
        ? (session.bar.bannerUrl ?? session.bar.logoUrl ?? null)
        : null,
      funFact: session.drink.sourceSpecialDrinkId ? session.drink.description : null,
      recipe: session.drink.sourceSpecialDrinkId ? session.drink.ingredients : null,
    };
  }

  async history(barId: string, limit = 50) {
    return this.prisma.qrSession.findMany({
      where: { barId },
      orderBy: { createdAt: 'desc' },
      take: limit,
      include: { drink: { select: { name: true } }, scannedBy: { select: { displayName: true } } },
    });
  }

  async analytics(barId: string) {
    const subscription = await this.prisma.barSubscription.findUnique({
      where: { barId },
      select: SUBSCRIPTION_ACCESS_SELECT,
    });
    const activeDecision = evaluateSubscriptionActive(subscription, resolveAppNow());
    if (!activeDecision.allowed && activeDecision.reason && activeDecision.message) {
      throw new BarAccessDeniedException(activeDecision.reason, activeDecision.message);
    }
    const plan = normalizeSubscriptionPlan(subscription?.plan);

    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const startOfYesterday = new Date(startOfDay);
    startOfYesterday.setDate(startOfYesterday.getDate() - 1);

    const used = await this.prisma.qrSession.findMany({
      where: { barId, status: QrSessionStatus.USED },
      include: { drink: true },
      orderBy: { usedAt: 'asc' },
    });

    const today = used.filter((s) => s.usedAt && s.usedAt >= startOfDay);
    const yesterday = used.filter(
      (s) => s.usedAt && s.usedAt >= startOfYesterday && s.usedAt < startOfDay,
    );
    const counts = new Map<string, number>();
    for (const s of used) {
      counts.set(s.drink.name, (counts.get(s.drink.name) ?? 0) + 1);
    }
    const topEntries = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    const top = topEntries[0];
    const uniqueUsers = new Set(used.map((s) => s.scannedById).filter(Boolean)).size;

    const dayKey = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const todayKey = dayKey(new Date());

    const weeklyActivity = Array.from({ length: 7 }, (_, i) => {
      const d = new Date();
      d.setHours(0, 0, 0, 0);
      d.setDate(d.getDate() - (6 - i));
      const key = dayKey(d);
      return used.filter((s) => s.usedAt && dayKey(s.usedAt) === key).length;
    });

    const peakHours = Array.from({ length: 24 }, () => 0);
    for (const s of used) {
      if (!s.usedAt) continue;
      peakHours[s.usedAt.getHours()] += 1;
    }

    const firstSeen = new Map<string, Date>();
    for (const s of used) {
      const uid = s.scannedById;
      if (!uid || !s.usedAt) continue;
      const prev = firstSeen.get(uid);
      if (!prev || s.usedAt < prev) firstSeen.set(uid, s.usedAt);
    }
    let newUsers = 0;
    for (const firstAt of firstSeen.values()) {
      if (dayKey(firstAt) === todayKey) newUsers += 1;
    }
    const returningUsers = Math.max(0, uniqueUsers - newUsers);

    return shapeAnalyticsForPlan(
      {
        unlocksToday: today.length,
        unlocksYesterday: yesterday.length,
        mostPopularDrink: top?.[0] ?? '—',
        uniqueUsers,
        totalScans: used.length,
        weeklyActivity,
        topDrinks: topEntries.slice(0, 8).map(([name, count]) => ({ name, count })),
        peakHours,
        newUsers,
        returningUsers,
        updatedAt: new Date().toISOString(),
      },
      plan,
    );
  }

  private async markExpired(sessionId: string) {
    await this.prisma.qrSession.updateMany({
      where: { id: sessionId, status: QrSessionStatus.ACTIVE },
      data: { status: QrSessionStatus.EXPIRED },
    });
  }

  private async runPostCommitSideEffects(
    userId: string,
    session: {
      id: string;
      barId: string;
      drinkId: string;
      bar: { businessName: string; logoUrl: string | null; bannerUrl: string | null };
      drink: {
        name: string;
        imageUrl: string | null;
        rarity: string;
        legacyId: number | null;
      };
    },
    xp: number,
  ): Promise<void> {
    const steps: Array<{ name: string; run: () => Promise<unknown> }> = [
      { name: 'missions', run: () => this.missions.onQrUnlock(userId) },
      { name: 'bar_missions', run: () => this.barMissions.onQrUnlock(userId, session.barId) },
      { name: 'global_events', run: () => this.globalEvents.onQrUnlock(userId, session.barId) },
      {
        name: 'notification',
        run: () =>
          this.notifications.create(
            userId,
            NotificationType.QR_UNLOCK,
            '¡Bebida desbloqueada!',
            session.drink.name,
            { drinkId: session.drinkId, barId: session.barId },
          ),
      },
    ];

    for (const step of steps) {
      try {
        await step.run();
      } catch (err) {
        this.logger.warn(
          JSON.stringify({
            event: 'qr_redeem_post_commit_side_effect_failed',
            step: step.name,
            sessionId: session.id,
            userIdHash: userId.slice(0, 8),
            error: err instanceof Error ? err.message : 'unknown',
          }),
        );
      }
    }

    void this.feed.createSystemPostSafe(
      userId,
      FeedPostType.UNLOCK,
      `Desbloqueó ${session.drink.name} en ${session.bar.businessName} (+${xp} XP)`,
      {
        drinkId: session.drinkId,
        drinkName: session.drink.name,
        drinkImageUrl: session.drink.imageUrl,
        rarity: session.drink.rarity,
        catalogNumber: session.drink.legacyId,
        barId: session.barId,
        businessName: session.bar.businessName,
        xpEarned: xp,
      },
    );
  }
}

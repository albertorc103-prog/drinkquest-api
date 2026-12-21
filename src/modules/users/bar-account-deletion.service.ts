import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
  forwardRef,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AccountDeletionStatus,
  BarDeletionAssistanceStatus,
  BarMissionSeasonStatus,
  BarReservationStatus,
  NotificationType,
  Prisma,
  PromotionStatus,
  QrSessionStatus,
  Role,
  RooftopPackageStatus,
  SpecialDrinkStatus,
  SubscriptionEventType,
  SubscriptionStatus,
  VenueEventStatus,
} from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { AccessRevocationService } from '../../common/auth/access-revocation.service';
import { verifyPassword } from '../../common/utils/crypto.util';
import { PrismaService } from '../../database/prisma.service';
import { DEFAULT_COMMERCIAL_NOTIFY_TO } from '../commercial-leads/commercial-lead.constants';
import { MailService } from '../notifications/mail.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SubscriptionCancellationService } from '../subscriptions/subscription-cancellation.service';
import { StorageDeletionService } from '../uploads/storage-deletion.service';
import { AccountDeletionService, DeleteOwnAccountResult } from './account-deletion.service';

export type BarDeletionAssistanceResult = {
  requested: true;
  requestId: string;
  /** Mensaje seguro para UI (sin secretos). */
  message: string;
};

const ANON_GUEST_NAME = 'Usuario eliminado';
const ACTIVE_RESERVATION_STATUSES: BarReservationStatus[] = [
  BarReservationStatus.PENDING,
  BarReservationStatus.CONFIRMED,
];

/**
 * Eliminación definitiva de cuentas BAR (Fase 2.2).
 * Cierra la relación comercial, conserva historial de terceros, hard-delete del titular.
 */
@Injectable()
export class BarAccountDeletionService {
  private readonly logger = new Logger(BarAccountDeletionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storageDeletion: StorageDeletionService,
    private readonly accessRevocation: AccessRevocationService,
    private readonly subscriptionCancellation: SubscriptionCancellationService,
    private readonly notifications: NotificationsService,
    private readonly mail: MailService,
    private readonly config: ConfigService,
    @Inject(forwardRef(() => AccountDeletionService))
    private readonly userDeletion: AccountDeletionService,
  ) {}

  /**
   * Solicitud asistida de cierre BAR (no elimina la cuenta).
   * Usar cuando el hard-delete automático está bloqueado por compromiso Stripe.
   */
  async requestAssistedDeletion(
    userId: string,
    password: string,
    note?: string,
  ): Promise<BarDeletionAssistanceResult> {
    const plain = password?.trim() ?? '';
    if (!plain) throw new UnauthorizedException('Contraseña incorrecta');

    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: { id: true, passwordHash: true, role: true, email: true },
    });
    if (!user) throw new NotFoundException('Usuario no encontrado');
    if (user.role !== Role.BAR) {
      throw new ForbiddenException('Solo cuentas BAR pueden solicitar cierre asistido.');
    }
    if (!(await verifyPassword(plain, user.passwordHash))) {
      throw new UnauthorizedException('Contraseña incorrecta');
    }

    const bar = await this.prisma.bar.findFirst({
      where: { ownerUserId: user.id },
      select: { id: true, businessName: true },
    });
    if (!bar) throw new NotFoundException('Establecimiento asociado no encontrado');

    const sub = await this.prisma.barSubscription.findUnique({ where: { barId: bar.id } });
    const requestId = randomUUID();
    const trimmedNote = note?.trim()?.slice(0, 1000) || null;

    await this.prisma.barDeletionAssistanceRequest.create({
      data: {
        id: requestId,
        userId: user.id,
        barId: bar.id,
        contactEmail: user.email,
        businessName: bar.businessName,
        stripeSubscriptionId: sub?.stripeSubscriptionId ?? null,
        stripeCustomerId: sub?.stripeCustomerId ?? null,
        subscriptionStatus: sub?.status ?? null,
        note: trimmedNote,
        status: BarDeletionAssistanceStatus.OPEN,
      },
    });

    await this.tryNotifyAssistanceRequest({
      requestId,
      businessName: bar.businessName,
      contactEmail: user.email,
      barId: bar.id,
      stripeSubscriptionId: sub?.stripeSubscriptionId ?? null,
      subscriptionStatus: sub?.status ?? null,
      note: trimmedNote,
    });

    return {
      requested: true,
      requestId,
      message:
        'Solicitud de cierre asistido registrada. DrinkQuest revisará la suscripción antes de proceder.',
    };
  }

  async deleteOwnBarAccount(userId: string, password: string): Promise<DeleteOwnAccountResult> {
    const plain = password?.trim() ?? '';
    if (!plain) throw new UnauthorizedException('Contraseña incorrecta');

    const lockKey = this.advisoryLockKey(userId);
    let revokeArmed = false;
    const notifyUserIds: string[] = [];

    try {
      const result = await this.prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${lockKey})`;

          const user = await tx.user.findFirst({
            where: { id: userId, deletedAt: null },
            select: {
              id: true,
              passwordHash: true,
              role: true,
              avatarUrl: true,
            },
          });
          if (!user) throw new NotFoundException('Usuario no encontrado');

          if (user.role === Role.ADMIN || user.role === Role.SUPER_ADMIN) {
            throw new ForbiddenException(
              'Las cuentas administrativas no pueden eliminarse desde esta ruta.',
            );
          }
          if (user.role !== Role.BAR) {
            throw new ForbiddenException('Esta ruta interna solo admite cuentas BAR.');
          }

          if (!(await verifyPassword(plain, user.passwordHash))) {
            throw new UnauthorizedException('Contraseña incorrecta');
          }

          const bar = await tx.bar.findFirst({
            where: { ownerUserId: user.id },
            select: {
              id: true,
              deletedAt: true,
              isActive: true,
              phone: true,
            },
          });
          if (!bar) {
            throw new NotFoundException('Establecimiento asociado no encontrado');
          }

          // Bloqueo de seguridad: no hard-delete automático con Stripe vinculado
          // mientras la cancelación en proveedor no esté autorizada y operativa.
          const billing = await this.assertHardDeleteAllowedForBilling(tx, bar.id);

          // Un solo ownerUserId en el esquema: no hay co-titulares que transferir.
          await this.accessRevocation.markRevoked(user.id);
          revokeArmed = true;
          await this.accessRevocation.forceDisconnect(user.id);

          const now = new Date();

          // 1) Cierre comercial del local (conserva row + medallas/historial de terceros).
          await this.closeCommercialSurface(tx, bar.id, now, notifyUserIds);

          // 2) Suscripción local + outbox proveedor (sin cancelación real Stripe).
          const subOutcome = await this.cancelLocalSubscription(
            tx,
            bar.id,
            user.id,
            now,
            billing.providerCanceled,
          );

          // 3) Keys propias (avatar/feed/chat/UploadAsset) excluyendo medios aún referenciados por el bar.
          const storageKeys = await this.userDeletion.collectOwnedStorageKeys(
            tx,
            user.id,
            user.avatarUrl,
            { barId: bar.id },
          );

          // 4) Datos personales del titular (chat/social/tokens) sin Cascade del Bar.
          await this.userDeletion.anonymizeChatForUserPublic(tx, user.id, now, storageKeys);
          await this.userDeletion.wipeUserOwnedData(tx, user.id);

          await tx.refreshToken.updateMany({
            where: { userId: user.id, revokedAt: null },
            data: { revokedAt: now },
          });
          await tx.refreshToken.deleteMany({ where: { userId: user.id } });
          await tx.deviceToken.deleteMany({ where: { userId: user.id } });
          await tx.passwordReset.deleteMany({ where: { userId: user.id } });
          await tx.emailVerification.deleteMany({ where: { userId: user.id } });
          await tx.report.updateMany({
            where: { targetUserId: user.id },
            data: { targetUserId: null },
          });
          await tx.qrSession.updateMany({
            where: { scannedById: user.id },
            data: { scannedById: null },
          });

          // 5) Desvincular titular (SetNull) y anonimizar contacto personal del local.
          await tx.bar.update({
            where: { id: bar.id },
            data: {
              ownerUserId: null,
              phone: null,
              isActive: false,
              deletedAt: bar.deletedAt ?? now,
            },
          });

          // 6) Outbox R2 en la misma TX (sin deleteObject físico pre-COMMIT).
          const enqueuedStorage = await this.storageDeletion.enqueueKeys(
            tx,
            [...storageKeys],
            user.id,
            'bar_owner_account_deletion',
          );

          const purgeStatus = this.resolvePurgeStatus(subOutcome, enqueuedStorage);
          const auditStatus =
            purgeStatus === 'completed'
              ? AccountDeletionStatus.COMPLETED
              : subOutcome === 'pending'
                ? AccountDeletionStatus.SUBSCRIPTION_PENDING
                : AccountDeletionStatus.STORAGE_PENDING;

          await tx.accountDeletionAudit.create({
            data: {
              id: randomUUID(),
              formerUserId: user.id,
              accountRole: Role.BAR,
              formerBarId: bar.id,
              status: auditStatus,
              completedAt: purgeStatus === 'completed' ? now : null,
            },
          });

          await tx.user.delete({ where: { id: user.id } });

          this.logger.log(
            JSON.stringify({
              event: 'bar_account_hard_deleted',
              formerUserId: user.id,
              formerBarId: bar.id,
              purgeStatus,
              storageJobs: enqueuedStorage,
              subscriptionOutbox: subOutcome,
            }),
          );

          return { deleted: true as const, purgeStatus };
        },
        { timeout: 90_000 },
      );

      // Notificaciones best-effort tras commit (no tumbar eliminación).
      for (const uid of [...new Set(notifyUserIds)]) {
        try {
          await this.notifications.create(
            uid,
            NotificationType.RESERVATION_CANCELLED,
            'Reserva cancelada',
            'El establecimiento canceló tu reserva porque cerró su cuenta comercial en DrinkQuest.',
            { reason: 'bar_account_deletion' },
          );
        } catch {
          // ignore
        }
      }

      return result;
    } catch (err) {
      if (revokeArmed) {
        await this.accessRevocation.clearRevoked(userId);
      }
      throw err;
    }
  }

  private resolvePurgeStatus(
    subOutcome: 'completed' | 'pending',
    storageJobs: number,
  ): DeleteOwnAccountResult['purgeStatus'] {
    if (subOutcome === 'pending' && storageJobs > 0) return 'pending';
    if (subOutcome === 'pending') return 'subscription_pending';
    if (storageJobs > 0) return 'storage_pending';
    return 'completed';
  }

  private advisoryLockKey(userId: string): number {
    const hex = createHash('sha256').update(`account-delete:${userId}`).digest('hex').slice(0, 8);
    return Number.parseInt(hex, 16) | 0;
  }

  /**
   * Impide hard-delete BAR vía web/Android/API directa si hay suscripción Stripe
   * y la cancelación automática no está operativa. Override de emergencia:
   * BAR_HARD_DELETE_ALLOW_STRIPE_LINKED=1 (solo ops tras cancelar en Stripe manualmente).
   */
  private async assertHardDeleteAllowedForBilling(
    tx: Prisma.TransactionClient,
    barId: string,
  ): Promise<{ providerCanceled: boolean }> {
    const sub = await tx.barSubscription.findUnique({
      where: { barId },
      select: { stripeSubscriptionId: true, stripeCustomerId: true, status: true },
    });
    if (!sub?.stripeSubscriptionId?.trim()) return { providerCanceled: false };

    // Override ops: solo tras cancelación manual ya verificada en Stripe.
    if (process.env.BAR_HARD_DELETE_ALLOW_STRIPE_LINKED === '1') {
      return { providerCanceled: false };
    }

    // DEF-06: el worker habilitado no autoriza el hard-delete. Hay que obtener confirmación
    // del proveedor (E.9.18.7: sub ya cancelada verificada en solo lectura, o cancelación
    // ejecutable) antes de borrar la cuenta.
    const cancelOutcome =
      typeof this.subscriptionCancellation?.cancelStripeBeforeHardDelete === 'function'
        ? await this.subscriptionCancellation.cancelStripeBeforeHardDelete({
            barId,
            stripeSubscriptionId: sub.stripeSubscriptionId,
            stripeCustomerId: sub.stripeCustomerId ?? null,
          })
        : 'blocked';
    if (cancelOutcome === 'canceled') return { providerCanceled: true };

    throw new ConflictException({
      statusCode: 409,
      error: 'BAR_DELETION_REQUIRES_ASSISTANCE',
      message:
        'No se puede eliminar automáticamente esta cuenta BAR: existe una suscripción vinculada a Stripe y la cancelación en el proveedor aún no está autorizada. Usa POST /users/me/bar-deletion-assistance-request para solicitar cierre asistido.',
    });
  }

  private async tryNotifyAssistanceRequest(input: {
    requestId: string;
    businessName: string;
    contactEmail: string;
    barId: string;
    stripeSubscriptionId: string | null;
    subscriptionStatus: string | null;
    note: string | null;
  }): Promise<void> {
    const to =
      this.config.get<string>('commercialLeads.notifyTo') ||
      process.env.COMMERCIAL_LEADS_NOTIFY_TO?.trim() ||
      process.env.BAR_DELETION_ASSIST_NOTIFY_TO?.trim() ||
      DEFAULT_COMMERCIAL_NOTIFY_TO;

    if (!this.mail.isMailEnabled() || !this.mail.isConfigured()) {
      await this.prisma.barDeletionAssistanceRequest.update({
        where: { id: input.requestId },
        data: { notifyError: 'mail_disabled_or_unconfigured' },
      });
      return;
    }

    const subject = `[DrinkQuest] Solicitud asistida de cierre BAR — ${input.businessName}`;
    const text = [
      'Solicitud de cierre asistido (hard-delete automático bloqueado por Stripe).',
      '',
      `Request ID: ${input.requestId}`,
      `Bar ID: ${input.barId}`,
      `Negocio: ${input.businessName}`,
      `Contacto: ${input.contactEmail}`,
      `Stripe subscription: ${input.stripeSubscriptionId ?? 'n/a'}`,
      `Estado local: ${input.subscriptionStatus ?? 'n/a'}`,
      input.note ? `Nota: ${input.note}` : null,
      '',
      'No se eliminó la cuenta. Revisar cancelación en Stripe antes de autorizar el cierre.',
    ]
      .filter(Boolean)
      .join('\n');

    try {
      await this.mail.sendOperationalEmail(to, subject, text);
      await this.prisma.barDeletionAssistanceRequest.update({
        where: { id: input.requestId },
        data: { notifiedAt: new Date(), notifyError: null },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'unknown';
      await this.prisma.barDeletionAssistanceRequest.update({
        where: { id: input.requestId },
        data: { notifyError: message.slice(0, 500) },
      });
      this.logger.warn(
        JSON.stringify({
          event: 'bar_deletion_assistance_notify_failed',
          requestIdHash: createHash('sha256').update(input.requestId).digest('hex').slice(0, 12),
          error: message.slice(0, 200),
        }),
      );
    }
  }

  private async closeCommercialSurface(
    tx: Prisma.TransactionClient,
    barId: string,
    now: Date,
    notifyUserIds: string[],
  ): Promise<void> {
    // QR pendientes: invalidar (USED históricos se conservan).
    await tx.qrSession.updateMany({
      where: { barId, status: QrSessionStatus.ACTIVE },
      data: { status: QrSessionStatus.EXPIRED },
    });

    await tx.barPromotion.updateMany({
      where: { barId, status: PromotionStatus.ACTIVE },
      data: { status: PromotionStatus.PAUSED },
    });

    await tx.barSpecialDrink.updateMany({
      where: { barId, deletedAt: null, status: SpecialDrinkStatus.ACTIVE },
      data: { status: SpecialDrinkStatus.ARCHIVED },
    });

    await tx.barVenueEvent.updateMany({
      where: { barId, deletedAt: null, status: VenueEventStatus.ACTIVE },
      data: { status: VenueEventStatus.ARCHIVED },
    });

    await tx.barRooftopPackage.updateMany({
      where: { barId, deletedAt: null, status: RooftopPackageStatus.ACTIVE },
      data: { status: RooftopPackageStatus.ARCHIVED },
    });

    await tx.barMissionSeason.updateMany({
      where: { barId, deletedAt: null, status: BarMissionSeasonStatus.ACTIVE },
      data: { status: BarMissionSeasonStatus.ENDED },
    });

    await tx.barMenuItem.updateMany({
      where: { barId, active: true, deletedAt: null },
      data: { active: false },
    });

    // Reservas futuras/activas: cancelar sin borrar PII de comensales.
    const reservations = await tx.barReservation.findMany({
      where: {
        barId,
        status: { in: ACTIVE_RESERVATION_STATUSES },
        reservedFor: { gte: now },
      },
      select: { id: true, userId: true },
    });
    for (const row of reservations) {
      await tx.barReservation.update({
        where: { id: row.id },
        data: {
          status: BarReservationStatus.CANCELLED,
          resolvedAt: now,
          barResponse:
            'Cancelada automáticamente por cierre comercial de la cuenta del establecimiento.',
          // Conserva guestName/userId de terceros; no anonimiza comensales ajenos.
        },
      });
      if (row.userId) notifyUserIds.push(row.userId);
    }

    // Soft-close bar (owner se anula después).
    await tx.bar.update({
      where: { id: barId },
      data: {
        isActive: false,
        deletedAt: now,
      },
    });
  }

  private async cancelLocalSubscription(
    tx: Prisma.TransactionClient,
    barId: string,
    formerUserId: string,
    now: Date,
    providerConfirmedCanceled = false,
  ): Promise<'completed' | 'pending'> {
    const sub = await tx.barSubscription.findUnique({ where: { barId } });
    if (!sub) {
      return 'completed';
    }

    const previous = sub.status;
    await tx.barSubscription.update({
      where: { id: sub.id },
      data: {
        status: SubscriptionStatus.CANCELED,
        canceledAt: sub.canceledAt ?? now,
        qrEnabled: false,
        promoEnabled: false,
        statusReason: 'bar_account_deletion',
        lastStatusChangedAt: now,
      },
    });
    await tx.barSubscriptionEvent.create({
      data: {
        subscriptionId: sub.id,
        barId,
        eventType: SubscriptionEventType.STATUS_CHANGED,
        actorUserId: formerUserId,
        actorSource: 'system',
        previousStatus: previous,
        newStatus: SubscriptionStatus.CANCELED,
        reason: 'bar_account_deletion',
        payload: {
          note: 'Cancelación local. Cancelación en Stripe requiere autorización comercial.',
        },
      },
    });

    return this.subscriptionCancellation.enqueueForBar(tx, {
      barId,
      formerUserId,
      stripeSubscriptionId: sub.stripeSubscriptionId,
      stripeCustomerId: sub.stripeCustomerId,
      providerConfirmedCanceled,
    });
  }
}

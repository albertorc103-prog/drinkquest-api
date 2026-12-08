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
import {
  AccountDeletionStatus,
  BarReservationStatus,
  Prisma,
  Role,
} from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { AccessRevocationService } from '../../common/auth/access-revocation.service';
import { verifyPassword } from '../../common/utils/crypto.util';
import { PrismaService } from '../../database/prisma.service';
import { StorageDeletionService } from '../uploads/storage-deletion.service';
import {
  extractOwnedObjectKey,
  isAccountDeletionObjectKey,
  urlReferencesObjectKey,
} from '../uploads/utils/storage-key.util';
import { BarAccountDeletionService } from './bar-account-deletion.service';

export type DeleteOwnAccountResult = {
  /** Contrato Android existente: cuenta terminada y datos personales retirados de DB. */
  deleted: true;
  /**
   * Semántica ampliada (retrocompatible: clientes que solo leen `deleted` no rompen).
   * - completed: DB + outboxes sin pendientes conocidos
   * - storage_pending: DB hecha; outbox de archivos aún en cola
   * - subscription_pending: DB hecha; cancelación en proveedor de pagos pendiente/bloqueada
   * - pending: storage y suscripción pendientes
   */
  purgeStatus: 'completed' | 'storage_pending' | 'subscription_pending' | 'pending';
};

const ANON_GUEST_NAME = 'Usuario eliminado';
const ACTIVE_RESERVATION_STATUSES: BarReservationStatus[] = [
  BarReservationStatus.PENDING,
  BarReservationStatus.CONFIRMED,
];

@Injectable()
export class AccountDeletionService {
  private readonly logger = new Logger(AccountDeletionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storageDeletion: StorageDeletionService,
    private readonly accessRevocation: AccessRevocationService,
    @Inject(forwardRef(() => BarAccountDeletionService))
    private readonly barAccountDeletion: BarAccountDeletionService,
  ) {}

  /** Proxy a solicitud asistida BAR (no elimina). */
  requestBarDeletionAssistance(userId: string, password: string, note?: string) {
    return this.barAccountDeletion.requestAssistedDeletion(userId, password, note);
  }

  /**
   * Dispatcher: USER → hard delete personal; BAR → cierre comercial + hard delete titular.
   * ADMIN/SUPER_ADMIN rechazados. El userId sale del JWT (nunca del body).
   * BAR con Stripe vinculado y sin cancelación operativa → 409 (ver BarAccountDeletionService).
   */
  async deleteOwnAccount(userId: string, password: string): Promise<DeleteOwnAccountResult> {
    const plain = password?.trim() ?? '';
    if (!plain) throw new UnauthorizedException('Contraseña incorrecta');

    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: { id: true, role: true },
    });
    if (!user) throw new NotFoundException('Usuario no encontrado');

    if (user.role === Role.ADMIN || user.role === Role.SUPER_ADMIN) {
      throw new ForbiddenException(
        'Las cuentas administrativas no pueden eliminarse desde esta ruta.',
      );
    }
    if (user.role === Role.BAR) {
      return this.barAccountDeletion.deleteOwnBarAccount(userId, password);
    }
    if (user.role !== Role.USER) {
      throw new ForbiddenException('Tipo de cuenta no admitido para eliminación.');
    }
    return this.deleteOwnUserAccount(userId, password);
  }

  async deleteOwnUserAccount(userId: string, password: string): Promise<DeleteOwnAccountResult> {
    const plain = password?.trim() ?? '';
    if (!plain) throw new UnauthorizedException('Contraseña incorrecta');

    // Lock de aplicación por usuario (multi-instancia vía advisory lock PostgreSQL).
    const lockKey = this.advisoryLockKey(userId);
    let revokeArmed = false;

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

          if (user.role !== Role.USER) {
            throw new ForbiddenException(
              'El flujo USER de eliminación solo admite cuentas de usuario final.',
            );
          }

          if (!(await verifyPassword(plain, user.passwordHash))) {
            throw new UnauthorizedException('Contraseña incorrecta');
          }

          // Revocación inmediata (best-effort). Si la TX falla después, clearRevoked.
          await this.accessRevocation.markRevoked(user.id);
          revokeArmed = true;
          await this.accessRevocation.forceDisconnect(user.id);

          const storageKeys = await this.collectOwnedStorageKeys(tx, user.id, user.avatarUrl);
          const now = new Date();

          await this.unlinkReservations(tx, user.id, now);
          await this.anonymizeChatForUser(tx, user.id, now, storageKeys);
          await this.wipeUserOwnedData(tx, user.id);

          // Tokens y dispositivos.
          await tx.refreshToken.updateMany({
            where: { userId: user.id, revokedAt: null },
            data: { revokedAt: now },
          });
          await tx.refreshToken.deleteMany({ where: { userId: user.id } });
          await tx.deviceToken.deleteMany({ where: { userId: user.id } });
          await tx.passwordReset.deleteMany({ where: { userId: user.id } });
          await tx.emailVerification.deleteMany({ where: { userId: user.id } });

          // FKs históricas ya SetNull en schema; limpieza explícita defensiva.
          await tx.report.updateMany({
            where: { targetUserId: user.id },
            data: { targetUserId: null },
          });
          await tx.qrSession.updateMany({
            where: { scannedById: user.id },
            data: { scannedById: null },
          });

          const enqueued = await this.storageDeletion.enqueueKeys(tx, [...storageKeys], user.id);
          const purgeStatus: DeleteOwnAccountResult['purgeStatus'] =
            enqueued > 0 ? 'storage_pending' : 'completed';

          await tx.accountDeletionAudit.create({
            data: {
              id: randomUUID(),
              formerUserId: user.id,
              accountRole: Role.USER,
              status:
                purgeStatus === 'storage_pending'
                  ? AccountDeletionStatus.STORAGE_PENDING
                  : AccountDeletionStatus.COMPLETED,
              completedAt: purgeStatus === 'completed' ? now : null,
            },
          });

          // Hard delete: libera el email para un registro nuevo con otro userId.
          await tx.user.delete({ where: { id: user.id } });

          this.logger.log(
            JSON.stringify({
              event: 'user_account_hard_deleted',
              formerUserId: user.id,
              purgeStatus,
              storageJobs: enqueued,
            }),
          );

          return { deleted: true as const, purgeStatus };
        },
        { timeout: 60_000 },
      );
      // Commit OK: conservar denylist hasta TTL (access JWT residual).
      return result;
    } catch (err) {
      if (revokeArmed) {
        await this.accessRevocation.clearRevoked(userId);
      }
      throw err;
    }
  }

  /**
   * Soft-delete administrativo (moderación). No hard-delete.
   * Impide reactivación automática en register.
   */
  async adminDeactivateUser(userId: string): Promise<{ deleted: true }> {
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findFirst({
        where: { id: userId, deletedAt: null },
        select: { id: true, role: true },
      });
      if (!user) throw new NotFoundException('Usuario no encontrado');

      await this.accessRevocation.markRevoked(user.id);
      await this.accessRevocation.forceDisconnect(user.id);

      const storageKeys = new Set<string>();
      await this.anonymizeChatForUser(tx, user.id, now, storageKeys);
      await this.wipeUserOwnedData(tx, user.id);
      await tx.refreshToken.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: now },
      });
      await tx.deviceToken.deleteMany({ where: { userId: user.id } });
      await tx.user.update({
        where: { id: user.id },
        data: {
          deletedAt: now,
          isOnline: false,
          avatarUrl: null,
          bio: null,
          totalXp: 0,
          level: 1,
          coins: 0,
          loginStreakDays: 0,
          lastLoginEpochDay: 0,
          streakBonusTierClaimed: 0,
          dailyChestClaimedDay: 0,
          questProgress: Prisma.DbNull,
          achievementProgress: Prisma.DbNull,
        },
      });
    });
    return { deleted: true };
  }

  /** Usado por register: soft-deleted no se reactiva. */
  assertEmailAvailableForNewRegistration(existing: {
    id: string;
    deletedAt: Date | null;
  } | null): void {
    if (!existing) return;
    if (!existing.deletedAt) {
      throw new ConflictException('El email ya está registrado');
    }
    // Soft-delete administrativo / histórico: no reactivar ni purgar masivamente.
    throw new ConflictException(
      'Este correo no está disponible. Si crees que es un error, contacta a soporte de DrinkQuest.',
    );
  }

  private advisoryLockKey(userId: string): number {
    const hex = createHash('sha256').update(`account-delete:${userId}`).digest('hex').slice(0, 8);
    // Entero signed 32-bit para pg_advisory_xact_lock(int).
    return Number.parseInt(hex, 16) | 0;
  }

  /**
   * Recolecta objectKeys propios ANTES de borrar UploadAsset / feed / chat.
   * Titularidad: avatar + feed + chat propios + filas UploadAsset del owner.
   * Opcional `barId`: excluye medios aún referenciados por el local soft-closed.
   */
  async collectOwnedStorageKeys(
    tx: Prisma.TransactionClient,
    userId: string,
    avatarUrl: string | null,
    opts?: { barId?: string },
  ): Promise<Set<string>> {
    const keys = new Set<string>();
    const avatarKey = extractOwnedObjectKey(avatarUrl);
    if (avatarKey) keys.add(avatarKey);

    const posts = await tx.feedPost.findMany({
      where: { authorId: userId },
      select: { imageUrl: true, imageKey: true },
    });
    for (const post of posts) {
      const fromKey = extractOwnedObjectKey(post.imageKey);
      const fromUrl = extractOwnedObjectKey(post.imageUrl);
      if (fromKey) keys.add(fromKey);
      if (fromUrl) keys.add(fromUrl);
    }

    const messages = await tx.chatMessage.findMany({
      where: { senderId: userId },
      select: { imageUrl: true, imageKey: true, audioUrl: true },
    });
    for (const msg of messages) {
      for (const candidate of [msg.imageKey, msg.imageUrl, msg.audioUrl]) {
        const key = extractOwnedObjectKey(candidate);
        if (key) keys.add(key);
      }
    }

    // SEC-7A-09 storage: capturar UploadAsset.objectKey antes del wipe (no asumir por URL sola).
    const assets = await tx.uploadAsset.findMany({
      where: { ownerUserId: userId },
      select: {
        objectKey: true,
        barMedalDesignProposals: { select: { id: true }, take: 1 },
      },
    });
    for (const asset of assets) {
      if (asset.barMedalDesignProposals.length > 0) continue; // Restrict / arte aún referenciado
      if (!isAccountDeletionObjectKey(asset.objectKey)) continue;
      keys.add(asset.objectKey);
    }

    if (opts?.barId) {
      const preserved = await this.collectSurvivingBarMediaKeys(tx, opts.barId);
      for (const key of preserved) keys.delete(key);
    }

    await this.excludeGloballyReferencedKeys(tx, keys);

    return keys;
  }

  /** Medios del local que permanecen referenciados tras soft-close comercial. */
  private async collectSurvivingBarMediaKeys(
    tx: Prisma.TransactionClient,
    barId: string,
  ): Promise<Set<string>> {
    const preserved = new Set<string>();
    const addFromUrl = (url: string | null | undefined) => {
      const key = extractOwnedObjectKey(url, [
        'avatars/',
        'feed/',
        'chat/',
        'drinks/',
        'promotions/',
        'medals/',
      ]);
      if (key) preserved.add(key);
    };

    const bar = await tx.bar.findUnique({
      where: { id: barId },
      select: { logoUrl: true, bannerUrl: true },
    });
    addFromUrl(bar?.logoUrl);
    addFromUrl(bar?.bannerUrl);

    const [promos, drinks, events, rooftops] = await Promise.all([
      tx.barPromotion.findMany({ where: { barId }, select: { imageUrl: true } }),
      tx.barSpecialDrink.findMany({ where: { barId }, select: { imageUrl: true } }),
      tx.barVenueEvent.findMany({ where: { barId }, select: { imageUrl: true } }),
      tx.barRooftopPackage.findMany({ where: { barId }, select: { imageUrl: true } }),
    ]);
    for (const row of [...promos, ...drinks, ...events, ...rooftops]) {
      addFromUrl(row.imageUrl);
    }
    return preserved;
  }

  /**
   * No borrar catálogo global / eventos globales todavía apuntados por imageKey|imageUrl.
   * Solo inspecciona candidatos ya en el set (sin limpieza histórica masiva).
   */
  private async excludeGloballyReferencedKeys(
    tx: Prisma.TransactionClient,
    keys: Set<string>,
  ): Promise<void> {
    if (keys.size === 0) return;
    const candidates = [...keys];

    const catalogDrinks = await tx.drink.findMany({
      where: {
        OR: [
          { imageKey: { in: candidates } },
          { imageUrl: { in: candidates } },
        ],
      },
      select: { imageKey: true, imageUrl: true },
      take: 500,
    });
    for (const drink of catalogDrinks) {
      for (const key of candidates) {
        if (
          urlReferencesObjectKey(drink.imageKey, key) ||
          urlReferencesObjectKey(drink.imageUrl, key)
        ) {
          keys.delete(key);
        }
      }
    }

    // URLs absolutas en catálogo: barrido acotado por candidatos drinks/*
    const drinkFolderKeys = candidates.filter((k) => k.startsWith('drinks/'));
    if (drinkFolderKeys.length > 0) {
      const withUrls = await tx.drink.findMany({
        where: { imageUrl: { not: null }, deletedAt: null },
        select: { imageUrl: true, imageKey: true },
        take: 500,
      });
      for (const drink of withUrls) {
        for (const key of drinkFolderKeys) {
          if (
            urlReferencesObjectKey(drink.imageKey, key) ||
            urlReferencesObjectKey(drink.imageUrl, key)
          ) {
            keys.delete(key);
          }
        }
      }
    }

    const globalEvents = await tx.globalEvent.findMany({
      where: { imageUrl: { not: null }, deletedAt: null },
      select: { imageUrl: true },
      take: 200,
    });
    for (const ev of globalEvents) {
      for (const key of candidates) {
        if (urlReferencesObjectKey(ev.imageUrl, key)) keys.delete(key);
      }
    }
  }

  /**
   * Reservas:
   * - Futuras/activas (PENDING/CONFIRMED): cancelar + anonimizar + desvincular user.
   * - Completadas/canceladas/declinadas: anonimizar + desvincular (conserva ops del bar).
   * No elimina filas del establecimiento ni reservas de otros clientes.
   */
  private async unlinkReservations(
    tx: Prisma.TransactionClient,
    userId: string,
    now: Date,
  ): Promise<void> {
    const reservations = await tx.barReservation.findMany({
      where: { userId },
      select: { id: true, status: true, reservedFor: true },
    });

    for (const row of reservations) {
      const isActiveLike =
        ACTIVE_RESERVATION_STATUSES.includes(row.status) && row.reservedFor.getTime() >= now.getTime();

      await tx.barReservation.update({
        where: { id: row.id },
        data: {
          userId: null,
          guestName: ANON_GUEST_NAME,
          notes: null,
          ...(isActiveLike
            ? {
                status: BarReservationStatus.CANCELLED,
                resolvedAt: now,
                barResponse: 'Cancelada automáticamente por eliminación de cuenta del comensal.',
              }
            : {}),
        },
      });
    }
  }

  /** Expuesto para reutilizar en eliminación BAR (titular). */
  async anonymizeChatForUserPublic(
    tx: Prisma.TransactionClient,
    userId: string,
    now: Date,
    storageKeys: Set<string>,
  ): Promise<void> {
    return this.anonymizeChatForUser(tx, userId, now, storageKeys);
  }

  /**
   * Chat: no borrar salas DIRECT.
   * Anonimiza mensajes propios, retira participación, preserva mensajes de terceros.
   */
  private async anonymizeChatForUser(
    tx: Prisma.TransactionClient,
    userId: string,
    now: Date,
    storageKeys: Set<string>,
  ): Promise<void> {
    const ownMessages = await tx.chatMessage.findMany({
      where: { senderId: userId },
      select: { id: true, imageKey: true, imageUrl: true, audioUrl: true },
    });
    for (const msg of ownMessages) {
      for (const candidate of [msg.imageKey, msg.imageUrl, msg.audioUrl]) {
        const key = extractOwnedObjectKey(candidate);
        if (key) storageKeys.add(key);
      }
    }

    if (ownMessages.length > 0) {
      // No marcar deletedAt: deben seguir visibles como placeholder "Usuario eliminado"
      // para no romper el hilo de terceros (las queries filtran deletedAt: null).
      await tx.chatMessage.updateMany({
        where: { senderId: userId },
        data: {
          body: null,
          imageUrl: null,
          imageKey: null,
          audioUrl: null,
          audioDurationMs: null,
          senderId: null,
        },
      });
    }

    await tx.messageReaction.deleteMany({ where: { userId } });
    await tx.messageRead.deleteMany({ where: { userId } });
    await tx.chatParticipant.deleteMany({ where: { userId } });
    await tx.chatRoom.updateMany({
      where: { createdById: userId },
      data: { createdById: null },
    });
  }

  /** Progreso, social, feed propio, notificaciones — sin tocar salas ni reservas. */
  async wipeUserOwnedData(tx: Prisma.TransactionClient, userId: string): Promise<void> {
    // Modelos introducidos en B2 (places / rewards / assets / prefs) — conservar al portar B1.
    await tx.placeVisit.deleteMany({ where: { userId } });
    await tx.placeReview.deleteMany({ where: { userId } });
    await tx.gamificationReward.deleteMany({ where: { userId } });
    // No borrar UploadAsset aún referenciado por propuestas de medalla (onDelete: Restrict).
    await tx.uploadAsset.deleteMany({
      where: {
        ownerUserId: userId,
        barMedalDesignProposals: { none: {} },
      },
    });
    await tx.userNotificationPreferences.deleteMany({ where: { userId } });
    await tx.promotionAnalyticsEvent.updateMany({
      where: { userId },
      data: { userId: null },
    });
    await tx.report.updateMany({
      where: { reporterId: userId },
      data: { reporterId: null },
    });

    await tx.postLike.deleteMany({ where: { userId } });
    await tx.postCommentLike.deleteMany({ where: { userId } });
    await tx.feedPost.deleteMany({ where: { authorId: userId } });
    await tx.postComment.deleteMany({ where: { authorId: userId } });
    await tx.userDrinkUnlock.deleteMany({ where: { userId } });
    await tx.drinkHistoryEntry.deleteMany({ where: { userId } });
    await tx.userFavoriteDrink.deleteMany({ where: { userId } });
    await tx.userMission.deleteMany({ where: { userId } });
    await tx.userAchievement.deleteMany({ where: { userId } });
    await tx.userBarMissionProgress.deleteMany({ where: { userId } });
    await tx.userBarMedal.deleteMany({ where: { userId } });
    await tx.userGlobalEventProgress.deleteMany({ where: { userId } });
    await tx.userGlobalEventMedal.deleteMany({ where: { userId } });
    await tx.notification.deleteMany({ where: { userId } });
    await tx.userPromotionActivation.deleteMany({ where: { userId } });
    await tx.friendship.deleteMany({
      where: { OR: [{ userAId: userId }, { userBId: userId }] },
    });
    await tx.friendRequest.deleteMany({
      where: { OR: [{ senderId: userId }, { receiverId: userId }] },
    });
    await tx.userBlock.deleteMany({
      where: { OR: [{ initiatorId: userId }, { targetId: userId }] },
    });
  }
}

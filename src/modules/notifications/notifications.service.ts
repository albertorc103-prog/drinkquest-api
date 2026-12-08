import {
  BadRequestException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { NotificationType, Prisma, Role } from '@prisma/client';
import { userAccountAdvisoryLockKey } from '../../common/auth/session-security.util';
import { PrismaService } from '../../database/prisma.service';
import { RealtimeHub } from '../../common/realtime/realtime-hub.service';
import { FcmService } from './fcm.service';

const NEWS_COCKTAIL_TYPES: NotificationType[] = [
  NotificationType.SPECIAL_DRINK_PUBLISHED,
];

const NEWS_PROMO_TYPES: NotificationType[] = [
  NotificationType.PROMOTION_PUBLISHED,
];

const NEWS_ROOFTOP_TYPES: NotificationType[] = [
  NotificationType.ROOFTOP_PACKAGE_PUBLISHED,
];

/** Inbox de la app (campana): menciones + solicitudes/aceptaciones de amistad. */
const INBOX_NOTIFICATION_TYPES: NotificationType[] = [
  NotificationType.FEED_MENTION,
  NotificationType.FRIEND_REQUEST,
  NotificationType.FRIEND_ACCEPTED,
];

const RESERVATION_PUSH_TYPES: NotificationType[] = [
  NotificationType.RESERVATION_CREATED,
  NotificationType.RESERVATION_CONFIRMED,
  NotificationType.RESERVATION_DECLINED,
  NotificationType.RESERVATION_CANCELLED,
];

const MODERATION_PUSH_TYPES: NotificationType[] = [
  NotificationType.SPECIAL_DRINK_APPROVED,
  NotificationType.SPECIAL_DRINK_REJECTED,
  NotificationType.SPECIAL_DRINK_FLAGGED,
  NotificationType.PROMOTION_APPROVED,
  NotificationType.PROMOTION_REJECTED,
  NotificationType.PROMOTION_FLAGGED,
  NotificationType.ROOFTOP_VERIFIED,
  NotificationType.ROOFTOP_REJECTED,
  NotificationType.ROOFTOP_PACKAGE_APPROVED,
  NotificationType.ROOFTOP_PACKAGE_REJECTED,
  NotificationType.ROOFTOP_PACKAGE_FLAGGED,
];

export type NotificationPreferencesDto = {
  pushEnabled: boolean;
  reservationsEnabled: boolean;
  moderationEnabled: boolean;
  chatEnabled: boolean;
};

const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferencesDto = {
  pushEnabled: true,
  reservationsEnabled: true,
  moderationEnabled: true,
  chatEnabled: true,
};

export type NewsNotificationCategory = 'cocktails' | 'promotions' | 'rooftop';

function typesForNewsCategory(category: NewsNotificationCategory): NotificationType[] {
  switch (category) {
    case 'cocktails':
      return NEWS_COCKTAIL_TYPES;
    case 'promotions':
      return NEWS_PROMO_TYPES;
    case 'rooftop':
      return NEWS_ROOFTOP_TYPES;
  }
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeHub,
    private readonly fcm: FcmService,
  ) {}

  /**
   * Vincula token FCM a usuario + familia de sesión (`fid` del access JWT).
   * JWT sin fid → no crea registro privado (legacy access).
   * Familia inválida/revocada → 401.
   */
  async registerDeviceToken(
    userId: string,
    token: string,
    platform = 'android',
    familyId?: string | null,
  ) {
    const trimmed = token.trim();
    if (!trimmed) {
      throw new BadRequestException('Token FCM vacío');
    }
    const fid =
      typeof familyId === 'string' && familyId.trim()
        ? familyId.trim().toLowerCase()
        : '';
    if (!fid) {
      // Access legacy sin fid: no inventar familia ni registrar push privado.
      throw new BadRequestException(
        'Sesión sin familia; vuelve a iniciar sesión para activar notificaciones.',
      );
    }

    // Token FCM único → un usuario/familia. Reasignación al cambiar de cuenta.
    // No se registra el token completo en logs (SEC-7A-09).
    return this.prisma.$transaction(async (tx) => {
      if (typeof (tx as { $executeRaw?: unknown }).$executeRaw === 'function') {
        const lockKey = userAccountAdvisoryLockKey(userId);
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${lockKey})`;
      }

      const activeFamily = await tx.refreshToken.findFirst({
        where: {
          userId,
          familyId: fid,
          revokedAt: null,
          expiresAt: { gt: new Date() },
        },
        select: { id: true },
      });
      if (!activeFamily) {
        throw new UnauthorizedException('Sesión revocada');
      }

      const existing = await tx.deviceToken.findUnique({
        where: { token: trimmed },
        select: { id: true, userId: true },
      });
      if (existing) {
        return tx.deviceToken.update({
          where: { token: trimmed },
          data: { userId, platform, familyId: fid },
        });
      }
      return tx.deviceToken.create({
        data: { userId, token: trimmed, platform, familyId: fid },
      });
    });
  }

  async unregisterDeviceToken(userId: string, token: string) {
    const trimmed = token.trim();
    if (!trimmed) {
      return { ok: true };
    }
    // Alcance: solo el token del caller (logout individual vía Android unregister).
    await this.prisma.deviceToken.deleteMany({
      where: { userId, token: trimmed },
    });
    return { ok: true };
  }

  async getPreferences(userId: string): Promise<NotificationPreferencesDto> {
    const row = await this.prisma.userNotificationPreferences.findUnique({
      where: { userId },
    });
    if (!row) return { ...DEFAULT_NOTIFICATION_PREFERENCES };
    return {
      pushEnabled: row.pushEnabled,
      reservationsEnabled: row.reservationsEnabled,
      moderationEnabled: row.moderationEnabled,
      chatEnabled: row.chatEnabled,
    };
  }

  async updatePreferences(
    userId: string,
    patch: Partial<NotificationPreferencesDto>,
  ): Promise<NotificationPreferencesDto> {
    const data: Prisma.UserNotificationPreferencesUpdateInput = {};
    if (typeof patch.pushEnabled === 'boolean') data.pushEnabled = patch.pushEnabled;
    if (typeof patch.reservationsEnabled === 'boolean') {
      data.reservationsEnabled = patch.reservationsEnabled;
    }
    if (typeof patch.moderationEnabled === 'boolean') {
      data.moderationEnabled = patch.moderationEnabled;
    }
    if (typeof patch.chatEnabled === 'boolean') data.chatEnabled = patch.chatEnabled;

    const row = await this.prisma.userNotificationPreferences.upsert({
      where: { userId },
      create: {
        userId,
        pushEnabled: patch.pushEnabled ?? true,
        reservationsEnabled: patch.reservationsEnabled ?? true,
        moderationEnabled: patch.moderationEnabled ?? true,
        chatEnabled: patch.chatEnabled ?? true,
      },
      update: data,
    });
    return {
      pushEnabled: row.pushEnabled,
      reservationsEnabled: row.reservationsEnabled,
      moderationEnabled: row.moderationEnabled,
      chatEnabled: row.chatEnabled,
    };
  }

  async create(
    userId: string,
    type: NotificationType,
    title: string,
    body?: string,
    payload?: Prisma.InputJsonValue,
    options?: { dedupeKey?: string },
  ) {
    const row = await this.persistNotification(userId, type, title, body, payload, {
      dedupeKey: options?.dedupeKey,
    });
    await this.deliverAfterPersist(userId, row);
    return row;
  }

  /**
   * Persistencia sin FCM/realtime (para TX de unlock).
   * Si dedupeKey ya existe → retorna la fila existente (idempotente).
   */
  async persistNotification(
    userId: string,
    type: NotificationType,
    title: string,
    body: string | undefined,
    payload: Prisma.InputJsonValue | undefined,
    options?: { dedupeKey?: string; tx?: Prisma.TransactionClient },
  ) {
    const db = options?.tx ?? this.prisma;
    try {
      return await db.notification.create({
        data: {
          userId,
          type,
          title,
          body,
          payload,
          dedupeKey: options?.dedupeKey ?? null,
        },
      });
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002' &&
        options?.dedupeKey
      ) {
        const existing = await db.notification.findUnique({
          where: { dedupeKey: options.dedupeKey },
        });
        if (existing) return existing;
      }
      throw err;
    }
  }

  /** Side effects post-commit: inbox realtime + FCM (fallos FCM no propagan). */
  async deliverAfterPersist(
    userId: string,
    row: {
      type: NotificationType;
      title: string;
      body: string | null;
      payload: Prisma.JsonValue | null;
    },
  ) {
    try {
      this.realtime.emitToUser(userId, 'notification', row);
      const summary = await this.messengerSummary(userId);
      this.realtime.emitToUser(userId, 'messenger_summary', summary);
    } catch (err) {
      this.logger.warn(
        `Realtime notification omitido: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    void this.pushSafe(
      userId,
      row.title,
      row.body ?? undefined,
      row.type,
      (row.payload as Prisma.InputJsonValue) ?? undefined,
    );
  }

  /** Push FCM sin guardar ni refrescar el inbox (p. ej. mensajes de chat). */
  async pushOnly(
    userId: string,
    type: NotificationType,
    title: string,
    body?: string,
    payload?: Prisma.InputJsonValue,
    options?: { emitInboxEvent?: boolean },
  ) {
    if (options?.emitInboxEvent) {
      this.realtime.emitToUser(userId, 'notification', {
        type,
        title,
        body,
        ...(payload && typeof payload === 'object' && !Array.isArray(payload)
          ? (payload as Record<string, unknown>)
          : {}),
      });
    }
    void this.pushSafe(userId, title, body, type, payload);
  }

  /** Fan-out a todos los usuarios finales (Role.USER). */
  async notifyAllUsers(
    type: NotificationType,
    title: string,
    body?: string,
    payload?: Prisma.InputJsonValue,
  ) {
    const users = await this.prisma.user.findMany({
      where: { role: Role.USER, deletedAt: null },
      select: { id: true },
    });
    if (users.length === 0) return { created: 0 };

    const chunkSize = 400;
    let created = 0;
    for (let i = 0; i < users.length; i += chunkSize) {
      const chunk = users.slice(i, i + chunkSize);
      const result = await this.prisma.notification.createMany({
        data: chunk.map((u) => ({
          userId: u.id,
          type,
          title,
          body: body ?? null,
          payload: payload ?? undefined,
        })),
      });
      created += result.count;
      for (const u of chunk) {
        this.realtime.emitToUser(u.id, 'notification', { type, title, body });
      }
      void this.fcm.sendToUsers(
        chunk.map((u) => u.id),
        title,
        body,
        this.fcmData(type, payload),
      );
    }
    return { created };
  }

  async notifyBarOwner(
    barId: string,
    type: NotificationType,
    title: string,
    body?: string,
    payload?: Prisma.InputJsonValue,
  ) {
    const bar = await this.prisma.bar.findFirst({
      where: { id: barId, deletedAt: null },
      select: { ownerUserId: true },
    });
    if (!bar?.ownerUserId) return null;
    return this.create(bar.ownerUserId, type, title, body, payload);
  }

  async list(userId: string, page = 1, limit = 30) {
    const skip = (page - 1) * limit;
    const where = { userId, type: { in: INBOX_NOTIFICATION_TYPES } };
    const [items, total, unreadCount] = await Promise.all([
      this.prisma.notification.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.notification.count({ where }),
      this.unreadCount(userId),
    ]);
    return { items, total, page, limit, unreadCount };
  }

  async unreadCount(userId: string) {
    return this.prisma.notification.count({
      where: {
        userId,
        readAt: null,
        type: { in: INBOX_NOTIFICATION_TYPES },
      },
    });
  }

  async unreadByCategory(userId: string) {
    const [cocktails, promotions, rooftop, total] = await Promise.all([
      this.prisma.notification.count({
        where: { userId, readAt: null, type: { in: NEWS_COCKTAIL_TYPES } },
      }),
      this.prisma.notification.count({
        where: { userId, readAt: null, type: { in: NEWS_PROMO_TYPES } },
      }),
      this.prisma.notification.count({
        where: { userId, readAt: null, type: { in: NEWS_ROOFTOP_TYPES } },
      }),
      this.unreadCount(userId),
    ]);
    return { cocktails, promotions, rooftop, total };
  }

  async markRead(userId: string, notificationId: string) {
    const result = await this.prisma.notification.updateMany({
      where: { id: notificationId, userId },
      data: { readAt: new Date() },
    });
    if (result.count > 0) {
      const summary = await this.messengerSummary(userId);
      this.realtime.emitToUser(userId, 'messenger_summary', summary);
    }
    return result;
  }

  async markAllRead(userId: string) {
    await this.prisma.notification.updateMany({
      where: {
        userId,
        readAt: null,
        type: { in: INBOX_NOTIFICATION_TYPES },
      },
      data: { readAt: new Date() },
    });
    const summary = await this.messengerSummary(userId);
    this.realtime.emitToUser(userId, 'messenger_summary', summary);
    return { ok: true };
  }

  async markCategoryRead(userId: string, category: NewsNotificationCategory) {
    const types = typesForNewsCategory(category);
    if (types.length > 0) {
      await this.prisma.notification.updateMany({
        where: { userId, readAt: null, type: { in: types } },
        data: { readAt: new Date() },
      });
      const summary = await this.messengerSummary(userId);
      this.realtime.emitToUser(userId, 'messenger_summary', summary);
    }
    return this.unreadByCategory(userId);
  }

  private async pushSafe(
    userId: string,
    title: string,
    body: string | undefined,
    type: NotificationType,
    payload?: Prisma.InputJsonValue,
  ) {
    try {
      if (!(await this.shouldSendPush(userId, type))) return;
      const data = this.fcmData(type, payload);
      const roomId = data.roomId?.trim();
      const isChat = type === NotificationType.CHAT_MESSAGE && !!roomId;
      await this.fcm.sendToUser(userId, title, body, data, {
        // Data-only: la app pinta el texto completo y agrupa por sala.
        dataOnly: isChat,
        collapseKey: isChat ? `chat_${roomId}` : undefined,
        androidTag: isChat ? `chat_${roomId}` : undefined,
      });
    } catch (err) {
      this.logger.warn(
        `Push FCM omitido: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async shouldSendPush(userId: string, type: NotificationType): Promise<boolean> {
    const prefs = await this.getPreferences(userId);
    if (!prefs.pushEnabled) return false;
    if (RESERVATION_PUSH_TYPES.includes(type)) return prefs.reservationsEnabled;
    if (MODERATION_PUSH_TYPES.includes(type)) return prefs.moderationEnabled;
    if (type === NotificationType.CHAT_MESSAGE) return prefs.chatEnabled;
    return true;
  }

  private fcmData(
    type: NotificationType,
    payload?: Prisma.InputJsonValue,
  ): Record<string, string> {
    const data: Record<string, string> = { type: String(type) };
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      for (const [k, v] of Object.entries(payload as Record<string, unknown>)) {
        if (v == null) continue;
        data[k] = typeof v === 'string' ? v : JSON.stringify(v);
      }
    }
    return data;
  }

  private async messengerSummary(userId: string) {
    const [chatUnread, pendingRequests, notificationUnread] = await Promise.all([
      this.prisma.chatMessage.count({
        where: {
          deletedAt: null,
          senderId: { not: userId },
          room: { participants: { some: { userId } } },
          reads: { none: { userId } },
        },
      }),
      this.prisma.friendRequest.count({
        where: { receiverId: userId, status: 'PENDING' },
      }),
      this.unreadCount(userId),
    ]);
    return { chatUnread, pendingRequests, notificationUnread };
  }
}

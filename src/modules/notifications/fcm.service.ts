import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { sanitizeErrorForLog } from '../../common/logging/log-sanitize.util';
import { PrismaService } from '../../database/prisma.service';

export type FcmSendOptions = {
  /** Sin payload `notification`: la app construye el aviso (texto completo, agrupación). */
  dataOnly?: boolean;
  /** Colapsa pushes del mismo chat en tránsito / en dispositivo. */
  collapseKey?: string;
  /** Tag Android para reemplazar la notificación del mismo chat. */
  androidTag?: string;
};

type FirebaseMessaging = {
  sendEachForMulticast: (message: {
    tokens: string[];
    notification?: { title: string; body?: string };
    data?: Record<string, string>;
    android?: {
      priority: 'high' | 'normal';
      collapseKey?: string;
      notification?: {
        tag?: string;
        channelId?: string;
        defaultSound?: boolean;
      };
    };
  }) => Promise<{
    responses: Array<{ success: boolean; error?: { code?: string } }>;
  }>;
};

type BoundDeviceToken = {
  id: string;
  token: string;
  userId: string;
  familyId: string;
};

/**
 * Push FCM vía firebase-admin.
 * SEC-7A-09 C.3.2: solo tokens con familyId activo (refresh vigente).
 * Legacy `familyId = null` no recibe contenido privado.
 * Fallo PG → no envía (fail-closed).
 */
@Injectable()
export class FcmService implements OnModuleInit {
  private readonly logger = new Logger(FcmService.name);
  private messaging: FirebaseMessaging | null = null;

  constructor(private readonly prisma: PrismaService) {}

  onModuleInit() {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
    if (!raw) {
      this.logger.warn(
        'FCM desactivado: define FIREBASE_SERVICE_ACCOUNT_JSON (service account Firebase) en el entorno.',
      );
      return;
    }
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const admin = require('firebase-admin') as typeof import('firebase-admin');
      const cred = JSON.parse(raw) as object;
      if (!admin.apps.length) {
        admin.initializeApp({
          credential: admin.credential.cert(cred),
        });
      }
      this.messaging = admin.messaging() as unknown as FirebaseMessaging;
      this.logger.log('FCM inicializado (firebase-admin)');
    } catch (err) {
      this.logger.error(
        `No se pudo inicializar FCM: ${sanitizeErrorForLog(err).message}`,
      );
      this.messaging = null;
    }
  }

  get enabled(): boolean {
    return this.messaging != null;
  }

  async sendToUser(
    userId: string,
    title: string,
    body?: string,
    data?: Record<string, string>,
    options?: FcmSendOptions,
  ): Promise<void> {
    if (!this.messaging) return;
    const bound = await this.loadActiveBoundTokens([userId]);
    if (bound.length === 0) return;
    await this.sendToTokens(bound, title, body, data, options);
  }

  async sendToUsers(
    userIds: string[],
    title: string,
    body?: string,
    data?: Record<string, string>,
    options?: FcmSendOptions,
  ): Promise<void> {
    if (!this.messaging || userIds.length === 0) return;
    const bound = await this.loadActiveBoundTokens(userIds);
    if (bound.length === 0) return;
    for (let i = 0; i < bound.length; i += 500) {
      await this.sendToTokens(bound.slice(i, i + 500), title, body, data, options);
    }
  }

  /**
   * Tokens con familyId no nulo y refresh activo para esa familia.
   * Fail-closed si PostgreSQL falla.
   */
  private async loadActiveBoundTokens(userIds: string[]): Promise<BoundDeviceToken[]> {
    const uniqueUserIds = [...new Set(userIds.filter(Boolean))];
    if (uniqueUserIds.length === 0) return [];
    try {
      const rows = await this.prisma.deviceToken.findMany({
        where: {
          userId: { in: uniqueUserIds },
          familyId: { not: null },
        },
        select: { id: true, token: true, userId: true, familyId: true },
      });
      const withFamily = rows.filter(
        (r): r is BoundDeviceToken => typeof r.familyId === 'string' && r.familyId.length > 0,
      );
      if (withFamily.length === 0) return [];

      const familyIds = [...new Set(withFamily.map((r) => r.familyId))];
      const active = await this.prisma.refreshToken.findMany({
        where: {
          userId: { in: uniqueUserIds },
          familyId: { in: familyIds },
          revokedAt: null,
          expiresAt: { gt: new Date() },
        },
        select: { userId: true, familyId: true },
      });
      const activeKeys = new Set(active.map((a) => `${a.userId}|${a.familyId}`));
      // Deduplicar token (UNIQUE) preservando el primero con familia activa.
      const seen = new Set<string>();
      const out: BoundDeviceToken[] = [];
      for (const row of withFamily) {
        if (!activeKeys.has(`${row.userId}|${row.familyId}`)) continue;
        if (seen.has(row.token)) continue;
        seen.add(row.token);
        out.push(row);
      }
      return out;
    } catch (err) {
      this.logger.warn(
        `FCM: no se pudieron cargar tokens vinculados (${sanitizeErrorForLog(err).message})`,
      );
      return [];
    }
  }

  private async sendToTokens(
    rows: BoundDeviceToken[],
    title: string,
    body?: string,
    data?: Record<string, string>,
    options?: FcmSendOptions,
  ): Promise<void> {
    if (!this.messaging || rows.length === 0) return;
    const tokens = rows.map((r) => r.token);
    const payloadData: Record<string, string> = {
      ...(data ?? {}),
      title,
      body: body ?? '',
    };
    try {
      const result = await this.messaging.sendEachForMulticast({
        tokens,
        ...(options?.dataOnly
          ? {}
          : { notification: { title, body: body ?? undefined } }),
        data: payloadData,
        android: {
          priority: 'high',
          ...(options?.collapseKey ? { collapseKey: options.collapseKey } : {}),
          ...(!options?.dataOnly
            ? {
                notification: {
                  ...(options?.androidTag ? { tag: options.androidTag } : {}),
                  channelId: 'drinkquest_push',
                  defaultSound: true,
                },
              }
            : {}),
        },
      });
      const staleIds: string[] = [];
      result.responses.forEach((res, idx) => {
        if (res.success) return;
        const code = res.error?.code ?? '';
        if (
          code.includes('registration-token-not-registered') ||
          code.includes('invalid-registration-token')
        ) {
          staleIds.push(rows[idx].id);
        }
      });
      // Borrar por id de la fila enviada: no tumba un upsert concurrente a otro userId/token reutilizado.
      if (staleIds.length > 0) {
        await this.prisma.deviceToken.deleteMany({
          where: { id: { in: staleIds } },
        });
        this.logger.log(`FCM: eliminados ${staleIds.length} tokens inválidos`);
      }
    } catch (err) {
      this.logger.warn(`FCM send falló: ${sanitizeErrorForLog(err).message}`);
    }
  }
}

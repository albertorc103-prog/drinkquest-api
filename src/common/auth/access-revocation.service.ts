import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { RedisService } from '../redis/redis.service';

/** Canal Redis para desconectar sockets en todas las instancias. */
export const AUTH_FORCE_DISCONNECT_CHANNEL = 'auth:force_disconnect';

const REVOKED_KEY_PREFIX = 'auth:revoked:';
/** TTL alineado con access JWT típico (15m) + margen. */
const DEFAULT_REVOKE_TTL_SECONDS = 20 * 60;

type DisconnectHandler = (userId: string) => void | Promise<void>;

@Injectable()
export class AccessRevocationService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AccessRevocationService.name);
  private subscriber: ReturnType<RedisService['client']['duplicate']> | null = null;
  private disconnectHandler: DisconnectHandler | null = null;

  constructor(private readonly redis: RedisService) {}

  onModuleInit() {
    try {
      this.subscriber = this.redis.client.duplicate();
      void this.subscriber.subscribe(AUTH_FORCE_DISCONNECT_CHANNEL);
      this.subscriber.on('message', (channel, message) => {
        if (channel !== AUTH_FORCE_DISCONNECT_CHANNEL) return;
        const userId = message?.trim();
        if (!userId || !this.disconnectHandler) return;
        void Promise.resolve(this.disconnectHandler(userId)).catch((err) => {
          this.logger.warn(
            JSON.stringify({
              event: 'force_disconnect_handler_failed',
              userId,
              error: err instanceof Error ? err.message : 'unknown',
            }),
          );
        });
      });
    } catch (err) {
      this.logger.warn(
        JSON.stringify({
          event: 'access_revocation_subscribe_failed',
          error: err instanceof Error ? err.message : 'unknown',
        }),
      );
    }
  }

  async onModuleDestroy() {
    if (this.subscriber) {
      try {
        await this.subscriber.unsubscribe(AUTH_FORCE_DISCONNECT_CHANNEL);
        this.subscriber.disconnect();
      } catch {
        // ignore shutdown races
      }
      this.subscriber = null;
    }
  }

  /** Registra el callback local (p. ej. ChatGateway) para cortar sockets. */
  setDisconnectHandler(handler: DisconnectHandler) {
    this.disconnectHandler = handler;
  }

  revokedKey(userId: string): string {
    return `${REVOKED_KEY_PREFIX}${userId}`;
  }

  /**
   * Best-effort: si Redis está caído no tumba la eliminación.
   * Tras hard-delete, JwtStrategy deniega por ausencia de usuario aunque expire el TTL.
   */
  async markRevoked(userId: string, ttlSeconds = DEFAULT_REVOKE_TTL_SECONDS): Promise<boolean> {
    try {
      await this.redis.client.set(this.revokedKey(userId), '1', 'EX', ttlSeconds);
      return true;
    } catch (err) {
      this.logger.warn(
        JSON.stringify({
          event: 'mark_revoked_failed',
          userId,
          error: err instanceof Error ? err.message : 'unknown',
        }),
      );
      return false;
    }
  }

  /** Limpia denylist si la transacción de eliminación falló (evita bloquear usuario activo). */
  async clearRevoked(userId: string): Promise<void> {
    try {
      await this.redis.client.del(this.revokedKey(userId));
    } catch (err) {
      this.logger.warn(
        JSON.stringify({
          event: 'clear_revoked_failed',
          userId,
          error: err instanceof Error ? err.message : 'unknown',
        }),
      );
    }
  }

  /**
   * Fail-open ante Redis caído: delega en comprobación DB (deletedAt / hard-delete).
   * Fail-closed solo cuando la clave existe explícitamente.
   */
  async isRevoked(userId: string): Promise<boolean> {
    try {
      const value = await this.redis.client.get(this.revokedKey(userId));
      return value != null;
    } catch (err) {
      this.logger.warn(
        JSON.stringify({
          event: 'is_revoked_redis_unavailable',
          userId,
          error: err instanceof Error ? err.message : 'unknown',
        }),
      );
      return false;
    }
  }

  /** Publica desconexión a todas las instancias + handler local. Best-effort. */
  async forceDisconnect(userId: string): Promise<void> {
    try {
      await this.redis.client.publish(AUTH_FORCE_DISCONNECT_CHANNEL, userId);
    } catch (err) {
      this.logger.warn(
        JSON.stringify({
          event: 'force_disconnect_publish_failed',
          userId,
          error: err instanceof Error ? err.message : 'unknown',
        }),
      );
    }
    if (this.disconnectHandler) {
      try {
        await this.disconnectHandler(userId);
      } catch (err) {
        this.logger.warn(
          JSON.stringify({
            event: 'force_disconnect_local_failed',
            userId,
            error: err instanceof Error ? err.message : 'unknown',
          }),
        );
      }
    }
  }
}

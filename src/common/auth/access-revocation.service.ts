import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type Redis from 'ioredis';
import { duplicateRedisClient } from '../redis/redis-url.util';
import { RedisService } from '../redis/redis.service';
import {
  canonicalSessionUserId,
  ForceDisconnectOptions,
  sessionAuditFingerprint,
} from './session-security.util';

/** Canal Redis para desconectar sockets en todas las instancias. */
export const AUTH_FORCE_DISCONNECT_CHANNEL = 'auth:force_disconnect';

const REVOKED_KEY_PREFIX = 'auth:revoked:';
const REVOKED_SESSION_KEY_PREFIX = 'auth:revoked_sid:';
const EMAIL_VERIFY_ATTEMPTS_PREFIX = 'auth:email_verify_attempts:';
/** TTL alineado con access JWT típico (15m) + margen. */
const DEFAULT_REVOKE_TTL_SECONDS = 20 * 60;
const DEFAULT_EMAIL_VERIFY_ATTEMPT_TTL_SECONDS = 15 * 60;
const LOCAL_ORIGIN_EVENT_RING_MAX = 512;

export type DisconnectHandler = (
  userId: string,
  options?: ForceDisconnectOptions,
) => void | Promise<void>;

export interface ForceDisconnectWireMessage {
  v: 1;
  userId: string;
  minSecurityVersion?: number;
  familyId?: string;
  reason?: string;
  eventId: string;
  originInstanceId?: string;
  ts: number;
}

export interface ParsedForceDisconnectMessage {
  userId: string;
  options?: ForceDisconnectOptions;
  originInstanceId?: string;
  eventId?: string;
}

@Injectable()
export class AccessRevocationService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AccessRevocationService.name);
  private readonly instanceId = randomUUID();
  private readonly localOriginEventIds = new Set<string>();
  /** Fallback proceso cuando Redis no está disponible (instancia única). */
  private readonly localAttemptCounters = new Map<string, { count: number; expiresAtMs: number }>();
  private subscriber: Redis | null = null;
  private disconnectHandler: DisconnectHandler | null = null;

  constructor(private readonly redis: RedisService) {}

  onModuleInit() {
    try {
      // duplicate + db:0 + error listener ANTES de subscribe/operaciones.
      this.subscriber = duplicateRedisClient(
        this.redis.client,
        'access_revocation_subscriber',
        (message) => {
          this.logger.warn(
            JSON.stringify({
              event: 'access_revocation_subscriber_error',
              error: message,
            }),
          );
        },
      );

      if (this.subscriber.options.db !== 0) {
        this.logger.error(
          JSON.stringify({
            event: 'access_revocation_subscriber_db_invalid',
            db: this.subscriber.options.db,
          }),
        );
      }

      this.subscriber.on('message', (channel, message) => {
        if (channel !== AUTH_FORCE_DISCONNECT_CHANNEL) return;
        const parsed = this.parseForceDisconnectMessage(message);
        if (!parsed || !this.disconnectHandler) return;

        // Si el mensaje se originó en esta misma instancia y ya se ejecutó
        // localmente en forceDisconnect(), evitamos doble invocación redundante.
        if (
          parsed.originInstanceId === this.instanceId &&
          parsed.eventId &&
          this.localOriginEventIds.has(parsed.eventId)
        ) {
          this.localOriginEventIds.delete(parsed.eventId);
          return;
        }

        const invocation =
          parsed.options !== undefined
            ? this.disconnectHandler(parsed.userId, parsed.options)
            : this.disconnectHandler(parsed.userId);

        void Promise.resolve(invocation).catch((err) => {
          this.logger.warn(
            JSON.stringify({
              event: 'force_disconnect_handler_failed',
              userIdHash: sessionAuditFingerprint(parsed.userId),
              error: err instanceof Error ? err.message : 'unknown',
            }),
          );
        });
      });

      void this.subscriber.subscribe(AUTH_FORCE_DISCONNECT_CHANNEL).catch((err) => {
        this.logger.warn(
          JSON.stringify({
            event: 'access_revocation_subscribe_failed',
            error: err instanceof Error ? err.message : 'unknown',
          }),
        );
      });
    } catch (err) {
      this.subscriber = null;
      this.logger.warn(
        JSON.stringify({
          event: 'access_revocation_subscribe_failed',
          error: err instanceof Error ? err.message : 'unknown',
        }),
      );
    }
  }

  async onModuleDestroy() {
    this.localOriginEventIds.clear();
    if (!this.subscriber) return;
    const sub = this.subscriber;
    this.subscriber = null;
    try {
      await sub.unsubscribe(AUTH_FORCE_DISCONNECT_CHANNEL);
    } catch {
      // ignore shutdown races
    }
    try {
      sub.removeAllListeners('message');
      sub.removeAllListeners('error');
      // quit ordenado; fallback disconnect si el socket ya está roto
      if (typeof sub.quit === 'function') {
        await Promise.race([
          sub.quit(),
          new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 1500);
            timer.unref?.();
          }),
        ]);
      }
      sub.disconnect();
    } catch {
      try {
        sub.disconnect();
      } catch {
        // ignore
      }
    }
  }

  /** Registra el callback local (p. ej. ChatGateway) para cortar sockets. */
  setDisconnectHandler(handler: DisconnectHandler) {
    this.disconnectHandler = handler;
  }

  revokedKey(userId: string): string {
    return `${REVOKED_KEY_PREFIX}${canonicalSessionUserId(userId)}`;
  }

  revokedSessionKey(familyId: string): string {
    return `${REVOKED_SESSION_KEY_PREFIX}${String(familyId).trim().toLowerCase()}`;
  }

  emailVerifyAttemptsKey(tokenHash: string): string {
    return `${EMAIL_VERIFY_ATTEMPTS_PREFIX}${tokenHash}`;
  }

  /**
   * Denylist temporal por familia de sesión (`fid`) para logout individual.
   * TTL acotado al access JWT residual; no bloquea logins nuevos (otra `familyId`).
   */
  async markSessionRevoked(
    familyId: string,
    ttlSeconds = DEFAULT_REVOKE_TTL_SECONDS,
  ): Promise<boolean> {
    const fid = String(familyId ?? '').trim().toLowerCase();
    if (!fid) return false;
    try {
      await this.redis.client.set(this.revokedSessionKey(fid), '1', 'EX', ttlSeconds);
      return true;
    } catch (err) {
      this.logger.warn(
        JSON.stringify({
          event: 'mark_session_revoked_failed',
          familyIdHash: sessionAuditFingerprint(fid),
          error: err instanceof Error ? err.message : 'unknown',
        }),
      );
      return false;
    }
  }

  /**
   * Fail-open ante Redis caído: la autoridad sigue en PostgreSQL
   * (`RefreshToken.familyId` sin filas activas).
   */
  async isSessionRevoked(familyId: string): Promise<boolean> {
    const fid = String(familyId ?? '').trim().toLowerCase();
    if (!fid) return false;
    try {
      const value = await this.redis.client.get(this.revokedSessionKey(fid));
      return value != null;
    } catch (err) {
      this.logger.warn(
        JSON.stringify({
          event: 'is_session_revoked_redis_unavailable',
          familyIdHash: sessionAuditFingerprint(fid),
          error: err instanceof Error ? err.message : 'unknown',
        }),
      );
      return false;
    }
  }

  /**
   * Contador de intentos fallidos de verificación de correo.
   * Clave tipada por el llamador (`user:…` / `ip:…`), nunca el código en claro.
   * Si Redis cae, usa contador local acotado por TTL (fail-closed de abuso en la instancia).
   */
  async registerFailedVerificationAttempt(
    attemptKey: string,
    ttlSeconds = DEFAULT_EMAIL_VERIFY_ATTEMPT_TTL_SECONDS,
  ): Promise<number> {
    const keyId = String(attemptKey ?? '').trim().toLowerCase();
    if (!keyId) return 0;
    const key = this.emailVerifyAttemptsKey(keyId);
    try {
      const count = await this.redis.client.incr(key);
      if (count === 1) {
        await this.redis.client.expire(key, ttlSeconds);
      }
      return typeof count === 'number' ? count : Number(count) || 0;
    } catch (err) {
      this.logger.warn(
        JSON.stringify({
          event: 'email_verify_attempt_incr_failed',
          error: err instanceof Error ? err.message : 'unknown',
        }),
      );
      return this.localAttemptIncr(keyId, ttlSeconds);
    }
  }

  async getVerificationAttempts(attemptKey: string): Promise<number> {
    const keyId = String(attemptKey ?? '').trim().toLowerCase();
    if (!keyId) return 0;
    try {
      const raw = await this.redis.client.get(this.emailVerifyAttemptsKey(keyId));
      const n = raw == null ? 0 : Number.parseInt(raw, 10);
      return Number.isFinite(n) && n > 0 ? n : 0;
    } catch {
      return this.localAttemptGet(keyId);
    }
  }

  async clearVerificationAttempts(attemptKey: string): Promise<void> {
    const keyId = String(attemptKey ?? '').trim().toLowerCase();
    if (!keyId) return;
    this.localAttemptCounters.delete(keyId);
    try {
      await this.redis.client.del(this.emailVerifyAttemptsKey(keyId));
    } catch (err) {
      this.logger.warn(
        JSON.stringify({
          event: 'email_verify_attempt_clear_failed',
          error: err instanceof Error ? err.message : 'unknown',
        }),
      );
    }
  }

  private localAttemptIncr(keyId: string, ttlSeconds: number): number {
    const now = Date.now();
    const current = this.localAttemptCounters.get(keyId);
    if (!current || current.expiresAtMs <= now) {
      const next = { count: 1, expiresAtMs: now + ttlSeconds * 1000 };
      this.localAttemptCounters.set(keyId, next);
      return 1;
    }
    current.count += 1;
    return current.count;
  }

  private localAttemptGet(keyId: string): number {
    const current = this.localAttemptCounters.get(keyId);
    if (!current || current.expiresAtMs <= Date.now()) {
      this.localAttemptCounters.delete(keyId);
      return 0;
    }
    return current.count;
  }

  /**
   * Denylist temporal exclusiva para eliminación definitiva de cuentas (`USER`/`BAR`).
   * PROHIBIDO usar en `logoutAll`, cambio/reset de contraseña o cambios de rol,
   * ya que bloquearía logins nuevos legítimos durante el TTL; esos flujos usan
   * `User.securityVersion` en PostgreSQL + `forceDisconnect(userId, { minSecurityVersion })`.
   */
  async markRevoked(userId: string, ttlSeconds = DEFAULT_REVOKE_TTL_SECONDS): Promise<boolean> {
    const normalized = canonicalSessionUserId(userId);
    if (!normalized) return false;
    try {
      await this.redis.client.set(this.revokedKey(normalized), '1', 'EX', ttlSeconds);
      return true;
    } catch (err) {
      this.logger.warn(
        JSON.stringify({
          event: 'mark_revoked_failed',
          userIdHash: sessionAuditFingerprint(normalized),
          error: err instanceof Error ? err.message : 'unknown',
        }),
      );
      return false;
    }
  }

  /** Limpia denylist si la transacción de eliminación falló (evita bloquear usuario activo). */
  async clearRevoked(userId: string): Promise<void> {
    const normalized = canonicalSessionUserId(userId);
    if (!normalized) return;
    try {
      await this.redis.client.del(this.revokedKey(normalized));
    } catch (err) {
      this.logger.warn(
        JSON.stringify({
          event: 'clear_revoked_failed',
          userIdHash: sessionAuditFingerprint(normalized),
          error: err instanceof Error ? err.message : 'unknown',
        }),
      );
    }
  }

  /**
   * Fail-open ante Redis caído: delega en comprobación autoritativa en PostgreSQL
   * (`deletedAt`, existencia de usuario y `securityVersion`).
   * Fail-closed solo cuando la clave de cuenta eliminada existe explícitamente en Redis.
   */
  async isRevoked(userId: string): Promise<boolean> {
    const normalized = canonicalSessionUserId(userId);
    if (!normalized) return false;
    try {
      const value = await this.redis.client.get(this.revokedKey(normalized));
      return value != null;
    } catch (err) {
      this.logger.warn(
        JSON.stringify({
          event: 'is_revoked_redis_unavailable',
          userIdHash: sessionAuditFingerprint(normalized),
          error: err instanceof Error ? err.message : 'unknown',
        }),
      );
      return false;
    }
  }

  /**
   * Publica desconexión a todas las instancias + ejecuta handler local de forma idempotente.
   *
   * - Con `options.minSecurityVersion`: publica sobre `auth:force_disconnect` un mensaje JSON
   *   versionado para desconectar únicamente sockets con `securityVersion < minSecurityVersion`,
   *   preservando sesiones nuevas legítimas.
   * - Sin `options` (eliminación definitiva / compatibilidad legacy): publica `userId` plano
   *   y desconecta todas las sesiones del usuario.
   */
  async forceDisconnect(userId: string, options?: ForceDisconnectOptions): Promise<void> {
    const normalized = canonicalSessionUserId(userId);
    if (!normalized) return;

    const hasVersion =
      options?.minSecurityVersion !== undefined &&
      typeof options.minSecurityVersion === 'number' &&
      Number.isInteger(options.minSecurityVersion) &&
      options.minSecurityVersion >= 0;

    const familyId =
      typeof options?.familyId === 'string' && options.familyId.trim()
        ? options.familyId.trim().toLowerCase()
        : undefined;

    let wirePayload: string;
    let normalizedOptions: ForceDisconnectOptions | undefined;

    if (
      hasVersion ||
      familyId !== undefined ||
      options?.reason !== undefined ||
      options?.eventId !== undefined
    ) {
      const eventId = options?.eventId?.trim() || randomUUID();
      this.rememberLocalOriginEvent(eventId);
      normalizedOptions = {
        ...(hasVersion ? { minSecurityVersion: options!.minSecurityVersion } : {}),
        ...(familyId ? { familyId } : {}),
        ...(options?.reason ? { reason: options.reason } : {}),
        eventId,
      };
      const envelope: ForceDisconnectWireMessage = {
        v: 1,
        userId: normalized,
        ...(hasVersion ? { minSecurityVersion: options!.minSecurityVersion } : {}),
        ...(familyId ? { familyId } : {}),
        ...(options?.reason ? { reason: options.reason } : {}),
        eventId,
        originInstanceId: this.instanceId,
        ts: Date.now(),
      };
      wirePayload = JSON.stringify(envelope);
    } else {
      wirePayload = normalized;
    }

    // 1) Desconexión local inmediata (no depende de la disponibilidad de Redis).
    if (this.disconnectHandler) {
      try {
        if (normalizedOptions !== undefined) {
          await this.disconnectHandler(normalized, normalizedOptions);
        } else {
          await this.disconnectHandler(normalized);
        }
      } catch (err) {
        this.logger.warn(
          JSON.stringify({
            event: 'force_disconnect_local_failed',
            userIdHash: sessionAuditFingerprint(normalized),
            error: err instanceof Error ? err.message : 'unknown',
          }),
        );
      }
    }

    // 2) Difusión best-effort a las demás réplicas vía Redis Pub/Sub.
    try {
      await this.redis.client.publish(AUTH_FORCE_DISCONNECT_CHANNEL, wirePayload);
    } catch (err) {
      this.logger.warn(
        JSON.stringify({
          event: 'force_disconnect_publish_failed',
          userIdHash: sessionAuditFingerprint(normalized),
          error: err instanceof Error ? err.message : 'unknown',
        }),
      );
    }
  }

  /**
   * Parsea mensajes entrantes del canal `auth:force_disconnect`, soportando:
   * - Formato JSON versionado (`{ v: 1, userId, minSecurityVersion?, reason?, eventId? }`)
   * - Formato texto plano legacy (`"user-id"`) para revocación total compatible.
   */
  parseForceDisconnectMessage(raw: string | null | undefined): ParsedForceDisconnectMessage | null {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (!trimmed) return null;

    if (!trimmed.startsWith('{')) {
      const normalized = canonicalSessionUserId(trimmed);
      return normalized ? { userId: normalized } : null;
    }

    try {
      const parsed = JSON.parse(trimmed) as Partial<ForceDisconnectWireMessage> | null;
      if (!parsed || typeof parsed !== 'object' || typeof parsed.userId !== 'string') {
        this.logger.warn(
          JSON.stringify({
            event: 'access_revocation_invalid_message',
            reason: 'missing_user_id',
          }),
        );
        return null;
      }

      const userId = canonicalSessionUserId(parsed.userId);
      if (!userId) return null;

      if (parsed.minSecurityVersion !== undefined) {
        if (
          typeof parsed.minSecurityVersion !== 'number' ||
          !Number.isInteger(parsed.minSecurityVersion) ||
          parsed.minSecurityVersion < 0
        ) {
          this.logger.warn(
            JSON.stringify({
              event: 'access_revocation_invalid_message',
              reason: 'invalid_min_security_version',
              userIdHash: sessionAuditFingerprint(userId),
            }),
          );
          return null;
        }
      }

      const familyId =
        typeof parsed.familyId === 'string' && parsed.familyId.trim()
          ? parsed.familyId.trim().toLowerCase()
          : undefined;

      const hasOptions =
        parsed.minSecurityVersion !== undefined ||
        familyId !== undefined ||
        typeof parsed.reason === 'string' ||
        typeof parsed.eventId === 'string';

      return {
        userId,
        originInstanceId:
          typeof parsed.originInstanceId === 'string' ? parsed.originInstanceId : undefined,
        eventId: typeof parsed.eventId === 'string' ? parsed.eventId : undefined,
        options: hasOptions
          ? {
              ...(parsed.minSecurityVersion !== undefined
                ? { minSecurityVersion: parsed.minSecurityVersion }
                : {}),
              ...(familyId ? { familyId } : {}),
              ...(typeof parsed.reason === 'string' ? { reason: parsed.reason } : {}),
              ...(typeof parsed.eventId === 'string' ? { eventId: parsed.eventId } : {}),
            }
          : undefined,
      };
    } catch {
      this.logger.warn(
        JSON.stringify({
          event: 'access_revocation_invalid_message',
          reason: 'malformed_json',
        }),
      );
      return null;
    }
  }

  private rememberLocalOriginEvent(eventId: string): void {
    if (this.localOriginEventIds.size >= LOCAL_ORIGIN_EVENT_RING_MAX) {
      const oldest = this.localOriginEventIds.values().next().value;
      if (oldest !== undefined) {
        this.localOriginEventIds.delete(oldest);
      }
    }
    this.localOriginEventIds.add(eventId);
  }
}

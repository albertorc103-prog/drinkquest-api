import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { PrismaService } from '../../database/prisma.service';
import { MailService } from '../../modules/notifications/mail.service';
import { REDIS_CLIENT } from '../redis/redis.constants';

export type DependencyStatus = 'ok' | 'degraded' | 'error';
export type PublicHealthStatus = 'ok' | 'degraded' | 'error';

/** Respuesta pública mínima (Android / Render). Sin secretos ni metadatos de config. */
export interface PublicHealthResponse {
  status: PublicHealthStatus;
  services: {
    database: DependencyStatus;
    redis: DependencyStatus;
    mail: DependencyStatus;
    storage: DependencyStatus;
    auth: DependencyStatus;
  };
  timestamp: string;
}

/** Diagnóstico autorizado (ADMIN). Sin longitudes de clave, prefijos, missingEnv ni hosts. */
export interface AdminHealthResponse {
  status: PublicHealthStatus;
  services: PublicHealthResponse['services'];
  mail: {
    state: 'disabled' | 'configured' | 'not_configured';
    verify: 'ok' | 'failed' | 'skipped' | 'cached_ok' | 'cached_failed';
    verifiedAt: string | null;
  };
  critical: {
    database: DependencyStatus;
    auth: DependencyStatus;
  };
  optional: {
    redis: DependencyStatus;
    mail: DependencyStatus;
    storage: DependencyStatus;
  };
  cache: {
    publicCached: boolean;
    publicAgeMs: number | null;
    mailVerifyAgeMs: number | null;
  };
  timestamp: string;
}

const PUBLIC_CACHE_TTL_MS = 5_000;
const CHECK_TIMEOUT_MS = 2_500;
const MAIL_VERIFY_CACHE_TTL_MS = 10 * 60_000;
const MAIL_VERIFY_TIMEOUT_MS = 5_000;

@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);

  /** Caché de un solo slot (sin crecimiento ilimitado). */
  private publicCache: { at: number; value: PublicHealthResponse } | null = null;
  private publicInflight: Promise<PublicHealthResponse> | null = null;

  private mailVerifyCache: { at: number; ok: boolean } | null = null;
  private mailVerifyInflight: Promise<boolean> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly mail: MailService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  /** Liveness/readiness público: checks acotados, sin Brevo en vivo por request. */
  async getPublicHealth(): Promise<PublicHealthResponse> {
    const now = Date.now();
    if (this.publicCache && now - this.publicCache.at < PUBLIC_CACHE_TTL_MS) {
      return this.publicCache.value;
    }
    if (this.publicInflight) {
      return this.publicInflight;
    }
    this.publicInflight = this.runPublicChecks()
      .then((value) => {
        this.publicCache = { at: Date.now(), value };
        return value;
      })
      .finally(() => {
        this.publicInflight = null;
      });
    return this.publicInflight;
  }

  /** Diagnóstico operativo para roles admin (Brevo verify cacheado ≥10 min). */
  async getAdminHealth(): Promise<AdminHealthResponse> {
    const publicHealth = await this.getPublicHealth();
    const mailState = this.mailConfigState();
    const verify = await this.getMailVerifyStatus();
    const now = Date.now();

    return {
      status: publicHealth.status,
      services: publicHealth.services,
      mail: {
        state: mailState,
        verify: verify.flag,
        verifiedAt: verify.at ? new Date(verify.at).toISOString() : null,
      },
      critical: {
        database: publicHealth.services.database,
        auth: publicHealth.services.auth,
      },
      optional: {
        redis: publicHealth.services.redis,
        mail: publicHealth.services.mail,
        storage: publicHealth.services.storage,
      },
      cache: {
        publicCached: !!(this.publicCache && now - this.publicCache.at < PUBLIC_CACHE_TTL_MS),
        publicAgeMs: this.publicCache ? now - this.publicCache.at : null,
        mailVerifyAgeMs: this.mailVerifyCache ? now - this.mailVerifyCache.at : null,
      },
      timestamp: new Date().toISOString(),
    };
  }

  /** Solo tests: invalida cachés. */
  resetCachesForTests(): void {
    this.publicCache = null;
    this.publicInflight = null;
    this.mailVerifyCache = null;
    this.mailVerifyInflight = null;
  }

  private async runPublicChecks(): Promise<PublicHealthResponse> {
    const [database, redis, auth, storage, mail] = await Promise.all([
      this.checkDatabase(),
      this.checkRedis(),
      Promise.resolve(this.checkAuthConfig()),
      Promise.resolve(this.checkStorageConfig()),
      Promise.resolve(this.checkMailLocal()),
    ]);

    const services = { database, redis, mail, storage, auth };
    const criticalDown = database === 'error' || auth === 'error';
    const hasDegraded = Object.values(services).some((s) => s === 'degraded' || s === 'error');

    let status: PublicHealthStatus = 'ok';
    if (criticalDown) {
      status = 'error';
    } else if (hasDegraded) {
      status = 'degraded';
    }

    return {
      status,
      services,
      timestamp: new Date().toISOString(),
    };
  }

  private async checkDatabase(): Promise<DependencyStatus> {
    try {
      await this.withTimeout(this.prisma.$queryRaw`SELECT 1`, CHECK_TIMEOUT_MS, 'database');
      return 'ok';
    } catch (err) {
      this.logger.warn(
        `Health database check failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return 'error';
    }
  }

  private async checkRedis(): Promise<DependencyStatus> {
    try {
      const pong = await this.withTimeout(this.redis.ping(), CHECK_TIMEOUT_MS, 'redis');
      return pong === 'PONG' ? 'ok' : 'degraded';
    } catch (err) {
      this.logger.warn(
        `Health redis check failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return 'degraded';
    }
  }

  private checkAuthConfig(): DependencyStatus {
    try {
      const access = this.config.get<string>('auth.accessSecret');
      const refresh = this.config.get<string>('auth.refreshSecret');
      return access && refresh ? 'ok' : 'error';
    } catch {
      return 'error';
    }
  }

  private checkStorageConfig(): DependencyStatus {
    try {
      const endpoint = this.config.get<string>('minio.endpoint');
      const bucket = this.config.get<string>('minio.bucket');
      const accessKey = this.config.get<string>('minio.accessKey');
      const secretKey = this.config.get<string>('minio.secretKey');
      const misconfigured = this.config.get<boolean>('minio.storageMisconfiguredForClients');
      if (misconfigured) return 'degraded';
      if (endpoint && bucket && accessKey && secretKey) return 'ok';
      return 'degraded';
    } catch {
      return 'degraded';
    }
  }

  /** Mail opcional: solo config local — sin HTTPS a Brevo. */
  private checkMailLocal(): DependencyStatus {
    if (!this.mail.isMailEnabled()) return 'ok';
    return this.mail.isConfigured() ? 'ok' : 'degraded';
  }

  private mailConfigState(): 'disabled' | 'configured' | 'not_configured' {
    if (!this.mail.isMailEnabled()) return 'disabled';
    return this.mail.isConfigured() ? 'configured' : 'not_configured';
  }

  private async getMailVerifyStatus(): Promise<{
    flag: AdminHealthResponse['mail']['verify'];
    at: number | null;
  }> {
    if (!this.mail.isConfigured()) {
      return { flag: 'skipped', at: null };
    }
    const now = Date.now();
    if (this.mailVerifyCache && now - this.mailVerifyCache.at < MAIL_VERIFY_CACHE_TTL_MS) {
      return {
        flag: this.mailVerifyCache.ok ? 'cached_ok' : 'cached_failed',
        at: this.mailVerifyCache.at,
      };
    }
    const ok = await this.runMailVerifyCached();
    return {
      flag: ok ? 'ok' : 'failed',
      at: this.mailVerifyCache?.at ?? Date.now(),
    };
  }

  private async runMailVerifyCached(): Promise<boolean> {
    if (this.mailVerifyInflight) return this.mailVerifyInflight;
    this.mailVerifyInflight = this.withTimeout(
      this.mail.verifyConnection(),
      MAIL_VERIFY_TIMEOUT_MS,
      'mail_verify',
    )
      .then((ok) => {
        this.mailVerifyCache = { at: Date.now(), ok: !!ok };
        return !!ok;
      })
      .catch((err) => {
        this.logger.warn(
          `Health mail verify failed: ${err instanceof Error ? err.message : String(err)}`,
        );
        this.mailVerifyCache = { at: Date.now(), ok: false };
        return false;
      })
      .finally(() => {
        this.mailVerifyInflight = null;
      });
    return this.mailVerifyInflight;
  }

  private async withTimeout<T>(
    promise: Promise<T>,
    ms: number,
    label: string,
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    // Evita rechazo/unhandled tardío si el check gana el timeout y sigue colgado.
    void promise.then(
      () => undefined,
      () => undefined,
    );
    try {
      return await Promise.race([
        promise,
        new Promise<T>((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true;
            reject(new Error(`health_timeout:${label}`));
          }, ms);
        }),
      ]);
    } catch (err) {
      if (timedOut) {
        this.logger.warn(`Health check timed out (${label}) after ${ms}ms`);
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

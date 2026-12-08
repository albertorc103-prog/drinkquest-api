import { Reflector } from '@nestjs/core';
import { UnauthorizedException } from '@nestjs/common';
import { Role } from '@prisma/client';
import { PERMISSIONS_KEY } from '../../modules/auth/decorators/require-permissions.decorator';
import { PermissionsGuard } from '../../modules/auth/guards/permissions.guard';
import { AuthPermission } from '../../modules/auth/permissions/auth-permission.enum';
import { AuthForbiddenException } from '../../modules/auth/exceptions/auth-forbidden.exception';
import { AdminController } from '../../modules/admin/admin.controller';
import { HealthController } from './health.controller';
import { HealthService } from './health.service';

describe('FASE 6.3.7C.2 / C.2.1 — SEC-7A-07 Health endpoint security', () => {
  const SENSITIVE_KEYS = [
    'mailDetail',
    'missingEnv',
    'prefix_ok',
    'len=',
    'from=',
    'DATABASE_URL',
    'JWT_ACCESS_SECRET',
    'JWT_REFRESH_SECRET',
    'BREVO_API_KEY',
    'postgresql://',
    'redis://',
    'xkeysib-',
    'stack',
    'exception',
  ];

  function makeDeps(opts?: {
    dbOk?: boolean;
    dbDelayMs?: number;
    dbHang?: boolean;
    redisOk?: boolean;
    redisDelayMs?: number;
    accessSecret?: string | null;
    refreshSecret?: string | null;
    mailEnabled?: boolean;
    mailConfigured?: boolean;
    mailVerifyOk?: boolean;
    mailVerifyDelayMs?: number;
    storageOk?: boolean;
  }) {
    const dbOk = opts?.dbOk ?? true;
    const redisOk = opts?.redisOk ?? true;
    const mailEnabled = opts?.mailEnabled ?? true;
    const mailConfigured = opts?.mailConfigured ?? true;
    const mailVerifyOk = opts?.mailVerifyOk ?? true;
    let mailVerifyCalls = 0;
    let dbCalls = 0;
    let redisCalls = 0;

    const prisma: any = {
      $queryRaw: jest.fn(() => {
        dbCalls += 1;
        if (opts?.dbHang) {
          return new Promise(() => {
            /* never settles — timeout del HealthService debe ganar */
          });
        }
        return (async () => {
          if (opts?.dbDelayMs) {
            await new Promise((r) => setTimeout(r, opts.dbDelayMs));
          }
          if (!dbOk) throw new Error('db down');
          return [{ '?column?': 1 }];
        })();
      }),
    };
    const redis: any = {
      ping: jest.fn(async () => {
        redisCalls += 1;
        if (opts?.redisDelayMs) {
          await new Promise((r) => setTimeout(r, opts.redisDelayMs));
        }
        if (!redisOk) throw new Error('redis down');
        return 'PONG';
      }),
    };
    const config: any = {
      get: jest.fn((key: string) => {
        if (key === 'auth.accessSecret') {
          return opts?.accessSecret === null ? undefined : (opts?.accessSecret ?? 'access');
        }
        if (key === 'auth.refreshSecret') {
          return opts?.refreshSecret === null ? undefined : (opts?.refreshSecret ?? 'refresh');
        }
        if (key === 'minio.endpoint') return opts?.storageOk === false ? undefined : 'https://r2.example';
        if (key === 'minio.bucket') return 'bucket';
        if (key === 'minio.accessKey') return 'ak';
        if (key === 'minio.secretKey') return 'sk';
        if (key === 'minio.storageMisconfiguredForClients') return false;
        return undefined;
      }),
    };
    const mail: any = {
      isMailEnabled: jest.fn(() => mailEnabled),
      isConfigured: jest.fn(() => mailConfigured),
      verifyConnection: jest.fn(async () => {
        mailVerifyCalls += 1;
        if (opts?.mailVerifyDelayMs) {
          await new Promise((r) => setTimeout(r, opts.mailVerifyDelayMs));
        }
        if (!mailVerifyOk) throw new Error('brevo boom');
        return true;
      }),
      getMailStatusDetail: jest.fn(() => 'brevo_configured'),
    };

    const service = new HealthService(prisma, config, mail, redis);
    const controller = new HealthController(service);
    return {
      service,
      controller,
      prisma,
      redis,
      mail,
      counters: {
        get mailVerifyCalls() {
          return mailVerifyCalls;
        },
        get dbCalls() {
          return dbCalls;
        },
        get redisCalls() {
          return redisCalls;
        },
      },
    };
  }

  function mockRes() {
    const res: any = {
      statusCode: 200,
      status: jest.fn(function (this: any, code: number) {
        this.statusCode = code;
        return this;
      }),
    };
    return res;
  }

  function assertNoSensitive(payload: unknown) {
    const raw = JSON.stringify(payload);
    for (const key of SENSITIVE_KEYS) {
      expect(raw).not.toContain(key);
    }
  }

  it('health saludable: 200, sin metadatos sensibles ni Brevo', async () => {
    const { controller, counters } = makeDeps();
    const res = mockRes();
    const body = await controller.check(res);
    expect(res.status).not.toHaveBeenCalled();
    expect(body.status).toBe('ok');
    expect(body.services.database).toBe('ok');
    expect(body).not.toHaveProperty('mailDetail');
    expect(body).not.toHaveProperty('missingEnv');
    assertNoSensitive(body);
    expect(counters.mailVerifyCalls).toBe(0);
  });

  it('database crítica caída → status error (503) sin details/missingEnv', async () => {
    const { controller } = makeDeps({ dbOk: false });
    const res = mockRes();
    const body = await controller.check(res);
    expect(res.status).toHaveBeenCalledWith(503);
    expect(body.status).toBe('error');
    expect(body.services.database).toBe('error');
    expect(body).not.toHaveProperty('missingEnv');
    expect(body).not.toHaveProperty('mailDetail');
    assertNoSensitive(body);
  });

  it('auth secrets ausentes → error crítico', async () => {
    const { service } = makeDeps({ accessSecret: null, refreshSecret: null });
    const body = await service.getPublicHealth();
    expect(body.status).toBe('error');
    expect(body.services.auth).toBe('error');
  });

  it('redis caído degrada pero no tumba (200 / degraded)', async () => {
    const { controller } = makeDeps({ redisOk: false });
    const res = mockRes();
    const body = await controller.check(res);
    expect(res.status).not.toHaveBeenCalled();
    expect(body.status).toBe('degraded');
    expect(body.services.redis).toBe('degraded');
  });

  it('mail no configurado (enabled) → degraded local sin verifyConnection', async () => {
    const { service, counters } = makeDeps({ mailConfigured: false });
    const body = await service.getPublicHealth();
    expect(body.services.mail).toBe('degraded');
    expect(counters.mailVerifyCalls).toBe(0);
  });

  it('fallo de Brevo en admin no contamina respuesta pública ni deja stack', async () => {
    const { service, counters } = makeDeps({ mailVerifyOk: false });
    const admin = await service.getAdminHealth();
    expect(admin.mail.verify).toBe('failed');
    expect(counters.mailVerifyCalls).toBe(1);
    assertNoSensitive(admin);

    service.resetCachesForTests();
    const pub = await service.getPublicHealth();
    expect(counters.mailVerifyCalls).toBe(1); // público no llama Brevo
    expect(pub).not.toHaveProperty('mail');
    assertNoSensitive(pub);
  });

  it('timeout de database no bloquea indefinidamente', async () => {
    jest.useFakeTimers();
    try {
      const { service } = makeDeps({ dbHang: true });
      const pending = service.getPublicHealth();
      await jest.advanceTimersByTimeAsync(3_000);
      const body = await pending;
      expect(body.services.database).toBe('error');
      expect(body.status).toBe('error');
    } finally {
      jest.useRealTimers();
    }
  });

  it('peticiones concurrentes coalescen una sola verificación', async () => {
    const { service, counters } = makeDeps({ dbDelayMs: 80 });
    const [a, b, c] = await Promise.all([
      service.getPublicHealth(),
      service.getPublicHealth(),
      service.getPublicHealth(),
    ]);
    expect(counters.dbCalls).toBe(1);
    expect(counters.redisCalls).toBe(1);
    expect(a).toEqual(b);
    expect(b).toEqual(c);
  });

  it('caché pública reutiliza resultado y expira', async () => {
    const { service, counters } = makeDeps();
    await service.getPublicHealth();
    await service.getPublicHealth();
    expect(counters.dbCalls).toBe(1);

    // Forzar expiración moviendo el reloj del cache.
    (service as any).publicCache.at = Date.now() - 60_000;
    await service.getPublicHealth();
    expect(counters.dbCalls).toBe(2);
  });

  it('admin mail verify se cachea (sin amplificación)', async () => {
    const { service, counters } = makeDeps();
    await service.getAdminHealth();
    await service.getAdminHealth();
    expect(counters.mailVerifyCalls).toBe(1);
    const second = await service.getAdminHealth();
    expect(second.mail.verify).toMatch(/cached_/);
    expect(counters.mailVerifyCalls).toBe(1);
  });

  it('getMailStatusDetail sanitizado no filtra len/prefix/from', () => {
    // Validación de contrato del helper usado por diagnóstico.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { MailService } = require('../../modules/notifications/mail.service');
    const config: any = {
      get: jest.fn((k: string) => {
        if (k === 'smtp.enabled') return true;
        if (k === 'smtp.brevoApiKey') return `xkeysib-${'a'.repeat(80)}`;
        if (k === 'smtp.from') return 'ops@example.com';
        return undefined;
      }),
    };
    const svc = new MailService(config);
    const detail = svc.getMailStatusDetail();
    expect(detail).toBe('brevo_configured');
    expect(detail).not.toContain('len=');
    expect(detail).not.toContain('prefix');
    expect(detail).not.toContain('from=');
  });

  it('mail configurado localmente ≠ conectividad Brevo verificada en público', async () => {
    const { service, counters, controller } = makeDeps({
      mailConfigured: true,
      mailVerifyOk: true,
    });
    const res = mockRes();
    const pub = await controller.check(res);
    expect(pub.services.mail).toBe('ok');
    expect(counters.mailVerifyCalls).toBe(0);
    expect(pub).not.toHaveProperty('mail');

    const admin = await service.getAdminHealth();
    expect(admin.mail.state).toBe('configured');
    expect(admin.mail.verify).toBe('ok'); // solo admin dispara verify
    expect(counters.mailVerifyCalls).toBe(1);
  });

  it('diagnóstico admin no expone secretos ni cadenas de conexión', async () => {
    const { service } = makeDeps();
    const admin = await service.getAdminHealth();
    assertNoSensitive(admin);
    expect(admin).not.toHaveProperty('missingEnv');
    expect(admin).not.toHaveProperty('mailDetail');
    expect(JSON.stringify(admin)).not.toMatch(/password|secretKey|accessKey/i);
  });

  it('GET admin/system/health exige MANAGE_USERS (USER/BAR denegados)', () => {
    const required = Reflect.getMetadata(
      PERMISSIONS_KEY,
      AdminController.prototype.systemHealth,
    );
    expect(required).toEqual([AuthPermission.MANAGE_USERS]);

    const reflector = {
      getAllAndOverride: jest.fn().mockReturnValue([AuthPermission.MANAGE_USERS]),
    };
    const guard = new PermissionsGuard(reflector as unknown as Reflector);
    const ctxFor = (user: Record<string, unknown> | undefined) =>
      ({
        getHandler: () => AdminController.prototype.systemHealth,
        getClass: () => AdminController,
        switchToHttp: () => ({ getRequest: () => ({ user }) }),
      }) as any;

    expect(() => guard.canActivate(ctxFor(undefined))).toThrow(UnauthorizedException);
    expect(() =>
      guard.canActivate(
        ctxFor({ sub: 'u1', role: Role.USER, permissions: [] }),
      ),
    ).toThrow(AuthForbiddenException);
    expect(() =>
      guard.canActivate(
        ctxFor({ sub: 'b1', role: Role.BAR, permissions: ['manage_bar'] }),
      ),
    ).toThrow(AuthForbiddenException);
    expect(
      guard.canActivate(
        ctxFor({
          sub: 'a1',
          role: Role.ADMIN,
          permissions: [AuthPermission.MANAGE_USERS],
        }),
      ),
    ).toBe(true);
  });

  it('timeouts repetidos no acumulan inflight ni caché saludable eterna', async () => {
    jest.useFakeTimers();
    try {
      const { service, counters } = makeDeps({ dbHang: true });
      const first = service.getPublicHealth();
      await jest.advanceTimersByTimeAsync(3_000);
      const body1 = await first;
      expect(body1.status).toBe('error');
      expect(counters.dbCalls).toBe(1);
      expect((service as any).publicInflight).toBeNull();

      // Dentro de TTL: no nuevos checks (no acumulación).
      await service.getPublicHealth();
      expect(counters.dbCalls).toBe(1);

      // Tras expirar: un nuevo intento, sigue error (no falso ok indefinido).
      (service as any).publicCache.at = Date.now() - 60_000;
      const second = service.getPublicHealth();
      await jest.advanceTimersByTimeAsync(3_000);
      const body2 = await second;
      expect(body2.status).toBe('error');
      expect(counters.dbCalls).toBe(2);
      expect((service as any).publicInflight).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('Redis caído con DB/auth OK: health disponible (200 degraded)', async () => {
    const { controller } = makeDeps({ redisOk: false, dbOk: true });
    const res = mockRes();
    const body = await controller.check(res);
    expect(res.status).not.toHaveBeenCalled();
    expect(body.status).toBe('degraded');
    expect(body.services.database).toBe('ok');
    expect(body.services.auth).toBe('ok');
    expect(body.services.redis).toBe('degraded');
  });
});

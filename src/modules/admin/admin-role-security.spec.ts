import {
  BadRequestException,
  ConflictException,
  ExecutionContext,
  ForbiddenException,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import {
  BarDeletionAssistanceStatus,
  Role,
  SubscriptionStatus,
} from '@prisma/client';
import { sha256 } from '../../common/utils/crypto.util';
import { AuthService } from '../auth/auth.service';
import { AuthForbiddenException } from '../auth/exceptions/auth-forbidden.exception';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { AuthPermission } from '../auth/permissions/auth-permission.enum';
import { JwtStrategy } from '../auth/strategies/jwt.strategy';
import { AdminController } from './admin.controller';
import {
  ROLE_GOVERNANCE_ADVISORY_LOCK_KEY,
  userAccountAdvisoryLockKey,
} from './admin-role-policy.util';
import { AdminService } from './admin.service';
import {
  ADMIN_1_ID,
  ADMIN_2_ID,
  BAR_OWNER_ID,
  MISSING_USER_ID,
  ORPHAN_BAR_USER_ID,
  SA_1_ID,
  SA_2_ID,
  USER_1_ID,
  USER_2_ID,
  createStatefulAdminPrismaMock,
  expectZeroDataWrites,
  makeUserRow,
} from './admin-role-security.mock';

describe('SEC-7A-02 — Seguridad de roles administrativos (AdminController + AdminService)', () => {
  const ACCESS_SECRET = 'test-access-secret-sec-7a-02-isolated';
  const REFRESH_SECRET = 'test-refresh-secret-sec-7a-02-isolated';

  let logSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function setupFixture() {
    const now = new Date('2026-12-07T10:00:00.000Z');
    const future = new Date(Date.now() + 7 * 86_400_000);
    const rawRefresh1 = 'raw-refresh-token-device-1';
    const rawRefresh2 = 'raw-refresh-token-device-2';

    const prisma = createStatefulAdminPrismaMock({
      users: [
        makeUserRow({ id: SA_1_ID, role: Role.SUPER_ADMIN, email: 'sa1@drinkquest.test', displayName: 'Super Uno' }),
        makeUserRow({ id: SA_2_ID, role: Role.SUPER_ADMIN, email: 'sa2@drinkquest.test', displayName: 'Super Dos' }),
        makeUserRow({ id: ADMIN_1_ID, role: Role.ADMIN, email: 'admin1@drinkquest.test', displayName: 'Admin Uno' }),
        makeUserRow({ id: ADMIN_2_ID, role: Role.ADMIN, email: 'admin2@drinkquest.test', displayName: 'Admin Dos' }),
        makeUserRow({ id: USER_1_ID, role: Role.USER, securityVersion: 4, email: 'user1@drinkquest.test', displayName: 'Cliente Uno' }),
        makeUserRow({ id: USER_2_ID, role: Role.USER, securityVersion: 1, email: 'user2@drinkquest.test', displayName: 'Cliente Dos' }),
        makeUserRow({ id: BAR_OWNER_ID, role: Role.BAR, securityVersion: 3, email: 'bar1@drinkquest.test', displayName: 'Bar Activo' }),
        makeUserRow({ id: ORPHAN_BAR_USER_ID, role: Role.BAR, securityVersion: 2, email: 'orphanbar@drinkquest.test', displayName: 'Bar Huerfano' }),
      ],
      refreshTokens: [
        {
          id: '00000000-0000-4000-8000-000000000101',
          userId: USER_1_ID,
          familyId: '00000000-0000-4000-8000-000000000201',
          tokenHash: sha256(rawRefresh1),
          expiresAt: future,
          revokedAt: null,
          replacedById: null,
          createdAt: now,
        },
        {
          id: '00000000-0000-4000-8000-000000000102',
          userId: USER_1_ID,
          familyId: '00000000-0000-4000-8000-000000000202',
          tokenHash: sha256(rawRefresh2),
          expiresAt: future,
          revokedAt: null,
          replacedById: null,
          createdAt: now,
        },
      ],
      bars: [
        {
          id: '00000000-0000-4000-8000-000000000301',
          ownerUserId: BAR_OWNER_ID,
          businessName: 'La Mezcalería Oficial',
          isActive: true,
          deletedAt: null,
          subscription: {
            id: '00000000-0000-4000-8000-000000000401',
            status: SubscriptionStatus.ACTIVE,
            stripeCustomerId: 'cus_fake_bar_owner',
            stripeSubscriptionId: 'sub_fake_bar_owner',
          },
        },
      ],
    });

    const realtime = { disconnectUser: jest.fn() };
    const accessRevocation = {
      isRevoked: jest.fn().mockResolvedValue(false),
      isSessionRevoked: jest.fn().mockResolvedValue(false),
      markSessionRevoked: jest.fn().mockResolvedValue(true),
      forceDisconnect: jest.fn().mockResolvedValue(undefined),
      markRevoked: jest.fn(),
    };
    const usersService = { adminDeactivateUser: jest.fn() };
    const adminBarsMenu = { getBarMenu: jest.fn(), setBarMenu: jest.fn() };

    const service = new AdminService(
      prisma as never,
      usersService as never,
      realtime as never,
      accessRevocation as never,
    );
    const health = { getAdminHealth: jest.fn() };
    const controller = new AdminController(
      service,
      adminBarsMenu as never,
      health as never,
    );

    return {
      prisma,
      realtime,
      accessRevocation,
      service,
      controller,
      rawRefresh1,
      rawRefresh2,
    };
  }

  describe('1. Autoescalamiento ADMIN y cambios de rol propios', () => {
    it('bloquea autoescalamiento ADMIN -> SUPER_ADMIN en controlador y servicio sin escrituras', async () => {
      const { controller, prisma, realtime, accessRevocation } = setupFixture();

      await expect(
        controller.setRole(
          { sub: ADMIN_1_ID, email: 'admin1@drinkquest.test', role: Role.ADMIN },
          ADMIN_1_ID,
          { role: Role.SUPER_ADMIN },
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expectZeroDataWrites(prisma);
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(realtime.disconnectUser).not.toHaveBeenCalled();
      expect(accessRevocation.forceDisconnect).not.toHaveBeenCalled();
      expect(prisma.__state.getUser(ADMIN_1_ID)?.role).toBe(Role.ADMIN);
    });

    it('bloquea cambio de rol propio tanto para ADMIN como para SUPER_ADMIN (incluso autodegradación)', async () => {
      const { service, prisma } = setupFixture();

      await expect(
        service.setUserRole(ADMIN_1_ID, ADMIN_1_ID, Role.USER),
      ).rejects.toBeInstanceOf(ForbiddenException);

      await expect(
        service.setUserRole(SA_1_ID, SA_1_ID, Role.ADMIN),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expectZeroDataWrites(prisma);
    });
  });

  describe('2. ADMIN intentando asignar SUPER_ADMIN o modificar otros administradores', () => {
    it('rechaza que ADMIN convierta a un USER o BAR en SUPER_ADMIN (403, cero escrituras)', async () => {
      const { service, prisma, realtime, accessRevocation } = setupFixture();

      await expect(
        service.setUserRole(ADMIN_1_ID, USER_1_ID, Role.SUPER_ADMIN),
      ).rejects.toBeInstanceOf(ForbiddenException);

      await expect(
        service.setUserRole(ADMIN_1_ID, BAR_OWNER_ID, Role.SUPER_ADMIN),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expectZeroDataWrites(prisma);
      expect(realtime.disconnectUser).not.toHaveBeenCalled();
      expect(accessRevocation.forceDisconnect).not.toHaveBeenCalled();
      expect(prisma.__state.getUser(USER_1_ID)?.role).toBe(Role.USER);
    });

    it('rechaza que ADMIN promueva un USER a ADMIN (solo SUPER_ADMIN delega roles administrativos)', async () => {
      const { service, prisma } = setupFixture();

      await expect(
        service.setUserRole(ADMIN_1_ID, USER_1_ID, Role.ADMIN),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expectZeroDataWrites(prisma);
      expect(prisma.__state.getUser(USER_1_ID)?.role).toBe(Role.USER);
    });

    it('rechaza que ADMIN modifique a otro ADMIN o a un SUPER_ADMIN hacia cualquier rol (403, cero escrituras)', async () => {
      const { service, prisma } = setupFixture();

      for (const newRole of [Role.USER, Role.BAR, Role.ADMIN, Role.SUPER_ADMIN]) {
        await expect(
          service.setUserRole(ADMIN_1_ID, ADMIN_2_ID, newRole),
        ).rejects.toBeInstanceOf(ForbiddenException);

        await expect(
          service.setUserRole(ADMIN_1_ID, SA_1_ID, newRole),
        ).rejects.toBeInstanceOf(ForbiddenException);
      }

      expectZeroDataWrites(prisma);
      expect(prisma.__state.getUser(ADMIN_2_ID)?.role).toBe(Role.ADMIN);
      expect(prisma.__state.getUser(SA_1_ID)?.role).toBe(Role.SUPER_ADMIN);
    });
  });

  describe('3. Validación de autorización en capa de servicio y guard', () => {
    it('bloquea en PermissionsGuard a USER y BAR y también en AdminService si se invoca directamente', async () => {
      const { service, prisma } = setupFixture();
      const reflector = new Reflector();
      jest
        .spyOn(reflector, 'getAllAndOverride')
        .mockReturnValue([AuthPermission.MANAGE_USERS]);
      const guard = new PermissionsGuard(reflector);

      const makeCtx = (role: Role): ExecutionContext =>
        ({
          getHandler: () => ({}),
          getClass: () => ({}),
          switchToHttp: () => ({
            getRequest: () => ({ user: { sub: USER_1_ID, role } }),
          }),
        }) as unknown as ExecutionContext;

      expect(() => guard.canActivate(makeCtx(Role.USER))).toThrow(AuthForbiddenException);
      expect(() => guard.canActivate(makeCtx(Role.BAR))).toThrow(AuthForbiddenException);

      // Defensa en profundidad: llamada directa al servicio sin pasar por el guard
      await expect(
        service.setUserRole(USER_1_ID, USER_2_ID, Role.USER),
      ).rejects.toBeInstanceOf(ForbiddenException);

      await expect(
        service.setUserRole(BAR_OWNER_ID, USER_2_ID, Role.USER),
      ).rejects.toBeInstanceOf(ForbiddenException);

      // Actor inexistente o dado de baja
      prisma.__state.setUser(
        makeUserRow({ id: SA_2_ID, role: Role.SUPER_ADMIN, deletedAt: new Date() }),
      );
      await expect(
        service.setUserRole(SA_2_ID, USER_1_ID, Role.ADMIN),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expectZeroDataWrites(prisma);
    });
  });

  describe('4. SUPER_ADMIN autorizado + invalidación real de credenciales anteriores', () => {
    it('promueve USER -> ADMIN atómicamente, revoca refresh tokens, invalida JWT previos y nunca expone passwordHash', async () => {
      const { controller, prisma, realtime, accessRevocation, rawRefresh1 } = setupFixture();

      const config = new ConfigService({
        auth: {
          accessSecret: ACCESS_SECRET,
          refreshSecret: REFRESH_SECRET,
          accessExpires: '15m',
          refreshExpires: '7d',
        },
      });
      const jwt = new JwtService({});
      const strategy = new JwtStrategy(
        config,
        prisma as never,
        accessRevocation as never,
      );
      const authService = new AuthService(
        prisma as never,
        jwt,
        config,
        { isConfigured: () => false } as never,
        { createTrialSubscription: jest.fn() } as never,
        { buildForUser: jest.fn().mockResolvedValue({}) } as never,
        { assertEmailAvailableForRegistration: jest.fn() } as never,
        realtime as never,
      );

      const signedRefresh = await jwt.signAsync(
        { sub: USER_1_ID, type: 'refresh', fid: '00000000-0000-4000-8000-000000000201', jti: 'jti-1' },
        { secret: REFRESH_SECRET, algorithm: 'HS256', expiresIn: '7d' },
      );
      // Vinculamos un refresh firmado real para probar AuthService.refresh end-to-end
      const prismaAny = prisma as any;
      await prisma.$transaction(async (tx: any) => {
        // Solo lectura en prueba previa; inyectamos token firmado en estado semilla
        void tx;
      });
      prismaAny.__spies.refreshTokenUpdateMany.mockClear();
      // Ajustamos el hash del primer token al JWT firmado real
      const tokensBefore = prisma.__state.getRefreshTokensForUser(USER_1_ID);
      tokensBefore[0].tokenHash = sha256(signedRefresh);
      void rawRefresh1;

      // 1) Antes del cambio de rol, el access JWT con sv=4 es válido como USER
      const validatedBefore = await strategy.validate({
        sub: USER_1_ID,
        email: 'user1@drinkquest.test',
        role: Role.USER,
        sv: 4,
      });
      expect(validatedBefore.role).toBe(Role.USER);

      // 2) SUPER_ADMIN ejecuta el cambio USER -> ADMIN
      const updated = await controller.setRole(
        { sub: SA_1_ID, email: 'sa1@drinkquest.test', role: Role.SUPER_ADMIN },
        USER_1_ID,
        { role: Role.ADMIN },
      );

      expect(updated).toMatchObject({
        id: USER_1_ID,
        role: Role.ADMIN,
        securityVersion: 5,
      });
      expect(updated).not.toHaveProperty('passwordHash');

      // 3) Todos los refresh tokens previos quedaron revocados en la misma transacción
      const tokensAfter = prisma.__state.getRefreshTokensForUser(USER_1_ID);
      expect(tokensAfter).toHaveLength(2);
      expect(tokensAfter.every((t) => t.revokedAt instanceof Date)).toBe(true);

      // 4) Desconexión local + pub/sub versionada por securityVersion; markRevoked NO llamado
      expect(realtime.disconnectUser).toHaveBeenCalledTimes(1);
      expect(realtime.disconnectUser).toHaveBeenCalledWith(USER_1_ID, {
        minSecurityVersion: 5,
        reason: 'admin_role_change',
      });
      expect(accessRevocation.forceDisconnect).toHaveBeenCalledTimes(1);
      expect(accessRevocation.forceDisconnect).toHaveBeenCalledWith(USER_1_ID, {
        minSecurityVersion: 5,
        reason: 'admin_role_change',
      });
      expect(accessRevocation.markRevoked).not.toHaveBeenCalled();

      // 5) El access JWT anterior (sv=4) queda inmediatamente invalidado en JwtStrategy
      await expect(
        strategy.validate({
          sub: USER_1_ID,
          email: 'user1@drinkquest.test',
          role: Role.USER,
          sv: 4,
        }),
      ).rejects.toThrow(new UnauthorizedException('Sesión invalidada'));

      // 6) El refresh token anterior queda rechazado en AuthService.refresh
      await expect(authService.refresh(signedRefresh)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );

      // 7) Un nuevo access JWT emitido tras re-login (sv=5) funciona de inmediato con permisos ADMIN
      const validatedAfterRelogin = await strategy.validate({
        sub: USER_1_ID,
        email: 'user1@drinkquest.test',
        role: Role.ADMIN,
        sv: 5,
      });
      expect(validatedAfterRelogin.role).toBe(Role.ADMIN);
      expect(validatedAfterRelogin.permissions).toContain(AuthPermission.MANAGE_USERS);
    });

    it('permite a SUPER_ADMIN promover ADMIN -> SUPER_ADMIN y degradar SUPER_ADMIN -> ADMIN cuando queda otro SUPER_ADMIN activo', async () => {
      const { service, prisma } = setupFixture();

      const promoted = await service.setUserRole(SA_1_ID, ADMIN_1_ID, Role.SUPER_ADMIN);
      expect(promoted.role).toBe(Role.SUPER_ADMIN);
      expect(promoted.securityVersion).toBe(3);

      const demoted = await service.setUserRole(SA_1_ID, SA_2_ID, Role.ADMIN);
      expect(demoted.role).toBe(Role.ADMIN);
      expect(prisma.__state.getUser(SA_1_ID)?.role).toBe(Role.SUPER_ADMIN);
    });

    it('es idempotente cuando el rol solicitado ya coincide con el actual (sin incrementar sv ni revocar sesiones)', async () => {
      const { service, prisma, realtime, accessRevocation } = setupFixture();

      const res = await service.setUserRole(SA_1_ID, ADMIN_1_ID, Role.ADMIN);
      expect(res.role).toBe(Role.ADMIN);
      expect(res.securityVersion).toBe(2);
      expectZeroDataWrites(prisma);
      expect(realtime.disconnectUser).not.toHaveBeenCalled();
      expect(accessRevocation.forceDisconnect).not.toHaveBeenCalled();
    });
  });

  describe('5. Protección del último SUPER_ADMIN activo', () => {
    it('impide degradar al único SUPER_ADMIN activo (409 Conflict / 403 si propio) sin escrituras', async () => {
      const { service, prisma } = setupFixture();
      // Dejamos a SA_2 como eliminado lógicamente; SA_1 es el único SUPER_ADMIN activo
      prisma.__state.setUser(
        makeUserRow({ id: SA_2_ID, role: Role.SUPER_ADMIN, deletedAt: new Date() }),
      );

      await expect(
        service.setUserRole(SA_1_ID, SA_1_ID, Role.ADMIN),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expectZeroDataWrites(prisma);

      // Incluso si en un escenario inconsistente un actor autorizado intentara degradar al único SUPER_ADMIN listado
      prisma.__state.setUser(makeUserRow({ id: SA_2_ID, role: Role.SUPER_ADMIN }));
      jest
        .spyOn(prisma, '$transaction')
        .mockImplementationOnce(async (fn: any) =>
          fn({
            $executeRaw: jest.fn().mockResolvedValue(1),
            user: {
              findFirst: jest
                .fn()
                .mockResolvedValueOnce({ id: SA_1_ID, role: Role.SUPER_ADMIN })
                .mockResolvedValueOnce(makeUserRow({ id: SA_2_ID, role: Role.SUPER_ADMIN })),
              findMany: jest.fn().mockResolvedValue([{ id: SA_2_ID }]),
              updateMany: prisma.__spies.userUpdateMany,
              count: jest.fn().mockResolvedValue(0),
            },
            bar: { findFirst: jest.fn().mockResolvedValue(null) },
            barDeletionAssistanceRequest: { findFirst: jest.fn().mockResolvedValue(null) },
            refreshToken: { updateMany: prisma.__spies.refreshTokenUpdateMany },
          }),
        );

      await expect(
        service.setUserRole(SA_1_ID, SA_2_ID, Role.ADMIN),
      ).rejects.toBeInstanceOf(ConflictException);
      expectZeroDataWrites(prisma);
    });
  });

  describe('6. Concurrencia y atomicidad transaccional', () => {
    it('serializa degradación cruzada concurrente entre los dos únicos SUPER_ADMIN garantizando que sobreviva 1 SUPER_ADMIN activo', async () => {
      const { service, prisma } = setupFixture();

      const results = await Promise.allSettled([
        service.setUserRole(SA_1_ID, SA_2_ID, Role.ADMIN),
        service.setUserRole(SA_2_ID, SA_1_ID, Role.ADMIN),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toBeInstanceOf(ForbiddenException);

      const remainingSuperAdmins = [SA_1_ID, SA_2_ID].filter(
        (id) => prisma.__state.getUser(id)?.role === Role.SUPER_ADMIN,
      );
      expect(remainingSuperAdmins).toHaveLength(1);
    });

    it('detecta conflicto optimista CAS si securityVersion cambia a mitad de la transacción (409 sin revocar tokens)', async () => {
      const { service, prisma, realtime } = setupFixture();
      prisma.__hooks.onBeforeUserUpdateMany = (txState) => {
        const current = txState.users.get(USER_1_ID)!;
        // Simulamos mutación externa concurrente de securityVersion entre el findFirst y el CAS updateMany
        txState.users.set(USER_1_ID, { ...current, securityVersion: current.securityVersion + 1 });
      };

      await expect(
        service.setUserRole(SA_1_ID, USER_1_ID, Role.ADMIN),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(prisma.__spies.refreshTokenUpdateMany).not.toHaveBeenCalled();
      expect(realtime.disconnectUser).not.toHaveBeenCalled();
      expect(prisma.__state.getUser(USER_1_ID)?.role).toBe(Role.USER);
      expect(prisma.__state.getUser(USER_1_ID)?.securityVersion).toBe(4);
    });

    it('revierte completamente role y securityVersion si falla la revocación de refresh tokens en la transacción', async () => {
      const { service, prisma, realtime, accessRevocation } = setupFixture();
      prisma.__hooks.onBeforeRefreshRevoke = () => {
        throw new Error('simulated_postgres_deadlock_or_io_error');
      };

      await expect(
        service.setUserRole(SA_1_ID, USER_1_ID, Role.ADMIN),
      ).rejects.toThrow('simulated_postgres_deadlock_or_io_error');

      // Ningún cambio parcial persistido en el estado post-rollback
      const userAfter = prisma.__state.getUser(USER_1_ID)!;
      expect(userAfter.role).toBe(Role.USER);
      expect(userAfter.securityVersion).toBe(4);
      expect(
        prisma.__state.getRefreshTokensForUser(USER_1_ID).every((t) => t.revokedAt === null),
      ).toBe(true);
      expect(realtime.disconnectUser).not.toHaveBeenCalled();
      expect(accessRevocation.forceDisconnect).not.toHaveBeenCalled();
    });
  });

  describe('7. Compatibilidad USER / BAR / ADMIN e invariantes comerciales', () => {
    it('impide convertir USER -> BAR cuando el usuario no tiene establecimiento activo con suscripción vigente (409, cero escrituras)', async () => {
      const { service, prisma } = setupFixture();

      await expect(
        service.setUserRole(SA_1_ID, USER_1_ID, Role.BAR),
      ).rejects.toBeInstanceOf(ConflictException);

      await expect(
        service.setUserRole(ADMIN_1_ID, USER_1_ID, Role.BAR),
      ).rejects.toBeInstanceOf(ConflictException);

      expectZeroDataWrites(prisma);
      expect(prisma.__state.getUser(USER_1_ID)?.role).toBe(Role.USER);
    });

    it('impide convertir BAR -> USER / ADMIN / SUPER_ADMIN mientras tenga establecimiento comercial vinculado (409, cero escrituras)', async () => {
      const { service, prisma } = setupFixture();

      for (const targetRole of [Role.USER, Role.ADMIN, Role.SUPER_ADMIN]) {
        await expect(
          service.setUserRole(SA_1_ID, BAR_OWNER_ID, targetRole),
        ).rejects.toBeInstanceOf(ConflictException);
      }

      expectZeroDataWrites(prisma);
      expect(prisma.__state.getUser(BAR_OWNER_ID)?.role).toBe(Role.BAR);
    });

    it('impide convertir BAR huérfano si mantiene una solicitud BarDeletionAssistanceRequest abierta (409)', async () => {
      const prisma = createStatefulAdminPrismaMock({
        users: [
          makeUserRow({ id: SA_1_ID, role: Role.SUPER_ADMIN }),
          makeUserRow({ id: ORPHAN_BAR_USER_ID, role: Role.BAR }),
        ],
        assistanceRequests: [
          {
            id: '00000000-0000-4000-8000-000000000501',
            userId: ORPHAN_BAR_USER_ID,
            barId: '00000000-0000-4000-8000-000000000399',
            status: BarDeletionAssistanceStatus.OPEN,
          },
        ],
      });
      const service = new AdminService(prisma as never, {} as never);

      await expect(
        service.setUserRole(SA_1_ID, ORPHAN_BAR_USER_ID, Role.USER),
      ).rejects.toBeInstanceOf(ConflictException);
      expectZeroDataWrites(prisma);
    });

    it('permite remediar BAR huérfano (sin Bar vinculado ni solicitud abierta) hacia USER y permite USER -> BAR si ya posee Bar activo con suscripción', async () => {
      const prisma = createStatefulAdminPrismaMock({
        users: [
          makeUserRow({ id: ADMIN_1_ID, role: Role.ADMIN }),
          makeUserRow({ id: ORPHAN_BAR_USER_ID, role: Role.BAR, securityVersion: 1 }),
          makeUserRow({ id: USER_2_ID, role: Role.USER, securityVersion: 1 }),
        ],
        bars: [
          {
            id: '00000000-0000-4000-8000-000000000302',
            ownerUserId: USER_2_ID,
            businessName: 'Terraza Previnculada',
            isActive: true,
            deletedAt: null,
            subscription: {
              id: '00000000-0000-4000-8000-000000000402',
              status: SubscriptionStatus.TRIAL,
              stripeCustomerId: null,
              stripeSubscriptionId: null,
            },
          },
        ],
      });
      const service = new AdminService(prisma as never, {} as never);

      const remediated = await service.setUserRole(ADMIN_1_ID, ORPHAN_BAR_USER_ID, Role.USER);
      expect(remediated.role).toBe(Role.USER);
      expect(remediated.securityVersion).toBe(2);

      const restoredBar = await service.setUserRole(ADMIN_1_ID, USER_2_ID, Role.BAR);
      expect(restoredBar.role).toBe(Role.BAR);
      expect(restoredBar.securityVersion).toBe(2);
    });
  });

  describe('8. Entradas inválidas en servicio, objetivo inexistente y sanitización de auditoría', () => {
    it('rechaza rol inválido en runtime, UUID inválido y usuario inexistente con cero escrituras', async () => {
      const { service, prisma } = setupFixture();

      await expect(
        service.setUserRole(SA_1_ID, USER_1_ID, 'ROOT' as Role),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        service.setUserRole(SA_1_ID, 'bad-id', Role.USER),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        service.setUserRole(SA_1_ID, MISSING_USER_ID, Role.ADMIN),
      ).rejects.toBeInstanceOf(NotFoundException);

      expectZeroDataWrites(prisma);
    });

    it('registra eventos estructurados de cambio y rechazo sin emails, nombres, passwordHash ni UUIDs en claro', async () => {
      const { service } = setupFixture();

      await service.setUserRole(SA_1_ID, USER_1_ID, Role.ADMIN);
      await expect(
        service.setUserRole(ADMIN_1_ID, SA_1_ID, Role.USER),
      ).rejects.toBeInstanceOf(ForbiddenException);

      const allLoggedPayloads = [
        ...logSpy.mock.calls.map((c) => String(c[0])),
        ...warnSpy.mock.calls.map((c) => String(c[0])),
      ];

      expect(allLoggedPayloads.some((p) => p.includes('"event":"admin_user_role_changed"'))).toBe(
        true,
      );
      expect(allLoggedPayloads.some((p) => p.includes('"event":"admin_user_role_rejected"'))).toBe(
        true,
      );

      for (const line of allLoggedPayloads) {
        expect(line).not.toContain('sa1@drinkquest.test');
        expect(line).not.toContain('user1@drinkquest.test');
        expect(line).not.toContain('admin1@drinkquest.test');
        expect(line).not.toContain('Cliente Uno');
        expect(line).not.toContain('Super Uno');
        expect(line).not.toContain('$2b$10$');
        expect(line).not.toContain(SA_1_ID);
        expect(line).not.toContain(USER_1_ID);
        expect(line).not.toContain(ADMIN_1_ID);
      }
    });
  });

  describe('9. Revisión final 6.3.7B.2.1 (fallos post-commit Redis/WS, softDeleteUser, idempotencia y orden de locks)', () => {
    it('no revierte ni devuelve 500 si Redis o WebSocket fallan después del commit de PostgreSQL', async () => {
      const { service, prisma, realtime, accessRevocation } = setupFixture();
      realtime.disconnectUser.mockImplementation(() => {
        throw new Error('socket_io_local_adapter_error');
      });
      accessRevocation.forceDisconnect.mockRejectedValue(
        new Error('redis_pubsub_connection_lost'),
      );

      const res = await service.setUserRole(SA_1_ID, USER_1_ID, Role.ADMIN);

      expect(res).toMatchObject({
        id: USER_1_ID,
        role: Role.ADMIN,
        securityVersion: 5,
      });
      expect(res).not.toHaveProperty('passwordHash');
      expect(
        prisma.__state.getRefreshTokensForUser(USER_1_ID).every((t) => t.revokedAt instanceof Date),
      ).toBe(true);

      const warnLines = warnSpy.mock.calls.map((c) => String(c[0]));
      const logLines = logSpy.mock.calls.map((c) => String(c[0]));
      expect(
        warnLines.some((l) => l.includes('"event":"admin_role_change_local_disconnect_failed"')),
      ).toBe(true);
      expect(
        warnLines.some((l) =>
          l.includes('"event":"admin_role_change_distributed_disconnect_failed"'),
        ),
      ).toBe(true);
      expect(logLines.some((l) => l.includes('"event":"admin_user_role_changed"'))).toBe(true);
    });

    it('idempotencia conserva refreshTokens vigentes y omite passwordHash incluso en BAR activo o SUPER_ADMIN', async () => {
      const { service, prisma, realtime, accessRevocation } = setupFixture();

      const barNoop = await service.setUserRole(SA_1_ID, BAR_OWNER_ID, Role.BAR);
      expect(barNoop.role).toBe(Role.BAR);
      expect(barNoop).not.toHaveProperty('passwordHash');

      const userNoop = await service.setUserRole(SA_1_ID, USER_1_ID, Role.USER);
      expect(userNoop.role).toBe(Role.USER);
      expect(userNoop.securityVersion).toBe(4);
      expect(userNoop).not.toHaveProperty('passwordHash');
      expect(
        prisma.__state.getRefreshTokensForUser(USER_1_ID).every((t) => t.revokedAt === null),
      ).toBe(true);

      const saNoop = await service.setUserRole(SA_1_ID, SA_2_ID, Role.SUPER_ADMIN);
      expect(saNoop.role).toBe(Role.SUPER_ADMIN);
      expect(saNoop).not.toHaveProperty('passwordHash');

      expectZeroDataWrites(prisma);
      expect(realtime.disconnectUser).not.toHaveBeenCalled();
      expect(accessRevocation.forceDisconnect).not.toHaveBeenCalled();
    });

    it('softDeleteUser protege cuentas SUPER_ADMIN, ADMIN y BAR frente a desactivación directa', async () => {
      const { service, prisma } = setupFixture();
      const usersDeactivateSpy = jest.fn().mockResolvedValue({ deleted: true });
      (service as any).users = { adminDeactivateUser: usersDeactivateSpy };

      // Protege al último (y a cualquier) SUPER_ADMIN activo
      prisma.__state.setUser(
        makeUserRow({ id: SA_2_ID, role: Role.SUPER_ADMIN, deletedAt: new Date() }),
      );
      await expect(service.softDeleteUser(SA_1_ID)).rejects.toBeInstanceOf(ForbiddenException);

      // Protege cuentas ADMIN y BAR con local comercial
      await expect(service.softDeleteUser(ADMIN_1_ID, SA_1_ID)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      await expect(service.softDeleteUser(BAR_OWNER_ID, SA_1_ID)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(usersDeactivateSpy).not.toHaveBeenCalled();

      // Permite desactivar cuenta USER llana cuando el actor es administrativo
      await expect(service.softDeleteUser(USER_1_ID, SA_1_ID)).resolves.toEqual({ deleted: true });
      expect(usersDeactivateSpy).toHaveBeenCalledWith(USER_1_ID);
    });

    it('adquiere advisory locks en orden canónico compatible con AccountDeletionService incluso con UUID en mayúsculas', async () => {
      const hexTarget = '00000000-0000-4000-8000-0000000000ab';
      const prisma = createStatefulAdminPrismaMock({
        users: [
          makeUserRow({ id: SA_1_ID, role: Role.SUPER_ADMIN }),
          makeUserRow({ id: hexTarget, role: Role.USER, securityVersion: 1 }),
        ],
      });
      const acquiredKeys: number[] = [];
      const origTx = prisma.$transaction;
      prisma.$transaction = jest.fn(async (fn: any) =>
        origTx(async (tx: any) => {
          const origExec = tx.$executeRaw;
          tx.$executeRaw = jest.fn(async (strings: TemplateStringsArray, ...vals: unknown[]) => {
            acquiredKeys.push(vals[0] as number);
            return origExec(strings, ...vals);
          });
          return fn(tx);
        }),
      ) as never;

      const service = new AdminService(prisma as never, {} as never);
      const updated = await service.setUserRole(SA_1_ID, hexTarget.toUpperCase(), Role.ADMIN);

      expect(updated.role).toBe(Role.ADMIN);
      expect(acquiredKeys).toEqual([
        ROLE_GOVERNANCE_ADVISORY_LOCK_KEY,
        userAccountAdvisoryLockKey(hexTarget),
      ]);
    });

    it('serializa cambio de rol USER -> ADMIN contra flujo concurrente de eliminación en ambos órdenes sin deadlock ni estado inconsistente', async () => {
      // Orden A: cambio de rol adquiere targetLock antes de que entre la eliminación -> rol=ADMIN, eliminación rechazada (403)
      {
        const { service, prisma } = setupFixture();
        const targetLock = userAccountAdvisoryLockKey(USER_1_ID);
        let launchDelete!: () => void;
        const waitRoleLocked = new Promise<void>((resolve) => {
          launchDelete = resolve;
        });
        prisma.__hooks.onBeforeUserUpdateMany = () => {
          launchDelete();
        };

        const simulatedSelfDelete = async () => {
          await waitRoleLocked;
          return prisma.$transaction(async (tx: any) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(${targetLock})`;
            const live = await tx.user.findFirst({
              where: { id: USER_1_ID, deletedAt: null },
              select: { id: true, role: true },
            });
            if (!live) throw new NotFoundException('Usuario no encontrado');
            if (live.role !== Role.USER) {
              throw new ForbiddenException('Las cuentas administrativas no pueden eliminarse.');
            }
            await tx.user.delete({ where: { id: USER_1_ID } });
            return { deleted: true };
          });
        };

        const [roleOutcome, deleteOutcome] = await Promise.allSettled([
          service.setUserRole(SA_1_ID, USER_1_ID, Role.ADMIN),
          simulatedSelfDelete(),
        ]);

        expect(roleOutcome.status).toBe('fulfilled');
        expect(deleteOutcome.status).toBe('rejected');
        expect((deleteOutcome as PromiseRejectedResult).reason).toBeInstanceOf(ForbiddenException);
        expect(prisma.__state.getUser(USER_1_ID)?.role).toBe(Role.ADMIN);
      }

      // Orden B: eliminación adquiere targetLock primero y borra USER_1 -> setUserRole despierta y rechaza 404 NotFound
      {
        const { service, prisma } = setupFixture();
        const targetLock = userAccountAdvisoryLockKey(USER_1_ID);

        const simulatedSelfDeleteFirst = () =>
          prisma.$transaction(async (tx: any) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(${targetLock})`;
            const live = await tx.user.findFirst({
              where: { id: USER_1_ID, deletedAt: null },
              select: { id: true, role: true },
            });
            if (!live) throw new NotFoundException('Usuario no encontrado');
            if (live.role !== Role.USER) {
              throw new ForbiddenException('Las cuentas administrativas no pueden eliminarse.');
            }
            await tx.user.delete({ where: { id: USER_1_ID } });
            return { deleted: true };
          });

        const [deleteOutcome, roleOutcome] = await Promise.allSettled([
          simulatedSelfDeleteFirst(),
          service.setUserRole(SA_1_ID, USER_1_ID, Role.ADMIN),
        ]);

        expect(deleteOutcome.status).toBe('fulfilled');
        expect(roleOutcome.status).toBe('rejected');
        expect((roleOutcome as PromiseRejectedResult).reason).toBeInstanceOf(NotFoundException);
        expect(prisma.__state.getUser(USER_1_ID)).toBeUndefined();
      }
    });

    it('rechaza AuthService.refresh (401) si setUserRole revoca el refreshToken entre la lectura inicial y el reclamo transaccional', async () => {
      const { service, prisma, realtime } = setupFixture();
      const config = new ConfigService({
        auth: {
          accessSecret: ACCESS_SECRET,
          refreshSecret: REFRESH_SECRET,
          accessExpires: '15m',
          refreshExpires: '7d',
        },
      });
      const jwt = new JwtService({});
      const authService = new AuthService(
        prisma as never,
        jwt,
        config,
        { isConfigured: () => false } as never,
        { createTrialSubscription: jest.fn() } as never,
        { buildForUser: jest.fn().mockResolvedValue({}) } as never,
        { assertEmailAvailableForRegistration: jest.fn() } as never,
        realtime as never,
      );

      const signedRefresh = await jwt.signAsync(
        {
          sub: USER_1_ID,
          type: 'refresh',
          fid: '00000000-0000-4000-8000-000000000201',
          jti: 'jti-race',
        },
        { secret: REFRESH_SECRET, algorithm: 'HS256', expiresIn: '7d' },
      );
      prisma.__state.getRefreshTokensForUser(USER_1_ID)[0].tokenHash = sha256(signedRefresh);

      // Interceptamos la verificación JWT en refresh() para ejecutar setUserRole justo después del findFirst inicial
      const origVerify = jwt.verifyAsync.bind(jwt);
      jest.spyOn(jwt, 'verifyAsync').mockImplementationOnce(async (...args: any[]) => {
        const verified = await (origVerify as any)(...args);
        await service.setUserRole(SA_1_ID, USER_1_ID, Role.ADMIN);
        return verified;
      });

      await expect(authService.refresh(signedRefresh)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(prisma.__spies.refreshTokenCreate).not.toHaveBeenCalled();
      expect(prisma.__state.getUser(USER_1_ID)?.role).toBe(Role.ADMIN);
    });
  });
});

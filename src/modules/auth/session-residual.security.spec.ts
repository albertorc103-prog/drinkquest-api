import {
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Role } from '@prisma/client';
import { AuthForbiddenException } from './exceptions/auth-forbidden.exception';
import { PermissionsGuard } from './guards/permissions.guard';
import { AuthPermission } from './permissions/auth-permission.enum';
import { AuthService } from './auth.service';
import { JwtStrategy } from './strategies/jwt.strategy';

describe('SEC-7A-19 residual session security (D.6)', () => {
  describe('JwtStrategy', () => {
    function makeStrategy(opts?: {
      refresh?: unknown;
      user?: unknown;
      pgDown?: boolean;
      sessionRevoked?: boolean;
      /** Si true, findFirst de refresh devuelve null (familia muerta). */
      noActiveRefresh?: boolean;
    }) {
      const prisma = {
        refreshToken: {
          findFirst: jest.fn(async () => {
            if (opts?.pgDown) throw new Error('postgres down');
            if (opts?.noActiveRefresh) return null;
            return opts?.refresh ?? { id: 'rt-1' };
          }),
        },
        user: {
          findFirst: jest.fn(async () => {
            if (opts?.pgDown) throw new Error('postgres down');
            return (
              opts?.user ?? {
                id: 'u1',
                email: 'u@dq.app',
                role: Role.USER,
                securityVersion: 1,
              }
            );
          }),
        },
      };
      const accessRevocation = {
        isRevoked: jest.fn().mockResolvedValue(false),
        isSessionRevoked: jest.fn().mockResolvedValue(opts?.sessionRevoked === true),
      };
      const strategy = new JwtStrategy(
        { getOrThrow: () => 'secret' } as any,
        prisma as any,
        accessRevocation as any,
      );
      return { strategy, prisma, accessRevocation };
    }

    it('no reinyecta claims comerciales del JWT en el request user', async () => {
      const { strategy } = makeStrategy({
        user: {
          id: 'u1',
          email: 'u@dq.app',
          role: Role.BAR,
          securityVersion: 1,
        },
      });
      const user = await strategy.validate({
        sub: 'u1',
        email: 'stale@jwt',
        role: Role.USER,
        sv: 1,
        fid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        barId: 'stale-bar',
        subscriptionPlan: 'LEGEND',
        promoEnabled: true,
        qrEnabled: true,
      } as any);
      expect(user.role).toBe(Role.BAR);
      expect(user.email).toBe('u@dq.app');
      expect((user as any).barId).toBeUndefined();
      expect((user as any).subscriptionPlan).toBeUndefined();
      expect((user as any).promoEnabled).toBeUndefined();
      expect((user as any).qrEnabled).toBeUndefined();
      expect(user.fid).toBe('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    });

    it('access con fid + familia revocada (Redis) → 401', async () => {
      const { strategy } = makeStrategy({ sessionRevoked: true });
      await expect(
        strategy.validate({
          sub: 'u1',
          email: 'u@dq.app',
          role: Role.USER,
          sv: 1,
          fid: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        } as any),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('PostgreSQL indisponible → fail-closed 503 (no 401/logout)', async () => {
      const { strategy } = makeStrategy({ pgDown: true });
      await expect(
        strategy.validate({
          sub: 'u1',
          email: 'u@dq.app',
          role: Role.USER,
          sv: 1,
          fid: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        } as any),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('access legacy sin fid sigue aceptándose por sv (política de transición)', async () => {
      const { strategy, prisma } = makeStrategy();
      await expect(
        strategy.validate({
          sub: 'u1',
          email: 'u@dq.app',
          role: Role.USER,
          sv: 1,
        } as any),
      ).resolves.toMatchObject({ sub: 'u1', role: Role.USER });
      expect(prisma.refreshToken.findFirst).not.toHaveBeenCalled();
    });

    it('familia sin refresh activo → 401 (no 503)', async () => {
      const { strategy } = makeStrategy({ noActiveRefresh: true });
      await expect(
        strategy.validate({
          sub: 'u1',
          email: 'u@dq.app',
          role: Role.USER,
          sv: 1,
          fid: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        } as any),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });
  });

  describe('códigos HTTP de auth (401 / 403 / 503)', () => {
    it('PermissionsGuard: autenticado sin permiso → 403 AUTH_FORBIDDEN', () => {
      const reflector = {
        getAllAndOverride: () => [AuthPermission.MANAGE_BARS],
      };
      const guard = new PermissionsGuard(reflector as any);
      const ctx = {
        getHandler: () => ({}),
        getClass: () => ({}),
        switchToHttp: () => ({
          getRequest: () => ({
            user: { sub: 'u1', role: Role.USER, permissions: [] },
          }),
        }),
      };
      expect(() => guard.canActivate(ctx as any)).toThrow(AuthForbiddenException);
    });
  });

  describe('AuthService.getMe', () => {
    function makeAuthForMe(liveBar: Record<string, unknown>) {
      const users = {
        getProfile: jest.fn(async () => ({
          id: 'u1',
          displayName: 'Bar Owner',
          username: 'barowner',
          avatarUrl: null,
          bio: null,
          city: null,
          totalXp: 0,
          level: 1,
          createdAt: new Date(),
        })),
      };
      const jwtBarClaims = {
        buildForUser: jest.fn(async () => liveBar),
      };
      // prisma, jwt, config, mail, subscriptions, jwtBarClaims, users, realtime
      const service = new AuthService(
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        jwtBarClaims as any,
        users as any,
        {} as any,
      );
      return { service, jwtBarClaims };
    }

    it('refleja barId comercial vigente desde BD, no el claim JWT stale', async () => {
      const { service, jwtBarClaims } = makeAuthForMe({ barId: 'live-bar-id' });
      const me = await service.getMe({
        sub: 'u1',
        email: 'bar@dq.app',
        role: Role.BAR,
        sv: 1,
        barId: 'stale-from-jwt',
      } as any);

      expect(me.barId).toBe('live-bar-id');
      expect(jwtBarClaims.buildForUser).toHaveBeenCalledWith('u1', Role.BAR);
    });

    it('omite barId si el local ya no está vigente (cancelación/cierre)', async () => {
      const { service } = makeAuthForMe({});
      const me = await service.getMe({
        sub: 'u1',
        email: 'bar@dq.app',
        role: Role.BAR,
        sv: 1,
        barId: 'deleted-bar',
      } as any);

      expect(me.barId).toBeUndefined();
    });
  });
});

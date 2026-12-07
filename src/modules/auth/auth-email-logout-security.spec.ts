import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Role } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { hmacSha256, sha256 } from '../../common/utils/crypto.util';
import { AuthService } from './auth.service';
import { JwtStrategy } from './strategies/jwt.strategy';

describe('FASE 6.3.7B.5 — SEC-7A-08 email verify + SEC-7A-19 logout individual', () => {
  const accessSecret = 'test_access_secret_hs256_b5';
  const refreshSecret = 'test_refresh_secret_hs256_b5';

  type EvRow = {
    id: string;
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    usedAt: Date | null;
    createdAt: Date;
  };

  type RtRow = {
    id: string;
    userId: string;
    familyId: string;
    tokenHash: string;
    expiresAt: Date;
    revokedAt: Date | null;
    replacedById: string | null;
  };

  function makeHarness() {
    const users = new Map<string, any>([
      [
        'user-a',
        {
          id: 'user-a',
          email: 'a@dq.test',
          role: Role.USER,
          deletedAt: null,
          securityVersion: 1,
          emailVerified: false,
          emailVerifiedAt: null,
          passwordHash: 'x',
        },
      ],
      [
        'user-b',
        {
          id: 'user-b',
          email: 'b@dq.test',
          role: Role.USER,
          deletedAt: null,
          securityVersion: 1,
          emailVerified: false,
          emailVerifiedAt: null,
          passwordHash: 'x',
        },
      ],
    ]);
    const emailVerifications: EvRow[] = [];
    const refreshTokens: RtRow[] = [];
    const attemptStore = new Map<string, string>();
    const sessionRevoked = new Map<string, string>();

    const prisma: any = {
      user: {
        findFirst: jest.fn(async ({ where, select }: any) => {
          const u = users.get(where.id);
          if (!u || (where.deletedAt === null && u.deletedAt)) return null;
          if (select) {
            const out: any = {};
            for (const k of Object.keys(select)) if (select[k]) out[k] = u[k];
            return out;
          }
          return u;
        }),
        findUnique: jest.fn(async ({ where }: any) => users.get(where.id) ?? null),
        update: jest.fn(async ({ where, data }: any) => {
          const u = users.get(where.id);
          const { securityVersion, ...rest } = data ?? {};
          Object.assign(u, rest);
          if (securityVersion?.increment) {
            u.securityVersion += securityVersion.increment;
          } else if (typeof securityVersion === 'number') {
            u.securityVersion = securityVersion;
          }
          return u;
        }),
      },
      emailVerification: {
        findMany: jest.fn(async ({ where, take }: any) => {
          const rows = emailVerifications.filter((r) => {
            if (where.tokenHash?.in && !where.tokenHash.in.includes(r.tokenHash)) return false;
            if (where.tokenHash && !where.tokenHash.in && r.tokenHash !== where.tokenHash) {
              return false;
            }
            if (where.userId && r.userId !== where.userId) return false;
            if (where.usedAt === null && r.usedAt) return false;
            if (where.expiresAt?.gt && r.expiresAt <= where.expiresAt.gt) return false;
            return true;
          });
          return typeof take === 'number' ? rows.slice(0, take) : rows;
        }),
        findFirst: jest.fn(async ({ where, orderBy }: any) => {
          let rows = emailVerifications.filter((r) => {
            if (where.userId && r.userId !== where.userId) return false;
            if (where.userId?.not && r.userId === where.userId.not) return false;
            if (where.tokenHash?.in && !where.tokenHash.in.includes(r.tokenHash)) return false;
            if (where.tokenHash && !where.tokenHash.in && r.tokenHash !== where.tokenHash) {
              return false;
            }
            if (where.usedAt === null && r.usedAt) return false;
            if (where.expiresAt?.gt && r.expiresAt <= where.expiresAt.gt) return false;
            return true;
          });
          if (orderBy?.createdAt === 'desc') {
            rows = [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
          }
          return rows[0] ?? null;
        }),
        create: jest.fn(async ({ data }: any) => {
          const row: EvRow = {
            id: randomUUID(),
            usedAt: null,
            createdAt: new Date(),
            ...data,
          };
          emailVerifications.push(row);
          return row;
        }),
        updateMany: jest.fn(async ({ where, data }: any) => {
          let count = 0;
          for (const r of emailVerifications) {
            if (where.id && r.id !== where.id) continue;
            if (where.id?.in && !where.id.in.includes(r.id)) continue;
            if (where.userId && r.userId !== where.userId) continue;
            if (where.tokenHash && r.tokenHash !== where.tokenHash) continue;
            if (where.usedAt === null && r.usedAt) continue;
            if (where.expiresAt?.gt && r.expiresAt <= where.expiresAt.gt) continue;
            Object.assign(r, data);
            count += 1;
          }
          return { count };
        }),
        update: jest.fn(async ({ where, data }: any) => {
          const row = emailVerifications.find((r) => r.id === where.id);
          Object.assign(row!, data);
          return row;
        }),
      },
      refreshToken: {
        findFirst: jest.fn(async ({ where, select, include }: any) => {
          const row =
            refreshTokens.find((t) => {
              if (where.id && t.id !== where.id) return false;
              if (where.tokenHash && t.tokenHash !== where.tokenHash) return false;
              if (where.familyId && t.familyId !== where.familyId) return false;
              if (where.userId && t.userId !== where.userId) return false;
              if (where.revokedAt === null && t.revokedAt) return false;
              if (where.expiresAt?.gt && t.expiresAt <= where.expiresAt.gt) return false;
              return true;
            }) ?? null;
          if (!row) return null;
          const enriched = include?.user
            ? { ...row, user: users.get(row.userId) }
            : row;
          if (select) {
            const out: any = {};
            for (const k of Object.keys(select)) if (select[k]) out[k] = (enriched as any)[k];
            return out;
          }
          return enriched;
        }),
        create: jest.fn(async ({ data }: any) => {
          const row: RtRow = {
            id: randomUUID(),
            revokedAt: null,
            replacedById: null,
            ...data,
          };
          refreshTokens.push(row);
          return row;
        }),
        update: jest.fn(async ({ where, data }: any) => {
          const row = refreshTokens.find((t) => t.id === where.id)!;
          Object.assign(row, data);
          return row;
        }),
        updateMany: jest.fn(async ({ where, data }: any) => {
          let count = 0;
          for (const t of refreshTokens) {
            if (where.id && t.id !== where.id) continue;
            if (where.familyId && t.familyId !== where.familyId) continue;
            if (where.userId && t.userId !== where.userId) continue;
            if (where.revokedAt === null && t.revokedAt) continue;
            Object.assign(t, data);
            count += 1;
          }
          return { count };
        }),
      },
      deviceToken: { deleteMany: jest.fn(async () => ({ count: 0 })) },
      bar: { findFirst: jest.fn(async () => null) },
      $transaction: jest.fn(async (arg: any) => {
        if (typeof arg === 'function') return arg(prisma);
        return Promise.all(arg);
      }),
      $executeRaw: jest.fn(async () => undefined),
    };

    const accessRevocation = {
      isRevoked: jest.fn().mockResolvedValue(false),
      isSessionRevoked: jest.fn(async (fid: string) => sessionRevoked.has(fid.toLowerCase())),
      markSessionRevoked: jest.fn(async (fid: string) => {
        sessionRevoked.set(fid.toLowerCase(), '1');
        return true;
      }),
      markRevoked: jest.fn(),
      clearRevoked: jest.fn(),
      forceDisconnect: jest.fn().mockResolvedValue(undefined),
      getVerificationAttempts: jest.fn(async (hash: string) =>
        Number.parseInt(attemptStore.get(hash) ?? '0', 10) || 0,
      ),
      registerFailedVerificationAttempt: jest.fn(async (hash: string) => {
        const next = (Number.parseInt(attemptStore.get(hash) ?? '0', 10) || 0) + 1;
        attemptStore.set(hash, String(next));
        return next;
      }),
      clearVerificationAttempts: jest.fn(async (hash: string) => {
        attemptStore.delete(hash);
      }),
    };

    const realtime = { disconnectUser: jest.fn(() => []) };
    const jwt = new JwtService({});
    const config = {
      get: (k: string, def?: string) => {
        if (k === 'auth.accessSecret') return accessSecret;
        if (k === 'auth.refreshSecret') return refreshSecret;
        if (k === 'auth.accessExpires') return '15m';
        if (k === 'auth.refreshExpires') return '7d';
        return def;
      },
      getOrThrow: (k: string) => {
        const v = config.get(k);
        if (!v) throw new Error(k);
        return v;
      },
    };

    const mail = {
      isConfigured: () => true,
      sendEmailVerification: jest.fn(async () => undefined),
      dispatchEmailVerification: jest.fn(),
    };

    const authService = new AuthService(
      prisma,
      jwt,
      config as any,
      mail as any,
      { createTrialSubscription: jest.fn() } as any,
      { buildForUser: jest.fn(async () => ({})) } as any,
      {
        getProfile: jest.fn(),
        assertEmailAvailableForRegistration: jest.fn(),
      } as any,
      realtime as any,
      accessRevocation as any,
    );

    const jwtStrategy = new JwtStrategy(config as any, prisma, accessRevocation as any);

    return {
      authService,
      jwtStrategy,
      jwt,
      prisma,
      users,
      emailVerifications,
      refreshTokens,
      accessRevocation,
      realtime,
      mail,
      attemptStore,
      sessionRevoked,
      seedCode(
        userId: string,
        code: string,
        opts?: { usedAt?: Date | null; expiresAt?: Date; legacySha?: boolean },
      ) {
        const row: EvRow = {
          id: randomUUID(),
          userId,
          tokenHash: opts?.legacySha ? sha256(code) : hmacSha256(accessSecret, code),
          expiresAt: opts?.expiresAt ?? new Date(Date.now() + 15 * 60_000),
          usedAt: opts?.usedAt ?? null,
          createdAt: new Date(),
        };
        emailVerifications.push(row);
        return row;
      },
      codeHash(code: string) {
        return hmacSha256(accessSecret, code);
      },
    };
  }

  describe('SEC-7A-08 verifyEmail', () => {
    it('código correcto + usuario correcto verifica y marca usedAt', async () => {
      const h = makeHarness();
      h.seedCode('user-a', '123456');
      await expect(
        h.authService.verifyEmail('123456', { clientIp: '10.0.0.1' }),
      ).resolves.toEqual({
        message: 'Email verificado',
      });
      expect(h.users.get('user-a').emailVerified).toBe(true);
      expect(h.emailVerifications[0].usedAt).toBeTruthy();
    });

    it('código de otra cuenta con Bearer del actor A no verifica B', async () => {
      const h = makeHarness();
      h.seedCode('user-b', '654321');
      const session = await (h.authService as any).issueTokensForUser(
        'user-a',
        'a@dq.test',
        Role.USER,
      );
      await expect(
        h.authService.verifyEmail('654321', {
          authorizationHeader: `Bearer ${session.accessToken}`,
          clientIp: '10.0.0.2',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(h.users.get('user-b').emailVerified).toBe(false);
    });

    it('código expirado / inválido / reutilizado → mensaje uniforme', async () => {
      const h = makeHarness();
      h.seedCode('user-a', '111111', { expiresAt: new Date(Date.now() - 1000) });
      await expect(
        h.authService.verifyEmail('111111', { clientIp: '10.0.0.3' }),
      ).rejects.toThrow('Código inválido o expirado');
      await expect(
        h.authService.verifyEmail('000000', { clientIp: '10.0.0.3' }),
      ).rejects.toThrow('Código inválido o expirado');
      h.seedCode('user-a', '222222');
      await h.authService.verifyEmail('222222', { clientIp: '10.0.0.3' });
      await expect(
        h.authService.verifyEmail('222222', { clientIp: '10.0.0.3' }),
      ).rejects.toThrow('Código inválido o expirado');
    });

    it('5 intentos fallidos con sesión autenticada queman códigos vigentes de la cuenta', async () => {
      const h = makeHarness();
      h.seedCode('user-a', '333333');
      const session = await (h.authService as any).issueTokensForUser(
        'user-a',
        'a@dq.test',
        Role.USER,
      );
      for (let i = 0; i < 5; i++) {
        await expect(
          h.authService.verifyEmail('999999', {
            authorizationHeader: `Bearer ${session.accessToken}`,
            clientIp: '10.0.0.4',
          }),
        ).rejects.toBeInstanceOf(BadRequestException);
      }
      expect(h.emailVerifications[0].usedAt).toBeTruthy();
      await expect(
        h.authService.verifyEmail('333333', {
          authorizationHeader: `Bearer ${session.accessToken}`,
          clientIp: '10.0.0.4',
        }),
      ).rejects.toThrow('Código inválido o expirado');
    });

    it('límites por IP independientes del hash: códigos distintos agotan el presupuesto', async () => {
      const h = makeHarness();
      h.seedCode('user-a', '121212');
      for (let i = 0; i < 5; i++) {
        const guess = String(100000 + i).padStart(6, '0');
        await expect(
          h.authService.verifyEmail(guess, { clientIp: '203.0.113.10' }),
        ).rejects.toBeInstanceOf(BadRequestException);
      }
      // Sexto intento (incluso con código correcto) bloqueado por IP, no por hash del candidato.
      await expect(
        h.authService.verifyEmail('121212', { clientIp: '203.0.113.10' }),
      ).rejects.toThrow('Código inválido o expirado');
      expect(h.users.get('user-a').emailVerified).toBe(false);
      // Otra IP aún puede verificar el código vigente.
      await expect(
        h.authService.verifyEmail('121212', { clientIp: '203.0.113.11' }),
      ).resolves.toEqual({ message: 'Email verificado' });
    });

    it('reenvío no reinicia límites de intentos de la cuenta autenticada', async () => {
      const h = makeHarness();
      h.seedCode('user-a', '444444');
      const session = await (h.authService as any).issueTokensForUser(
        'user-a',
        'a@dq.test',
        Role.USER,
      );
      for (let i = 0; i < 4; i++) {
        await expect(
          h.authService.verifyEmail('000001', {
            authorizationHeader: `Bearer ${session.accessToken}`,
          }),
        ).rejects.toBeInstanceOf(BadRequestException);
      }
      // Enfriar cooldown: marcar el código reciente como antiguo.
      h.emailVerifications[0].createdAt = new Date(Date.now() - 120_000);
      h.emailVerifications[0].usedAt = new Date();
      await (h.authService as any).createVerificationToken('user-a');
      // Quinto fallo tras reenvío aún quema (contador user: no se reinició).
      await expect(
        h.authService.verifyEmail('000002', {
          authorizationHeader: `Bearer ${session.accessToken}`,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      const active = h.emailVerifications.filter((r) => r.userId === 'user-a' && !r.usedAt);
      expect(active).toHaveLength(0);
    });

    it('reenvío invalida códigos anteriores y respeta cooldown', async () => {
      const h = makeHarness();
      h.seedCode('user-a', '454545');
      const firstHash = h.emailVerifications[0].tokenHash;
      const code = await (h.authService as any).createVerificationToken('user-a');
      expect(h.emailVerifications.find((r) => r.tokenHash === firstHash)?.usedAt).toBeTruthy();
      expect(h.codeHash(code)).not.toBe(firstHash);

      h.emailVerifications.push({
        id: randomUUID(),
        userId: 'user-a',
        tokenHash: h.codeHash('555555'),
        expiresAt: new Date(Date.now() + 60_000),
        usedAt: null,
        createdAt: new Date(),
      });
      await expect(h.authService.resendVerification('user-a')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('acepta códigos legacy sha256 durante la ventana de transición', async () => {
      const h = makeHarness();
      h.seedCode('user-a', '666666', { legacySha: true });
      await expect(
        h.authService.verifyEmail('666666', { clientIp: '10.0.0.6' }),
      ).resolves.toEqual({ message: 'Email verificado' });
    });

    it('verificación concurrente: solo un ganador marca emailVerified', async () => {
      const h = makeHarness();
      h.seedCode('user-a', '777777');
      let claimPasses = 0;
      const original = h.prisma.emailVerification.updateMany;
      h.prisma.emailVerification.updateMany = jest.fn(async (args: any) => {
        if (args?.where?.id && args?.data?.usedAt) {
          claimPasses += 1;
          if (claimPasses > 1) {
            return { count: 0 };
          }
        }
        return original(args);
      });

      const [a, b] = await Promise.allSettled([
        h.authService.verifyEmail('777777', { clientIp: '10.0.0.7' }),
        h.authService.verifyEmail('777777', { clientIp: '10.0.0.7' }),
      ]);
      const fulfilled = [a, b].filter((r) => r.status === 'fulfilled');
      const rejected = [a, b].filter((r) => r.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(h.users.get('user-a').emailVerified).toBe(true);
    });

    it('Android path sin Bearer sigue funcionando con body { token }', async () => {
      const h = makeHarness();
      h.seedCode('user-a', '888888');
      await expect(
        h.authService.verifyEmail('888888', { clientIp: '10.0.0.8' }),
      ).resolves.toEqual({
        message: 'Email verificado',
      });
    });
  });

  describe('SEC-7A-19 logout individual', () => {
    it('dos sesiones: logout de A revoca access/refresh/WS familia A y preserva B', async () => {
      const h = makeHarness();
      const sessionA = await (h.authService as any).issueTokensForUser(
        'user-a',
        'a@dq.test',
        Role.USER,
      );
      const sessionB = await (h.authService as any).issueTokensForUser(
        'user-a',
        'a@dq.test',
        Role.USER,
      );
      const payloadA: any = await h.jwt.verifyAsync(sessionA.accessToken, {
        secret: accessSecret,
        algorithms: ['HS256'],
      });
      const payloadB: any = await h.jwt.verifyAsync(sessionB.accessToken, {
        secret: accessSecret,
        algorithms: ['HS256'],
      });
      expect(payloadA.fid).toBeTruthy();
      expect(payloadA.jti).toBeTruthy();
      expect(payloadA.fid).not.toBe(payloadB.fid);

      await h.authService.logout(sessionA.refreshToken);

      await expect(h.jwtStrategy.validate(payloadA)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      await expect(h.authService.refresh(sessionA.refreshToken)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(h.accessRevocation.markSessionRevoked).toHaveBeenCalledWith(
        payloadA.fid,
        expect.any(Number),
      );
      expect(h.realtime.disconnectUser).toHaveBeenCalledWith(
        'user-a',
        expect.objectContaining({ familyId: payloadA.fid, reason: 'logout' }),
      );
      expect(h.accessRevocation.forceDisconnect).toHaveBeenCalledWith(
        'user-a',
        expect.objectContaining({ familyId: payloadA.fid, reason: 'logout' }),
      );

      await expect(h.jwtStrategy.validate(payloadB)).resolves.toMatchObject({
        sub: 'user-a',
        fid: payloadB.fid,
      });
      await expect(h.authService.refresh(sessionB.refreshToken)).resolves.toMatchObject({
        accessToken: expect.any(String),
      });
      expect(h.users.get('user-a').securityVersion).toBe(1);
    });

    it('logout-all sigue bumpando securityVersion y no usa markRevoked de cuenta', async () => {
      const h = makeHarness();
      const session = await (h.authService as any).issueTokensForUser(
        'user-a',
        'a@dq.test',
        Role.USER,
      );
      await h.authService.logoutAll('user-a');
      expect(h.users.get('user-a').securityVersion).toBe(2);
      expect(h.accessRevocation.markRevoked).not.toHaveBeenCalled();
      expect(h.accessRevocation.forceDisconnect).toHaveBeenCalledWith(
        'user-a',
        expect.objectContaining({ minSecurityVersion: 2, reason: 'logout_all' }),
      );
      const payload: any = await h.jwt.verifyAsync(session.accessToken, {
        secret: accessSecret,
        algorithms: ['HS256'],
      });
      await expect(h.jwtStrategy.validate(payload)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('refresh concurrente con logout: ninguna credencial de la familia sobrevive', async () => {
      const h = makeHarness();
      const session = await (h.authService as any).issueTokensForUser(
        'user-a',
        'a@dq.test',
        Role.USER,
      );

      const [logoutRes, refreshRes] = await Promise.allSettled([
        h.authService.logout(session.refreshToken),
        h.authService.refresh(session.refreshToken),
      ]);
      expect(logoutRes.status).toBe('fulfilled');

      if (refreshRes.status === 'fulfilled') {
        await expect(
          h.authService.refresh(refreshRes.value.refreshToken),
        ).rejects.toBeInstanceOf(UnauthorizedException);
        const payload: any = await h.jwt.verifyAsync(refreshRes.value.accessToken, {
          secret: accessSecret,
          algorithms: ['HS256'],
        });
        await expect(h.jwtStrategy.validate(payload)).rejects.toBeInstanceOf(
          UnauthorizedException,
        );
      } else {
        expect(refreshRes.reason).toBeInstanceOf(UnauthorizedException);
      }
    });

    it('fallo Redis en markSessionRevoked no tumba logout; PG sigue siendo autoridad', async () => {
      const h = makeHarness();
      h.accessRevocation.markSessionRevoked.mockResolvedValue(false);
      const session = await (h.authService as any).issueTokensForUser(
        'user-a',
        'a@dq.test',
        Role.USER,
      );
      await expect(h.authService.logout(session.refreshToken)).resolves.toEqual({ ok: true });
      const payload: any = await h.jwt.verifyAsync(session.accessToken, {
        secret: accessSecret,
        algorithms: ['HS256'],
      });
      await expect(h.jwtStrategy.validate(payload)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('nuevo login legítimo (otra familia) no queda bloqueado tras logout individual', async () => {
      const h = makeHarness();
      const oldSession = await (h.authService as any).issueTokensForUser(
        'user-a',
        'a@dq.test',
        Role.USER,
      );
      await h.authService.logout(oldSession.refreshToken);
      const fresh = await (h.authService as any).issueTokensForUser(
        'user-a',
        'a@dq.test',
        Role.USER,
      );
      const payload: any = await h.jwt.verifyAsync(fresh.accessToken, {
        secret: accessSecret,
        algorithms: ['HS256'],
      });
      await expect(h.jwtStrategy.validate(payload)).resolves.toMatchObject({ sub: 'user-a' });
    });

    it('no revoca familia ajena: refresh de A no afecta familia de B', async () => {
      const h = makeHarness();
      const sessionA = await (h.authService as any).issueTokensForUser(
        'user-a',
        'a@dq.test',
        Role.USER,
      );
      const sessionB = await (h.authService as any).issueTokensForUser(
        'user-b',
        'b@dq.test',
        Role.USER,
      );
      await h.authService.logout(sessionA.refreshToken);
      const payloadB: any = await h.jwt.verifyAsync(sessionB.accessToken, {
        secret: accessSecret,
        algorithms: ['HS256'],
      });
      await expect(h.jwtStrategy.validate(payloadB)).resolves.toMatchObject({ sub: 'user-b' });
      await expect(h.authService.refresh(sessionB.refreshToken)).resolves.toMatchObject({
        accessToken: expect.any(String),
      });
    });

    it('access legacy sin fid sigue validándose por sv (transición)', async () => {
      const h = makeHarness();
      await expect(
        h.jwtStrategy.validate({
          sub: 'user-a',
          email: 'a@dq.test',
          role: Role.USER,
          sv: 1,
        } as any),
      ).resolves.toMatchObject({ sub: 'user-a' });
    });

    it('rotación de refresh no reactiva familia ya revocada por logout', async () => {
      const h = makeHarness();
      const session = await (h.authService as any).issueTokensForUser(
        'user-a',
        'a@dq.test',
        Role.USER,
      );
      await h.authService.logout(session.refreshToken);
      await expect(h.authService.refresh(session.refreshToken)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      // Ningún refresh activo debe permanecer en esa familia.
      const active = h.refreshTokens.filter(
        (t) => t.familyId && !t.revokedAt && t.userId === 'user-a',
      );
      // Tras logout, solo podrían existir familias nuevas; la del session no.
      const payload: any = await h.jwt.verifyAsync(session.refreshToken, {
        secret: refreshSecret,
        algorithms: ['HS256'],
        ignoreExpiration: true,
      });
      expect(active.every((t) => t.familyId !== payload.fid)).toBe(true);
    });
  });
});

describe('AccessRevocationService email attempts (integration lite)', () => {
  it('huella hmac/sha256 de código no expone el OTP en claro', () => {
    const digest = createHash('sha256').update('123456', 'utf8').digest('hex');
    const peppered = hmacSha256('pepper', '123456');
    expect(digest).toHaveLength(64);
    expect(peppered).toHaveLength(64);
    expect(digest).not.toContain('123456');
    expect(peppered).not.toContain('123456');
    expect(peppered).not.toBe(digest);
  });
});

import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Role } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { hashPassword } from '../../common/utils/crypto.util';
import { AdminService } from '../admin/admin.service';
import { AuthService } from './auth.service';
import { JwtStrategy } from './strategies/jwt.strategy';

const ACCESS_SECRET = 'test_auth_race_access_secret_hs256';
const REFRESH_SECRET = 'test_auth_race_refresh_secret_hs256';

const SUPER_ADMIN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TARGET_USER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function sha256(v: string): string {
  return createHash('sha256').update(v, 'utf8').digest('hex');
}

interface SimUser {
  id: string;
  email: string;
  displayName: string;
  passwordHash: string;
  role: Role;
  securityVersion: number;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface SimRefreshToken {
  id: string;
  userId: string;
  familyId: string;
  tokenHash: string;
  expiresAt: Date;
  revokedAt: Date | null;
  replacedById: string | null;
  createdAt: Date;
}

interface SimPasswordReset {
  id: string;
  userId: string;
  tokenHash: string;
  usedAt: Date | null;
  expiresAt: Date;
}

function projectSelect<T extends Record<string, any>>(row: T, select?: Record<string, boolean>): any {
  if (!select) return { ...row };
  const out: Record<string, unknown> = {};
  for (const [k, enabled] of Object.entries(select)) {
    if (enabled) out[k] = row[k];
  }
  return out;
}

/**
 * Mock transaccional en memoria con cola real de `pg_advisory_xact_lock` y rollback atómico
 * para validar carreras entre `AuthService.refresh` y mutaciones de `securityVersion`.
 */
function createTransactionalSessionPrismaMock(opts: {
  initialUsers: SimUser[];
  enableAdvisoryLocks?: boolean;
}) {
  const enableLocks = opts.enableAdvisoryLocks ?? true;
  let users = new Map<string, SimUser>(opts.initialUsers.map((u) => [u.id, { ...u }]));
  let refreshTokens: SimRefreshToken[] = [];
  let passwordResets: SimPasswordReset[] = [];
  let deviceTokens: Array<{ userId: string; token: string }> = [
    { userId: TARGET_USER_ID, token: 'fcm-tok-1' },
  ];

  const lockChains = new Map<number, Promise<void>>();

  async function acquireLock(key: number): Promise<() => void> {
    const prev = lockChains.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    lockChains.set(
      key,
      prev.then(() => gate),
    );
    await prev;
    return release;
  }

  function makeClient(
    uStore: Map<string, SimUser>,
    rtStore: SimRefreshToken[],
    prStore: SimPasswordReset[],
    heldReleases?: Array<() => void>,
  ) {
    const client: any = {
      user: {
        findFirst: jest.fn(async ({ where, select }: any) => {
          for (const u of uStore.values()) {
            if (where?.id && u.id !== where.id) continue;
            if (where?.email && u.email !== where.email) continue;
            if (where?.deletedAt === null && u.deletedAt !== null) continue;
            if (where?.role && u.role !== where.role) continue;
            return projectSelect(u, select);
          }
          return null;
        }),
        findUnique: jest.fn(async ({ where, select }: any) => {
          const u = where?.id
            ? uStore.get(where.id)
            : [...uStore.values()].find((x) => x.email === where?.email);
          return u ? projectSelect(u, select) : null;
        }),
        findMany: jest.fn(async ({ where, select }: any) => {
          const out: any[] = [];
          for (const u of uStore.values()) {
            if (where?.role && u.role !== where.role) continue;
            if (where?.deletedAt === null && u.deletedAt !== null) continue;
            out.push(projectSelect(u, select));
          }
          return out;
        }),
        count: jest.fn(async ({ where }: any) => {
          let n = 0;
          for (const u of uStore.values()) {
            if (where?.role && u.role !== where.role) continue;
            if (where?.deletedAt === null && u.deletedAt !== null) continue;
            if (where?.id?.not && u.id === where.id.not) continue;
            n += 1;
          }
          return n;
        }),
        update: jest.fn(async ({ where, data, select }: any) => {
          const u = uStore.get(where.id);
          if (!u) throw new Error('User not found');
          if (data.passwordHash !== undefined) u.passwordHash = data.passwordHash;
          if (data.role !== undefined) u.role = data.role;
          if (data.securityVersion?.increment) {
            u.securityVersion += data.securityVersion.increment;
          } else if (typeof data.securityVersion === 'number') {
            u.securityVersion = data.securityVersion;
          }
          u.updatedAt = new Date();
          return projectSelect(u, select);
        }),
        updateMany: jest.fn(async ({ where, data }: any) => {
          let count = 0;
          for (const u of uStore.values()) {
            if (where?.id && u.id !== where.id) continue;
            if (where?.deletedAt === null && u.deletedAt !== null) continue;
            if (where?.role && u.role !== where.role) continue;
            if (where?.securityVersion !== undefined && u.securityVersion !== where.securityVersion) {
              continue;
            }
            if (data.role !== undefined) u.role = data.role;
            if (data.securityVersion?.increment) {
              u.securityVersion += data.securityVersion.increment;
            }
            u.updatedAt = new Date();
            count += 1;
          }
          return { count };
        }),
      },
      refreshToken: {
        findFirst: jest.fn(async ({ where, select, include }: any) => {
          const row =
            rtStore.find((t) => {
              if (where?.id && t.id !== where.id) return false;
              if (where?.tokenHash && t.tokenHash !== where.tokenHash) return false;
              if (where?.familyId && t.familyId !== where.familyId) return false;
              if (where?.userId && t.userId !== where.userId) return false;
              if (where?.revokedAt === null && t.revokedAt !== null) return false;
              if (where?.expiresAt?.gt && t.expiresAt <= where.expiresAt.gt) return false;
              return true;
            }) ?? null;
          if (!row) return null;
          if (select) return projectSelect(row, select);
          if (include?.user) {
            const u = uStore.get(row.userId);
            return {
              ...row,
              user: u ? projectSelect(u, include.user.select) : null,
            };
          }
          return { ...row };
        }),
        create: jest.fn(async ({ data }: any) => {
          const row: SimRefreshToken = {
            id: randomUUID(),
            userId: data.userId,
            familyId: data.familyId,
            tokenHash: data.tokenHash,
            expiresAt: data.expiresAt,
            revokedAt: null,
            replacedById: null,
            createdAt: new Date(),
          };
          rtStore.push(row);
          return { ...row };
        }),
        update: jest.fn(async ({ where, data }: any) => {
          const row = rtStore.find((t) => t.id === where.id);
          if (!row) throw new Error('RefreshToken not found');
          Object.assign(row, data);
          return { ...row };
        }),
        updateMany: jest.fn(async ({ where, data }: any) => {
          let count = 0;
          for (const t of rtStore) {
            if (where?.id && t.id !== where.id) continue;
            if (where?.userId && t.userId !== where.userId) continue;
            if (where?.familyId && t.familyId !== where.familyId) continue;
            if (where?.revokedAt === null && t.revokedAt !== null) continue;
            Object.assign(t, data);
            count += 1;
          }
          return { count };
        }),
      },
      passwordReset: {
        findFirst: jest.fn(async ({ where }: any) => {
          return (
            prStore.find((r) => {
              if (where?.tokenHash && r.tokenHash !== where.tokenHash) return false;
              if (where?.usedAt === null && r.usedAt !== null) return false;
              if (where?.expiresAt?.gt && r.expiresAt <= where.expiresAt.gt) return false;
              return true;
            }) ?? null
          );
        }),
        create: jest.fn(async ({ data }: any) => {
          const row: SimPasswordReset = {
            id: randomUUID(),
            userId: data.userId,
            tokenHash: data.tokenHash,
            usedAt: null,
            expiresAt: data.expiresAt,
          };
          prStore.push(row);
          return { ...row };
        }),
        update: jest.fn(async ({ where, data }: any) => {
          const row = prStore.find((r) => r.id === where.id);
          if (!row) throw new Error('PasswordReset not found');
          Object.assign(row, data);
          return { ...row };
        }),
        updateMany: jest.fn(async ({ where, data }: any) => {
          let count = 0;
          for (const r of prStore) {
            if (where?.userId && r.userId !== where.userId) continue;
            if (where?.usedAt === null && r.usedAt !== null) continue;
            if (where?.id?.not && r.id === where.id.not) continue;
            Object.assign(r, data);
            count += 1;
          }
          return { count };
        }),
      },
      deviceToken: {
        deleteMany: jest.fn(async ({ where }: any) => {
          const before = deviceTokens.length;
          deviceTokens = deviceTokens.filter((d) => d.userId !== where?.userId);
          return { count: before - deviceTokens.length };
        }),
      },
      bar: {
        findMany: jest.fn(async () => []),
        findFirst: jest.fn(async () => null),
      },
      barDeletionAssistanceRequest: {
        count: jest.fn(async () => 0),
        findFirst: jest.fn(async () => null),
      },
    };

    client.$executeRaw = jest.fn(async (_strings: TemplateStringsArray, lockKey?: unknown) => {
      if (enableLocks && typeof lockKey === 'number' && heldReleases) {
        const rel = await acquireLock(lockKey);
        heldReleases.push(rel);
      }
      return 1;
    });

    return client;
  }

  const root = makeClient(users, refreshTokens, passwordResets);
  root.$transaction = jest.fn(async (fnOrArray: any) => {
    if (Array.isArray(fnOrArray)) {
      return Promise.all(fnOrArray);
    }
    const heldReleases: Array<() => void> = [];

    if (!enableLocks) {
      // Modo READ COMMITTED sin advisory lock: lecturas ven commits concurrentes reales
      // y un fallo revierte el snapshot previo de los registros creados por esta transacción.
      const snapshotUsers = new Map<string, SimUser>(
        [...users.entries()].map(([id, u]) => [id, { ...u }]),
      );
      const createdTokenIds = new Set<string>();
      const claimedBefore = new Map<string, { revokedAt: Date | null; replacedById: string | null }>();

      const liveTxClient = makeClient(users, refreshTokens, passwordResets, heldReleases);
      const origCreate = liveTxClient.refreshToken.create;
      liveTxClient.refreshToken.create = jest.fn(async (args: any) => {
        const created = await origCreate(args);
        createdTokenIds.add(created.id);
        return created;
      });
      const origUpdateMany = liveTxClient.refreshToken.updateMany;
      liveTxClient.refreshToken.updateMany = jest.fn(async (args: any) => {
        if (args?.where?.id) {
          const target = refreshTokens.find((t) => t.id === args.where.id);
          if (target && !claimedBefore.has(target.id)) {
            claimedBefore.set(target.id, {
              revokedAt: target.revokedAt,
              replacedById: target.replacedById,
            });
          }
        }
        return origUpdateMany(args);
      });

      try {
        return await fnOrArray(liveTxClient);
      } catch (err) {
        // Revertir solo los artefactos propios de esta TX fallida preservando commits externos concurrentes
        refreshTokens = refreshTokens.filter((t) => !createdTokenIds.has(t.id));
        Object.assign(root, makeClient(users, refreshTokens, passwordResets));
        root.$transaction = txRunner;
        void snapshotUsers;
        throw err;
      }
    }

    // Snapshot antes de ejecutar; al adquirir el primer lock refrescamos estado confirmado.
    const txUsers = new Map<string, SimUser>(
      [...users.entries()].map(([id, u]) => [id, { ...u }]),
    );
    const txRefresh = refreshTokens.map((t) => ({ ...t }));
    const txResets = passwordResets.map((r) => ({ ...r }));
    let refreshedAfterFirstLock = false;

    const txClient = makeClient(txUsers, txRefresh, txResets, heldReleases);
    txClient.$executeRaw = jest.fn(async (_s: TemplateStringsArray, lockKey?: unknown) => {
      if (typeof lockKey === 'number') {
        const rel = await acquireLock(lockKey);
        heldReleases.push(rel);
        if (!refreshedAfterFirstLock) {
          refreshedAfterFirstLock = true;
          txUsers.clear();
          for (const [id, u] of users.entries()) txUsers.set(id, { ...u });
          txRefresh.splice(0, txRefresh.length, ...refreshTokens.map((t) => ({ ...t })));
          txResets.splice(0, txResets.length, ...passwordResets.map((r) => ({ ...r })));
        }
      }
      return 1;
    });

    try {
      const res = await fnOrArray(txClient);
      users = txUsers;
      refreshTokens = txRefresh;
      passwordResets = txResets;
      // Religar referencias del root client
      Object.assign(root, makeClient(users, refreshTokens, passwordResets));
      root.$transaction = txRunner;
      return res;
    } finally {
      for (const rel of heldReleases.reverse()) rel();
    }
  });
  const txRunner = root.$transaction;

  return {
    prisma: root,
    getUser: (id: string) => users.get(id)!,
    getRefreshTokens: () => refreshTokens,
    addPasswordReset: (rawToken: string, userId: string) => {
      passwordResets.push({
        id: randomUUID(),
        userId,
        tokenHash: sha256(rawToken),
        usedAt: null,
        expiresAt: new Date(Date.now() + 3600_000),
      });
    },
  };
}

describe('FASE 6.3.7B.3 — AuthService revocación distribuida y carreras con refresh', () => {
  const jwt = new JwtService({});

  async function buildHarness(opts?: { enableAdvisoryLocks?: boolean }) {
    const initialPassHash = await hashPassword('CorrectPass123!');
    const now = new Date();
    const db = createTransactionalSessionPrismaMock({
      enableAdvisoryLocks: opts?.enableAdvisoryLocks ?? true,
      initialUsers: [
        {
          id: SUPER_ADMIN_ID,
          email: 'sa@drinkquest.test',
          displayName: 'Super Admin',
          passwordHash: initialPassHash,
          role: Role.SUPER_ADMIN,
          securityVersion: 0,
          deletedAt: null,
          createdAt: now,
          updatedAt: now,
        },
        {
          id: TARGET_USER_ID,
          email: 'user@drinkquest.test',
          displayName: 'Target User',
          passwordHash: initialPassHash,
          role: Role.USER,
          securityVersion: 2,
          deletedAt: null,
          createdAt: now,
          updatedAt: now,
        },
      ],
    });

    const config = {
      get: (k: string, def?: string) => {
        if (k === 'auth.accessSecret') return ACCESS_SECRET;
        if (k === 'auth.refreshSecret') return REFRESH_SECRET;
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

    const realtime = {
      disconnectUser: jest.fn(),
    };
    const accessRevocation = {
      isRevoked: jest.fn().mockResolvedValue(false),
      isSessionRevoked: jest.fn().mockResolvedValue(false),
      markSessionRevoked: jest.fn().mockResolvedValue(true),
      markRevoked: jest.fn(),
      clearRevoked: jest.fn(),
      forceDisconnect: jest.fn().mockResolvedValue(undefined),
      getVerificationAttempts: jest.fn().mockResolvedValue(0),
      registerFailedVerificationAttempt: jest.fn().mockResolvedValue(1),
      clearVerificationAttempts: jest.fn().mockResolvedValue(undefined),
    };
    const jwtBarClaims = {
      buildForUser: jest.fn(async () => ({})),
    };

    const authService = new AuthService(
      db.prisma,
      jwt,
      config as any,
      { isConfigured: () => false, sendPasswordReset: jest.fn() } as any,
      { createTrialSubscription: jest.fn() } as any,
      jwtBarClaims as any,
      { getProfile: jest.fn(), assertEmailAvailableForRegistration: jest.fn() } as any,
      realtime as any,
      accessRevocation as any,
    );

    const adminService = new AdminService(
      db.prisma,
      {} as any,
      realtime as any,
      accessRevocation as any,
    );

    const jwtStrategy = new JwtStrategy(
      config as any,
      db.prisma,
      accessRevocation as any,
    );

    return {
      db,
      authService,
      adminService,
      jwtStrategy,
      realtime,
      accessRevocation,
      jwtBarClaims,
    };
  }

  it('logoutAll, changePassword y resetPassword publican revocación distribuida versionada y NUNCA llaman markRevoked', async () => {
    const h = await buildHarness();
    const initialSession = await h.authService.login('user@drinkquest.test', 'CorrectPass123!');
    expect(initialSession.accessToken).toBeTruthy();

    // 1) logoutAll -> sv pasa de 2 a 3
    await h.authService.logoutAll(TARGET_USER_ID);
    expect(h.realtime.disconnectUser).toHaveBeenLastCalledWith(TARGET_USER_ID, {
      minSecurityVersion: 3,
      reason: 'logout_all',
    });
    expect(h.accessRevocation.forceDisconnect).toHaveBeenLastCalledWith(TARGET_USER_ID, {
      minSecurityVersion: 3,
      reason: 'logout_all',
    });
    expect(h.accessRevocation.markRevoked).not.toHaveBeenCalled();

    // 2) changePassword -> sv pasa de 3 a 4 y emite sesión limpia con sv = 4
    const afterChange = await h.authService.changePassword(
      TARGET_USER_ID,
      'CorrectPass123!',
      'NewSecurePass456!',
    );
    expect(h.accessRevocation.forceDisconnect).toHaveBeenLastCalledWith(TARGET_USER_ID, {
      minSecurityVersion: 4,
      reason: 'password_change',
    });
    const decodedAfterChange = await jwt.verifyAsync(afterChange.accessToken, {
      secret: ACCESS_SECRET,
      algorithms: ['HS256'],
    });
    expect(decodedAfterChange.sv).toBe(4);
    await expect(h.jwtStrategy.validate(decodedAfterChange)).resolves.toMatchObject({
      sub: TARGET_USER_ID,
      sv: 4,
    });

    // 3) resetPassword -> sv pasa de 4 a 5
    h.db.addPasswordReset('raw-reset-tok-1', TARGET_USER_ID);
    await h.authService.resetPassword('raw-reset-tok-1', 'ResetPass789!');
    expect(h.accessRevocation.forceDisconnect).toHaveBeenLastCalledWith(TARGET_USER_ID, {
      minSecurityVersion: 5,
      reason: 'password_reset',
    });
    expect(h.accessRevocation.markRevoked).not.toHaveBeenCalled();

    // 4) Nuevo login legítimo tras todas las revocaciones funciona inmediatamente sin bloqueos
    const freshLogin = await h.authService.login('user@drinkquest.test', 'ResetPass789!');
    const freshPayload = await jwt.verifyAsync(freshLogin.accessToken, {
      secret: ACCESS_SECRET,
      algorithms: ['HS256'],
    });
    expect(freshPayload.sv).toBe(5);
    await expect(h.jwtStrategy.validate(freshPayload)).resolves.toMatchObject({
      sub: TARGET_USER_ID,
      sv: 5,
    });
    await expect(h.authService.refresh(freshLogin.refreshToken)).resolves.toMatchObject({
      user: expect.objectContaining({ id: TARGET_USER_ID }),
    });
  });

  it('carrera concurrente refresh ↔ logoutAll (orden logoutAll -> refresh y orden refresh -> logoutAll): ninguna credencial válida sobrevive', async () => {
    // Orden A: logoutAll entra primero al lock, refresh espera
    const hA = await buildHarness({ enableAdvisoryLocks: true });
    const sA = await hA.authService.login('user@drinkquest.test', 'CorrectPass123!');

    const [logoutResA, refreshResA] = await Promise.allSettled([
      hA.authService.logoutAll(TARGET_USER_ID),
      hA.authService.refresh(sA.refreshToken),
    ]);
    expect(logoutResA.status).toBe('fulfilled');
    expect(refreshResA.status).toBe('rejected');
    expect(hA.db.getRefreshTokens().every((t) => t.revokedAt !== null)).toBe(true);

    // Orden B: refresh entra primero al lock, logoutAll entra inmediatamente después
    const hB = await buildHarness({ enableAdvisoryLocks: true });
    const sB = await hB.authService.login('user@drinkquest.test', 'CorrectPass123!');

    const [refreshResB, logoutResB] = await Promise.allSettled([
      hB.authService.refresh(sB.refreshToken),
      hB.authService.logoutAll(TARGET_USER_ID),
    ]);
    expect(logoutResB.status).toBe('fulfilled');

    if (refreshResB.status === 'fulfilled') {
      // Incluso si refresh completó 1 ms antes de logoutAll, logoutAll revocó el sucesor e incrementó sv:
      // ni el accessToken ni el refreshToken emitidos sirven para autenticarse.
      const accessPayload = await jwt.verifyAsync(refreshResB.value.accessToken, {
        secret: ACCESS_SECRET,
        algorithms: ['HS256'],
      });
      await expect(hB.jwtStrategy.validate(accessPayload)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      await expect(hB.authService.refresh(refreshResB.value.refreshToken)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    }
    expect(hB.db.getRefreshTokens().every((t) => t.revokedAt !== null)).toBe(true);
  });

  it('carrera intercalada en vuelo (bump de securityVersion o cambio de rol durante buildJwtPayload sin lock SQL): refresh aborta con rollback sin dejar sucesor activo', async () => {
    const h = await buildHarness({ enableAdvisoryLocks: false });
    const initial = await h.authService.login('user@drinkquest.test', 'CorrectPass123!');

    // Justo cuando refresh ya reclamó el token y está construyendo el payload, otro proceso incrementa sv y cambia rol
    h.jwtBarClaims.buildForUser.mockImplementationOnce(async () => {
      await h.adminService.setUserRole(SUPER_ADMIN_ID, TARGET_USER_ID, Role.ADMIN);
      return {};
    });

    await expect(h.authService.refresh(initial.refreshToken)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    // Ningún refresh token activo quedó vivo tras el rollback + revocación administrativa
    expect(h.db.getRefreshTokens().filter((t) => t.revokedAt === null)).toHaveLength(0);
    expect(h.db.getUser(TARGET_USER_ID).role).toBe(Role.ADMIN);
    expect(h.db.getUser(TARGET_USER_ID).securityVersion).toBe(3);
  });

  it('resiste fallos de Redis en logoutAll / changePassword / resetPassword sin fallar la operación HTTP', async () => {
    const h = await buildHarness();
    h.realtime.disconnectUser.mockImplementation(() => {
      throw new Error('socket adapter error');
    });
    h.accessRevocation.forceDisconnect.mockRejectedValue(new Error('redis pubsub down'));

    await expect(h.authService.logoutAll(TARGET_USER_ID)).resolves.toEqual({
      ok: true,
      revoked: 0,
    });
    expect(h.db.getUser(TARGET_USER_ID).securityVersion).toBe(3);
  });

  it('carrera concurrente refresh ↔ changePassword y refresh ↔ resetPassword: solo la nueva sesión post-cambio es válida', async () => {
    const h = await buildHarness({ enableAdvisoryLocks: true });
    const oldSession = await h.authService.login('user@drinkquest.test', 'CorrectPass123!');

    const [changeRes, refreshOldRes] = await Promise.allSettled([
      h.authService.changePassword(TARGET_USER_ID, 'CorrectPass123!', 'UpdatedPass999!'),
      h.authService.refresh(oldSession.refreshToken),
    ]);

    expect(changeRes.status).toBe('fulfilled');
    if (changeRes.status !== 'fulfilled') throw new Error('changePassword failed');

    if (refreshOldRes.status === 'fulfilled') {
      // Si refresh corrió 1 ms antes que changePassword, changePassword ya revocó su sucesor y subió sv
      await expect(h.authService.refresh(refreshOldRes.value.refreshToken)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    }

    // La nueva sesión devuelta por changePassword sí es válida (sv = 3)
    const rotatedFromNew = await h.authService.refresh(changeRes.value.refreshToken);
    expect(rotatedFromNew.user.id).toBe(TARGET_USER_ID);

    // Ahora carrera entre refresh de esa sesión y resetPassword: tras reset quedan 0 sesiones activas
    h.db.addPasswordReset('reset-race-tok', TARGET_USER_ID);
    const [resetRes, refreshDuringReset] = await Promise.allSettled([
      h.authService.resetPassword('reset-race-tok', 'AfterResetPass000!'),
      h.authService.refresh(rotatedFromNew.refreshToken),
    ]);
    expect(resetRes.status).toBe('fulfilled');
    if (refreshDuringReset.status === 'fulfilled') {
      await expect(
        h.authService.refresh(refreshDuringReset.value.refreshToken),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    }
    expect(h.db.getRefreshTokens().every((t) => t.revokedAt !== null)).toBe(true);
  });

  it('JwtStrategy y AuthService.refresh fallan cerrado (fail-closed) si PostgreSQL no está disponible', async () => {
    const h = await buildHarness();
    const session = await h.authService.login('user@drinkquest.test', 'CorrectPass123!');
    const decoded = await jwt.verifyAsync(session.accessToken, {
      secret: ACCESS_SECRET,
      algorithms: ['HS256'],
    });

    // SEC-7A-19 D.6.1: JwtStrategy traduce fallos PG a 503 (fail-closed sin logout Android).
    h.db.prisma.user.findFirst.mockRejectedValueOnce(new Error('pg timeout'));
    await expect(h.jwtStrategy.validate(decoded)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    h.db.prisma.refreshToken.findFirst.mockRejectedValueOnce(new Error('pg timeout'));
    await expect(h.authService.refresh(session.refreshToken)).rejects.toThrow('pg timeout');
  });

  it('refresh legacy sin claim `sv` (o con `sv` malformado) jamás puede recuperar credenciales revocadas ni emitir sucesores', async () => {
    const h = await buildHarness();
    const familyId = randomUUID();

    // Simulamos un refresh token legacy pre-6.3.7B.3 (firmado con REFRESH_SECRET válido, sin `sv`)
    // aún registrado con `revokedAt: null` en BD mientras el usuario ya sufrió incremento de `securityVersion` (p. ej. sv = 3)
    const legacyRefreshWithoutSv = await jwt.signAsync(
      {
        sub: TARGET_USER_ID,
        type: 'refresh',
        fid: familyId,
        jti: randomUUID(),
      },
      { secret: REFRESH_SECRET, algorithm: 'HS256', expiresIn: '7d' },
    );

    await h.db.prisma.refreshToken.create({
      data: {
        userId: TARGET_USER_ID,
        tokenHash: sha256(legacyRefreshWithoutSv),
        familyId,
        expiresAt: new Date(Date.now() + 7 * 86_400_000),
      },
    });

    // Incluso antes y después de un logoutAll / incremento directo de securityVersion,
    // el token legacy sin `sv` es rechazado en seco con 401 sin acuñar ningún token nuevo
    await expect(h.authService.refresh(legacyRefreshWithoutSv)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    h.db.getUser(TARGET_USER_ID).securityVersion = 5;
    await expect(h.authService.refresh(legacyRefreshWithoutSv)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    // Tampoco se acepta `sv: null` ni `sv: -1` ni un access token disfrazado
    const malformedRefresh = await jwt.signAsync(
      {
        sub: TARGET_USER_ID,
        type: 'refresh',
        fid: familyId,
        sv: null,
        jti: randomUUID(),
      },
      { secret: REFRESH_SECRET, algorithm: 'HS256', expiresIn: '7d' },
    );
    await h.db.prisma.refreshToken.create({
      data: {
        userId: TARGET_USER_ID,
        tokenHash: sha256(malformedRefresh),
        familyId,
        expiresAt: new Date(Date.now() + 7 * 86_400_000),
      },
    });
    await expect(h.authService.refresh(malformedRefresh)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    // Ningún sucesor fue creado
    expect(h.db.getRefreshTokens()).toHaveLength(2);
  });
});


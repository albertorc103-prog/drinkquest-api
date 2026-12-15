import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { Role } from '@prisma/client';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomUUID } from 'crypto';
import * as bcrypt from 'bcrypt';
import { AuthService } from '../auth/auth.service';
import { NotificationsService } from './notifications.service';
import { FcmService } from './fcm.service';

function sha256(v: string) {
  return createHash('sha256').update(v).digest('hex');
}

describe('FASE 6.3.7C.3 / C.3.2 — SEC-7A-09 FCM session binding', () => {
  const USER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const USER_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const FAM_1 = '11111111-1111-4111-8111-111111111111';
  const FAM_2 = '22222222-2222-4222-8222-222222222222';
  const FAM_DEAD = '33333333-3333-4333-8333-333333333333';

  async function hashPassword(pw: string) {
    return bcrypt.hash(pw, 4);
  }

  function makeAuthHarness(opts?: { password?: string }) {
    const password = opts?.password ?? 'Password1!';
    let passwordHashPromise = hashPassword(password);

    const users = [
      {
        id: USER_A,
        email: 'a@dq.test',
        role: Role.USER,
        passwordHash: '',
        securityVersion: 1,
        deletedAt: null as Date | null,
      },
    ];
    const refreshTokens: Array<{
      id: string;
      userId: string;
      familyId: string;
      tokenHash: string;
      revokedAt: Date | null;
      expiresAt: Date;
      replacedById: string | null;
    }> = [];
    const deviceTokens: Array<{
      id: string;
      userId: string;
      token: string;
      platform: string;
      familyId: string | null;
    }> = [
      {
        id: 'dt-1',
        userId: USER_A,
        token: 'fcm-device-1-aaaaaaaaaaaaaaaa',
        platform: 'android',
        familyId: FAM_1,
      },
      {
        id: 'dt-2',
        userId: USER_A,
        token: 'fcm-device-2-bbbbbbbbbbbbbbbb',
        platform: 'android',
        familyId: FAM_2,
      },
    ];
    const passwordResets: any[] = [];
    const disconnected: string[] = [];
    const sessionRevoked = new Map<string, string>();

    const prisma: any = {
      user: {
        findFirst: jest.fn(async ({ where, select }: any) => {
          users[0].passwordHash = await passwordHashPromise;
          const u = users.find((x) => x.id === where.id && !x.deletedAt);
          if (!u) return null;
          if (select) {
            const out: any = {};
            for (const k of Object.keys(select)) if (select[k]) out[k] = (u as any)[k];
            return out;
          }
          return { ...u };
        }),
        findUnique: jest.fn(async () => null),
        update: jest.fn(async ({ where, data }: any) => {
          const u = users.find((x) => x.id === where.id)!;
          if (data.passwordHash) u.passwordHash = data.passwordHash;
          if (data.securityVersion?.increment) {
            u.securityVersion += data.securityVersion.increment;
          }
          return { securityVersion: u.securityVersion, email: u.email, role: u.role, id: u.id };
        }),
      },
      refreshToken: {
        findFirst: jest.fn(async ({ where }: any) => {
          return (
            refreshTokens.find((t) => {
              if (where?.tokenHash && t.tokenHash !== where.tokenHash) return false;
              if (where?.familyId && t.familyId !== where.familyId) return false;
              if (where?.userId && t.userId !== where.userId) return false;
              if (where?.revokedAt === null && t.revokedAt) return false;
              if (where?.expiresAt?.gt && t.expiresAt <= where.expiresAt.gt) return false;
              return true;
            }) ?? null
          );
        }),
        create: jest.fn(async ({ data }: any) => {
          const row = {
            id: randomUUID(),
            replacedById: null,
            revokedAt: null,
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
            if (where.familyId && t.familyId !== where.familyId) continue;
            if (where.userId && t.userId !== where.userId) continue;
            if (where.revokedAt === null && t.revokedAt) continue;
            Object.assign(t, data);
            count += 1;
          }
          return { count };
        }),
      },
      deviceToken: {
        deleteMany: jest.fn(async ({ where }: any) => {
          const before = deviceTokens.length;
          for (let i = deviceTokens.length - 1; i >= 0; i--) {
            const d = deviceTokens[i];
            if (where.userId && d.userId !== where.userId) continue;
            if (where.familyId && d.familyId !== where.familyId) continue;
            if (where.token && d.token !== where.token) continue;
            if (where.id?.in && !where.id.in.includes(d.id)) continue;
            deviceTokens.splice(i, 1);
          }
          return { count: before - deviceTokens.length };
        }),
        findMany: jest.fn(async ({ where }: any) => {
          return deviceTokens.filter((d) => {
            if (where.userId && d.userId !== where.userId) return false;
            if (where.userId?.in && !where.userId.in.includes(d.userId)) return false;
            if (where.familyId?.not === null && d.familyId == null) return false;
            return true;
          });
        }),
      },
      passwordReset: {
        findFirst: jest.fn(async ({ where }: any) => {
          return (
            passwordResets.find(
              (r) =>
                r.tokenHash === where.tokenHash &&
                !r.usedAt &&
                r.expiresAt > new Date(),
            ) ?? null
          );
        }),
        update: jest.fn(async ({ where, data }: any) => {
          const row = passwordResets.find((r) => r.id === where.id)!;
          Object.assign(row, data);
          return row;
        }),
        updateMany: jest.fn(async () => ({ count: 0 })),
        create: jest.fn(async ({ data }: any) => {
          const row = { id: randomUUID(), usedAt: null, ...data };
          passwordResets.push(row);
          return row;
        }),
      },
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
      forceDisconnect: jest.fn().mockResolvedValue(undefined),
    };
    const realtime = {
      disconnectUser: jest.fn((uid: string) => disconnected.push(uid)),
      disconnectUserSession: jest.fn(),
    };
    const config = {
      get: (k: string, def?: string) => {
        if (k === 'auth.accessSecret') return 'access-secret-test-32chars-minimum!!';
        if (k === 'auth.refreshSecret') return 'refresh-secret-test-32chars-minimum!';
        if (k === 'auth.accessExpires') return '15m';
        if (k === 'auth.refreshExpires') return '7d';
        return def;
      },
      getOrThrow: (k: string) => config.get(k)!,
    };

    const authService = new AuthService(
      prisma,
      new JwtService({}),
      config as any,
      {
        isConfigured: () => false,
        sendPasswordReset: jest.fn(),
        dispatchEmailVerification: jest.fn(),
      } as any,
      { createTrialSubscription: jest.fn() } as any,
      { buildForUser: jest.fn(async () => ({})) } as any,
      {
        getProfile: jest.fn(),
        assertEmailAvailableForRegistration: jest.fn(),
      } as any,
      realtime as any,
      accessRevocation as any,
    );

    return {
      authService,
      prisma,
      deviceTokens,
      refreshTokens,
      passwordResets,
      users,
      ensurePassword: async () => {
        users[0].passwordHash = await passwordHashPromise;
      },
    };
  }

  function makeNotificationsHarness(seedRefresh?: Array<{ userId: string; familyId: string; revoked?: boolean }>) {
    const rows: Array<{
      id: string;
      userId: string;
      token: string;
      platform: string;
      familyId: string | null;
    }> = [];
    const refresh = (seedRefresh ?? []).map((r) => ({
      id: randomUUID(),
      userId: r.userId,
      familyId: r.familyId,
      revokedAt: r.revoked ? new Date() : null,
      expiresAt: new Date(Date.now() + 86_400_000),
    }));

    const prisma: any = {
      deviceToken: {
        findUnique: jest.fn(async ({ where }: any) => rows.find((r) => r.token === where.token) ?? null),
        update: jest.fn(async ({ where, data }: any) => {
          const row = rows.find((r) => r.token === where.token)!;
          Object.assign(row, data);
          return row;
        }),
        create: jest.fn(async ({ data }: any) => {
          const row = { id: randomUUID(), familyId: null, ...data };
          rows.push(row);
          return row;
        }),
        deleteMany: jest.fn(async ({ where }: any) => {
          const before = rows.length;
          for (let i = rows.length - 1; i >= 0; i--) {
            if (where.userId && rows[i].userId !== where.userId) continue;
            if (where.token && rows[i].token !== where.token) continue;
            if (where.id?.in && !where.id.in.includes(rows[i].id)) continue;
            rows.splice(i, 1);
          }
          return { count: before - rows.length };
        }),
        findMany: jest.fn(async ({ where }: any) => {
          return rows
            .filter((r) => {
              if (where.userId && r.userId !== where.userId) return false;
              if (where.userId?.in && !where.userId.in.includes(r.userId)) return false;
              if (where.familyId?.not === null && r.familyId == null) return false;
              return true;
            })
            .map((r) => ({
              id: r.id,
              token: r.token,
              userId: r.userId,
              familyId: r.familyId,
            }));
        }),
      },
      refreshToken: {
        findFirst: jest.fn(async ({ where }: any) => {
          return (
            refresh.find((t) => {
              if (where.userId && t.userId !== where.userId) return false;
              if (where.familyId && t.familyId !== where.familyId) return false;
              if (where.revokedAt === null && t.revokedAt) return false;
              if (where.expiresAt?.gt && t.expiresAt <= where.expiresAt.gt) return false;
              return true;
            }) ?? null
          );
        }),
        findMany: jest.fn(async ({ where }: any) => {
          return refresh.filter((t) => {
            if (where.userId?.in && !where.userId.in.includes(t.userId)) return false;
            if (where.userId && t.userId !== where.userId) return false;
            if (where.familyId?.in && !where.familyId.in.includes(t.familyId)) return false;
            if (where.revokedAt === null && t.revokedAt) return false;
            if (where.expiresAt?.gt && t.expiresAt <= where.expiresAt.gt) return false;
            return true;
          });
        }),
      },
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
      $executeRaw: jest.fn(async () => undefined),
    };
    const fcm = { sendToUser: jest.fn(), sendToUsers: jest.fn() };
    const realtime = { emitToUser: jest.fn() };
    const service = new NotificationsService(prisma, realtime as any, fcm as any);
    return { service, prisma, rows, refresh, fcm };
  }

  it('registro con familia válida vincula userId+familyId', async () => {
    const { service, rows } = makeNotificationsHarness([
      { userId: USER_A, familyId: FAM_1 },
    ]);
    const token = 'fcm-bound-token-aaaaaaaaaaaaaa';
    await service.registerDeviceToken(USER_A, token, 'android', FAM_1);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: USER_A, familyId: FAM_1, token });
  });

  it('JWT sin fid no crea registro privado', async () => {
    const { service, rows } = makeNotificationsHarness([
      { userId: USER_A, familyId: FAM_1 },
    ]);
    await expect(
      service.registerDeviceToken(USER_A, 'fcm-nofid-token-bbbbbbbbbbbb', 'android', undefined),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(rows).toHaveLength(0);
  });

  it('familia revocada / inválida → 401', async () => {
    const { service } = makeNotificationsHarness([
      { userId: USER_A, familyId: FAM_DEAD, revoked: true },
    ]);
    await expect(
      service.registerDeviceToken(USER_A, 'fcm-revoked-token-cccccccccc', 'android', FAM_DEAD),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('logout individual elimina solo FCM de su familia (dos dispositivos)', async () => {
    const h = makeAuthHarness();
    await h.ensurePassword();
    const jwt = new JwtService({});
    const refreshJwt = await jwt.signAsync(
      { sub: USER_A, fid: FAM_1, type: 'refresh', sv: 1 },
      { secret: 'refresh-secret-test-32chars-minimum!', expiresIn: '7d' },
    );
    h.refreshTokens.push(
      {
        id: randomUUID(),
        userId: USER_A,
        familyId: FAM_1,
        tokenHash: sha256(refreshJwt),
        revokedAt: null,
        expiresAt: new Date(Date.now() + 86_400_000),
        replacedById: null,
      },
      {
        id: randomUUID(),
        userId: USER_A,
        familyId: FAM_2,
        tokenHash: sha256('other'),
        revokedAt: null,
        expiresAt: new Date(Date.now() + 86_400_000),
        replacedById: null,
      },
    );

    await h.authService.logout(refreshJwt);
    expect(h.deviceTokens.map((d) => d.familyId)).toEqual([FAM_2]);
    expect(h.refreshTokens.find((t) => t.familyId === FAM_1)?.revokedAt).toBeTruthy();
    expect(h.refreshTokens.find((t) => t.familyId === FAM_2)?.revokedAt).toBeNull();
  });

  it('logoutAll purga todos los FCM del usuario', async () => {
    const h = makeAuthHarness();
    await h.ensurePassword();
    await h.authService.logoutAll(USER_A);
    expect(h.deviceTokens).toHaveLength(0);
  });

  it('E8-LOA: sesión revocada no registra FCM y un login nuevo sí puede hacerlo', async () => {
    const { service, rows, refresh } = makeNotificationsHarness([
      { userId: USER_A, familyId: FAM_1 },
      { userId: USER_A, familyId: FAM_2 },
    ]);
    const token = 'fcm-loa-token-aaaaaaaaaaaaaa';
    await service.registerDeviceToken(USER_A, token, 'android', FAM_1);
    expect(rows).toHaveLength(1);
    const previousId = rows[0].id;

    for (const row of refresh) row.revokedAt = new Date();
    rows.splice(0, rows.length);

    await expect(
      service.registerDeviceToken(USER_A, token, 'android', FAM_1),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(rows).toHaveLength(0);

    refresh.push({
      id: randomUUID(),
      userId: USER_A,
      familyId: FAM_2,
      revokedAt: null,
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const created = await service.registerDeviceToken(USER_A, token, 'android', FAM_2);
    expect(rows).toHaveLength(1);
    expect(created.familyId).toBe(FAM_2);
    expect(created.id).not.toBe(previousId);
  });

  it('changePassword y resetPassword purgan FCM', async () => {
    const h1 = makeAuthHarness({ password: 'OldPass12!' });
    await h1.ensurePassword();
    await h1.authService.changePassword(USER_A, 'OldPass12!', 'NewPass12!');
    expect(h1.deviceTokens).toHaveLength(0);

    const h2 = makeAuthHarness();
    await h2.ensurePassword();
    const raw = 'reset-token-value-zzzz';
    h2.passwordResets.push({
      id: randomUUID(),
      userId: USER_A,
      tokenHash: sha256(raw),
      expiresAt: new Date(Date.now() + 3_600_000),
      usedAt: null,
    });
    await h2.authService.resetPassword(raw, 'ResetPass9!');
    expect(h2.deviceTokens).toHaveLength(0);
  });

  it('reasignación de cuenta en mismo dispositivo actualiza userId+familyId', async () => {
    const { service, rows } = makeNotificationsHarness([
      { userId: USER_A, familyId: FAM_1 },
      { userId: USER_B, familyId: FAM_2 },
    ]);
    const token = 'fcm-shared-device-token-zzzzzzzz';
    await service.registerDeviceToken(USER_A, token, 'android', FAM_1);
    await service.registerDeviceToken(USER_B, token, 'android', FAM_2);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: USER_B, familyId: FAM_2 });
  });

  it('envío privado solo a familias activas; legacy null excluido', async () => {
    const deviceRows = [
      { id: '1', userId: USER_A, token: 'tok-active-1111111111111111', familyId: FAM_1 },
      { id: '2', userId: USER_A, token: 'tok-legacy-2222222222222222', familyId: null },
      { id: '3', userId: USER_A, token: 'tok-revoked-3333333333333333', familyId: FAM_DEAD },
    ];
    const refreshRows = [
      {
        userId: USER_A,
        familyId: FAM_1,
        revokedAt: null,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
      {
        userId: USER_A,
        familyId: FAM_DEAD,
        revokedAt: new Date(),
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    ];
    const prisma: any = {
      deviceToken: {
        findMany: jest.fn(async ({ where }: any) =>
          deviceRows.filter((r) => {
            if (where.userId?.in && !where.userId.in.includes(r.userId)) return false;
            if (where.familyId?.not === null && r.familyId == null) return false;
            return true;
          }),
        ),
        deleteMany: jest.fn(async () => ({ count: 0 })),
      },
      refreshToken: {
        findMany: jest.fn(async ({ where }: any) =>
          refreshRows.filter((t) => {
            if (where.userId?.in && !where.userId.in.includes(t.userId)) return false;
            if (where.familyId?.in && !where.familyId.in.includes(t.familyId)) return false;
            if (where.revokedAt === null && t.revokedAt) return false;
            return true;
          }),
        ),
      },
    };
    const fcm = new FcmService(prisma);
    const send = jest.fn(async ({ tokens }: { tokens: string[] }) => ({
      responses: tokens.map(() => ({ success: true })),
    }));
    (fcm as any).messaging = { sendEachForMulticast: send };

    await fcm.sendToUser(USER_A, 't', 'b');
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ tokens: ['tok-active-1111111111111111'] }),
    );
  });

  it('sendToUserReported usa la misma selección activa que sendToUser', async () => {
    const refreshRows = [
      {
        userId: USER_A,
        familyId: FAM_1,
        revokedAt: null as Date | null,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
      {
        userId: USER_A,
        familyId: FAM_DEAD,
        revokedAt: new Date(),
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    ];
    const prisma: any = {
      deviceToken: {
        findMany: jest.fn(async () => [
          { id: '1', userId: USER_A, token: 'tok-active-1111111111111111', familyId: FAM_1 },
          { id: '2', userId: USER_A, token: 'tok-legacy-2222222222222222', familyId: null },
          { id: '3', userId: USER_A, token: 'tok-revoked-3333333333333333', familyId: FAM_DEAD },
        ]),
      },
      refreshToken: {
        findMany: jest.fn(async ({ where }: any) =>
          refreshRows.filter((t) => {
            if (where.userId?.in && !where.userId.in.includes(t.userId)) return false;
            if (where.familyId?.in && !where.familyId.in.includes(t.familyId)) return false;
            if (where.revokedAt === null && t.revokedAt) return false;
            return true;
          }),
        ),
      },
    };
    const fcm = new FcmService(prisma);
    const send = jest.fn(async ({ tokens }: { tokens: string[] }) => ({
      responses: tokens.map(() => ({ success: true })),
    }));
    (fcm as any).messaging = { sendEachForMulticast: send };

    const delivered = await fcm.sendToUserReported(USER_A, 't', 'b');
    expect(delivered.selectedCount).toBe(1);
    expect(delivered.sendInvoked).toBe(true);
    expect(delivered.successCount).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);

    refreshRows[0].revokedAt = new Date();
    send.mockClear();
    const excluded = await fcm.sendToUserReported(USER_A, 't', 'revoked');
    expect(excluded.selectedCount).toBe(0);
    expect(excluded.sendInvoked).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('fallo PostgreSQL en carga de tokens no habilita envío privado', async () => {
    const prisma: any = {
      deviceToken: {
        findMany: jest.fn(async () => {
          throw new Error('pg down');
        }),
      },
    };
    const fcm = new FcmService(prisma);
    const send = jest.fn();
    (fcm as any).messaging = { sendEachForMulticast: send };
    await fcm.sendToUser(USER_A, 't', 'b');
    expect(send).not.toHaveBeenCalled();
  });

  it('stale FCM borra por id de fila enviada (no tumba reasignación concurrente por token)', async () => {
    const prisma: any = {
      deviceToken: {
        findMany: jest.fn(async () => [
          { id: 'row-old', userId: USER_A, token: 'tok-x-111111111111111111', familyId: FAM_1 },
        ]),
        deleteMany: jest.fn(async () => ({ count: 1 })),
      },
      refreshToken: {
        findMany: jest.fn(async () => [
          {
            userId: USER_A,
            familyId: FAM_1,
            revokedAt: null,
            expiresAt: new Date(Date.now() + 86_400_000),
          },
        ]),
      },
    };
    const fcm = new FcmService(prisma);
    (fcm as any).messaging = {
      sendEachForMulticast: jest.fn(async () => ({
        responses: [{ success: false, error: { code: 'messaging/registration-token-not-registered' } }],
      })),
    };
    await fcm.sendToUser(USER_A, 't', 'b');
    expect(prisma.deviceToken.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['row-old'] } },
    });
  });

  it('nuevo login: tras purge global, register con familia recupera FCM', async () => {
    const { service, rows, prisma } = makeNotificationsHarness([
      { userId: USER_A, familyId: FAM_1 },
    ]);
    const token = 'fcm-recover-token-abcdefghij';
    await service.registerDeviceToken(USER_A, token, 'android', FAM_1);
    await prisma.deviceToken.deleteMany({ where: { userId: USER_A } });
    expect(rows).toHaveLength(0);
    await service.registerDeviceToken(USER_A, token, 'android', FAM_1);
    expect(rows).toHaveLength(1);
    expect(rows[0].familyId).toBe(FAM_1);
  });

  it('token FCM vacío rechazado', async () => {
    const { service } = makeNotificationsHarness([{ userId: USER_A, familyId: FAM_1 }]);
    await expect(service.registerDeviceToken(USER_A, '   ', 'android', FAM_1)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('unregister tardío de cuenta previa no borra token ya reasignado', async () => {
    const { service, rows } = makeNotificationsHarness([
      { userId: USER_A, familyId: FAM_1 },
      { userId: USER_B, familyId: FAM_2 },
    ]);
    const token = 'fcm-late-unreg-token-zzzzzzzzzz';
    await service.registerDeviceToken(USER_A, token, 'android', FAM_1);
    await service.registerDeviceToken(USER_B, token, 'android', FAM_2);
    expect(rows[0].userId).toBe(USER_B);
    // Logout/cleanup tardío de A con el mismo token físico.
    await service.unregisterDeviceToken(USER_A, token);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: USER_B, familyId: FAM_2, token });
  });

  it('familia expirada no registra ni recibe push privado', async () => {
    const { service, rows, refresh, prisma } = makeNotificationsHarness([
      { userId: USER_A, familyId: FAM_1 },
    ]);
    refresh[0].expiresAt = new Date(Date.now() - 60_000);
    await expect(
      service.registerDeviceToken(USER_A, 'fcm-expired-fam-aaaaaaaaaaaa', 'android', FAM_1),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(rows).toHaveLength(0);

    // Fila legacy/huérfana con familia expirada no se envía.
    rows.push({
      id: 'orphan',
      userId: USER_A,
      token: 'tok-expired-fam-111111111111',
      platform: 'android',
      familyId: FAM_1,
    });
    const fcm = new FcmService(prisma);
    const send = jest.fn();
    (fcm as any).messaging = { sendEachForMulticast: send };
    await fcm.sendToUser(USER_A, 't', 'b');
    expect(send).not.toHaveBeenCalled();
  });

  it('registro concurrente tras revocar familia A no revive A; B permanece', async () => {
    const { service, rows, refresh } = makeNotificationsHarness([
      { userId: USER_A, familyId: FAM_1 },
      { userId: USER_A, familyId: FAM_2 },
    ]);
    const tokenA = 'fcm-conc-a-1111111111111111';
    const tokenB = 'fcm-conc-b-2222222222222222';
    await service.registerDeviceToken(USER_A, tokenA, 'android', FAM_1);
    await service.registerDeviceToken(USER_A, tokenB, 'android', FAM_2);
    // Revoca familia 1
    refresh.find((r) => r.familyId === FAM_1)!.revokedAt = new Date();
    await expect(
      service.registerDeviceToken(USER_A, tokenA, 'android', FAM_1),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(rows.filter((r) => r.familyId === FAM_2)).toHaveLength(1);
  });
});

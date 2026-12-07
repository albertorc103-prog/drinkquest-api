import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  QrSessionStatus,
  Role,
  SubscriptionStatus,
} from '@prisma/client';
import { createHash } from 'crypto';
import { QrService } from './qr.service';
import { BarAccessService } from '../subscriptions/bar-access.service';
import { BarAccessDeniedException } from '../subscriptions/exceptions/bar-access-denied.exception';

const USER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const BAR_OWNER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ADMIN_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const SUPER_ADMIN_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const BAR_ID = '11111111-1111-4111-8111-111111111111';
const DRINK_ID = '22222222-2222-4222-8222-222222222222';
const SESSION_ID = '33333333-3333-4333-8333-333333333333';
const TOKEN = 'qr-token-secure-24chars!!';
const TOKEN_HASH = createHash('sha256').update(TOKEN).digest('hex');

function sha256(v: string) {
  return createHash('sha256').update(v).digest('hex');
}

type MockUser = {
  id: string;
  role: Role;
  deletedAt: Date | null;
  ageVerifiedAt: Date | null;
  createdAt: Date;
  totalXp: number;
  level: number;
};

type MockSession = {
  id: string;
  barId: string;
  drinkId: string;
  tokenHash: string;
  status: QrSessionStatus;
  expiresAt: Date;
  scannedById: string | null;
  usedAt: Date | null;
};

function buildHarness(opts?: {
  sessionStatus?: QrSessionStatus;
  expiresAt?: Date;
  barActive?: boolean;
  barDeleted?: boolean;
  qrEnabled?: boolean;
  subscriptionStatus?: SubscriptionStatus;
  unlockExistsFor?: string | null;
  failUnlockOnce?: boolean;
}) {
  const now = Date.now();
  const expiresAt = opts?.expiresAt ?? new Date(now + 10 * 60_000);
  const users = new Map<string, MockUser>([
    [
      USER_A,
      {
        id: USER_A,
        role: Role.USER,
        deletedAt: null,
        ageVerifiedAt: new Date(),
        createdAt: new Date(now - 86_400_000),
        totalXp: 100,
        level: 1,
      },
    ],
    [
      USER_B,
      {
        id: USER_B,
        role: Role.USER,
        deletedAt: null,
        ageVerifiedAt: new Date(),
        createdAt: new Date(now - 86_400_000),
        totalXp: 50,
        level: 1,
      },
    ],
    [
      BAR_OWNER,
      {
        id: BAR_OWNER,
        role: Role.BAR,
        deletedAt: null,
        ageVerifiedAt: new Date(),
        createdAt: new Date(now - 86_400_000),
        totalXp: 0,
        level: 1,
      },
    ],
    [
      ADMIN_ID,
      {
        id: ADMIN_ID,
        role: Role.ADMIN,
        deletedAt: null,
        ageVerifiedAt: new Date(),
        createdAt: new Date(now - 86_400_000),
        totalXp: 0,
        level: 1,
      },
    ],
    [
      SUPER_ADMIN_ID,
      {
        id: SUPER_ADMIN_ID,
        role: Role.SUPER_ADMIN,
        deletedAt: null,
        ageVerifiedAt: new Date(),
        createdAt: new Date(now - 86_400_000),
        totalXp: 0,
        level: 1,
      },
    ],
  ]);

  const session: MockSession = {
    id: SESSION_ID,
    barId: BAR_ID,
    drinkId: DRINK_ID,
    tokenHash: TOKEN_HASH,
    status: opts?.sessionStatus ?? QrSessionStatus.ACTIVE,
    expiresAt,
    scannedById: null,
    usedAt: null,
  };

  const bar = {
    id: BAR_ID,
    ownerUserId: BAR_OWNER,
    businessName: 'Bar Test',
    isActive: opts?.barActive ?? true,
    deletedAt: opts?.barDeleted ? new Date() : null,
    logoUrl: null,
    bannerUrl: null,
  };

  const drink = {
    id: DRINK_ID,
    name: 'Mojito Test',
    xpReward: 25,
    rarity: 'COMMON',
    legacyId: 42,
    imageUrl: null,
    description: null,
    ingredients: null,
    sourceSpecialDrinkId: null,
  };

  const unlocks = new Map<string, { userId: string; drinkId: string; xpEarned: number }>();
  if (opts?.unlockExistsFor) {
    unlocks.set(`${opts.unlockExistsFor}:${DRINK_ID}`, {
      userId: opts.unlockExistsFor,
      drinkId: DRINK_ID,
      xpEarned: 25,
    });
  }

  const history: Array<{ userId: string; drinkId: string }> = [];
  let failUnlockOnce = opts?.failUnlockOnce ?? false;
  let subscription = {
    barId: BAR_ID,
    status: opts?.subscriptionStatus ?? SubscriptionStatus.ACTIVE,
    trialEndsAt: null as Date | null,
    currentPeriodEnd: new Date(now + 30 * 86_400_000),
    canceledAt: null as Date | null,
    qrEnabled: opts?.qrEnabled ?? true,
    promoEnabled: true,
    plan: 'EXPLORER',
  };

  const claimGate = {
    waiters: [] as Array<() => void>,
    held: false,
    async acquire() {
      if (!this.held) {
        this.held = true;
        return;
      }
      await new Promise<void>((resolve) => this.waiters.push(resolve));
      this.held = true;
    },
    release() {
      this.held = false;
      const next = this.waiters.shift();
      if (next) next();
    },
  };

  const txClient: any = {
    bar: {
      findFirst: jest.fn(async ({ where }: any) => {
        if (where.id !== BAR_ID) return null;
        if (where.deletedAt === null && bar.deletedAt) return null;
        if (where.isActive === true && !bar.isActive) return null;
        return { id: bar.id };
      }),
    },
    barSubscription: {
      findUnique: jest.fn(async () => ({ ...subscription })),
    },
    barMenuItem: {
      findFirst: jest.fn(async ({ where }: any) => {
        if (
          where.barId === BAR_ID &&
          where.drinkId === DRINK_ID &&
          where.active === true &&
          where.deletedAt === null
        ) {
          return { id: 'menu-1' };
        }
        return null;
      }),
    },
    qrSession: {
      updateMany: jest.fn(async ({ where, data }: any) => {
        await claimGate.acquire();
        try {
          if (where.id !== session.id) return { count: 0 };
          if (where.status && session.status !== where.status) return { count: 0 };
          if (where.expiresAt?.gt && !(session.expiresAt > where.expiresAt.gt)) {
            return { count: 0 };
          }
          Object.assign(session, data);
          return { count: 1 };
        } finally {
          // Liberar tras un tick para simular solapamiento concurrente realista.
          setImmediate(() => claimGate.release());
        }
      }),
      findUnique: jest.fn(async ({ where }: any) => {
        if (where.id !== session.id) return null;
        return {
          status: session.status,
          expiresAt: session.expiresAt,
        };
      }),
    },
    userDrinkUnlock: {
      create: jest.fn(async ({ data }: any) => {
        if (failUnlockOnce) {
          failUnlockOnce = false;
          throw new Error('simulated unlock write failure');
        }
        const key = `${data.userId}:${data.drinkId}`;
        if (unlocks.has(key)) {
          throw Object.assign(new Error('Unique constraint'), { code: 'P2002' });
        }
        unlocks.set(key, data);
        return data;
      }),
    },
    drinkHistoryEntry: {
      create: jest.fn(async ({ data }: any) => {
        history.push(data);
        return data;
      }),
    },
    user: {
      findUnique: jest.fn(async ({ where, select }: any) => {
        const u = users.get(where.id);
        if (!u) return null;
        if (select) {
          const out: any = {};
          for (const k of Object.keys(select)) if (select[k]) out[k] = (u as any)[k];
          return out;
        }
        return u;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const u = users.get(where.id)!;
        Object.assign(u, data);
        return u;
      }),
    },
  };

  const prisma: any = {
    user: {
      findFirst: jest.fn(async ({ where, select }: any) => {
        const u = users.get(where.id);
        if (!u || (where.deletedAt === null && u.deletedAt)) return null;
        if (select) {
          const out: any = {};
          for (const k of Object.keys(select)) if (select[k]) out[k] = (u as any)[k];
          return out;
        }
        return u;
      }),
    },
    qrSession: {
      findUnique: jest.fn(async ({ where, include }: any) => {
        if (where.id !== session.id) return null;
        const row: any = { ...session };
        if (include?.bar) row.bar = { ...bar };
        if (include?.drink) row.drink = { ...drink };
        return row;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        if (where.id !== session.id) return { count: 0 };
        if (where.status && session.status !== where.status) return { count: 0 };
        Object.assign(session, data);
        return { count: 1 };
      }),
    },
    barMenuItem: {
      findFirst: jest.fn(async ({ where }: any) => {
        if (
          where.barId === BAR_ID &&
          where.drinkId === DRINK_ID &&
          where.active === true &&
          where.deletedAt === null
        ) {
          return { id: 'menu-1' };
        }
        return null;
      }),
    },
    userDrinkUnlock: {
      findUnique: jest.fn(async ({ where }: any) => {
        const key = `${where.userId_drinkId.userId}:${where.userId_drinkId.drinkId}`;
        return unlocks.get(key) ?? null;
      }),
    },
    bar: {
      findFirst: jest.fn(async ({ where }: any) => {
        if (where.id !== BAR_ID) return null;
        if (where.deletedAt === null && bar.deletedAt) return null;
        if (where.isActive === true && !bar.isActive) return null;
        return {
          id: bar.id,
          ownerUserId: bar.ownerUserId,
          businessName: bar.businessName,
          isActive: bar.isActive,
          deletedAt: bar.deletedAt,
        };
      }),
    },
    barSubscription: {
      findUnique: jest.fn(async () => ({ ...subscription })),
    },
    $transaction: jest.fn(async (fn: any) => {
      // Snapshot para rollback aislado (no pisar commits concurrentes de otra TX).
      const snap = {
        session: { ...session },
        historyLen: history.length,
        usersXp: new Map([...users.entries()].map(([k, v]) => [k, v.totalXp])),
      };
      let claimedByThisTx: string | null = null;
      const addedUnlockKeys = new Set<string>();
      const historyAdded = { count: 0 };
      const scopedTx = {
        ...txClient,
        qrSession: {
          ...txClient.qrSession,
          updateMany: async (args: any) => {
            const result = await txClient.qrSession.updateMany(args);
            if (result.count === 1) {
              claimedByThisTx = args.data?.scannedById ?? null;
            }
            return result;
          },
        },
        userDrinkUnlock: {
          create: async ({ data }: any) => {
            const created = await txClient.userDrinkUnlock.create({ data });
            addedUnlockKeys.add(`${data.userId}:${data.drinkId}`);
            return created;
          },
        },
        drinkHistoryEntry: {
          create: async ({ data }: any) => {
            const created = await txClient.drinkHistoryEntry.create({ data });
            historyAdded.count += 1;
            return created;
          },
        },
      };
      try {
        return await fn(scopedTx);
      } catch (err) {
        if (claimedByThisTx && session.scannedById === claimedByThisTx) {
          Object.assign(session, snap.session);
        }
        for (const key of addedUnlockKeys) unlocks.delete(key);
        for (let i = 0; i < historyAdded.count; i++) history.pop();
        if (claimedByThisTx && users.has(claimedByThisTx)) {
          users.get(claimedByThisTx)!.totalXp = snap.usersXp.get(claimedByThisTx)!;
        }
        throw err;
      }
    }),
  };

  const realBarAccess = new BarAccessService(prisma);
  const notifications = { create: jest.fn(async () => ({})) };
  const missions = { onQrUnlock: jest.fn(async () => undefined) };
  const barMissions = { onQrUnlock: jest.fn(async () => undefined) };
  const globalEvents = { onQrUnlock: jest.fn(async () => undefined) };
  const feed = { createSystemPostSafe: jest.fn() };
  const config = { get: (_k: string, def?: unknown) => def };

  const service = new QrService(
    prisma as any,
    config as any,
    notifications as any,
    missions as any,
    barMissions as any,
    globalEvents as any,
    realBarAccess,
    feed as any,
  );

  const payload = {
    sessionId: SESSION_ID,
    businessId: BAR_ID,
    drinkId: DRINK_ID,
    token: TOKEN,
    expiresAt: expiresAt.getTime(),
  };

  return {
    service,
    prisma,
    session,
    bar,
    drink,
    users,
    unlocks,
    history,
    subscription,
    notifications,
    missions,
    barMissions,
    globalEvents,
    feed,
    payload,
    mutateSubscription(patch: Partial<typeof subscription>) {
      Object.assign(subscription, patch);
    },
    mutateBar(patch: Partial<typeof bar>) {
      Object.assign(bar, patch);
    },
    mutateSession(patch: Partial<MockSession>) {
      Object.assign(session, patch);
    },
  };
}

describe('FASE 6.3.7B.4 — QrService.redeem seguridad (SEC-7A-11)', () => {
  it('canje legítimo Role.USER completa XP/unlock una sola vez y dispara efectos post-commit', async () => {
    const h = buildHarness();
    const res = await h.service.redeem(USER_A, h.payload);
    expect(res).toMatchObject({
      drinkId: DRINK_ID,
      drinkName: 'Mojito Test',
      businessId: BAR_ID,
      xpEarned: 25,
      totalXp: 125,
    });
    expect(h.session.status).toBe(QrSessionStatus.USED);
    expect(h.session.scannedById).toBe(USER_A);
    expect(h.unlocks.size).toBe(1);
    expect(h.users.get(USER_A)!.totalXp).toBe(125);
    expect(h.missions.onQrUnlock).toHaveBeenCalledTimes(1);
    expect(h.barMissions.onQrUnlock).toHaveBeenCalledWith(USER_A, BAR_ID);
    expect(h.globalEvents.onQrUnlock).toHaveBeenCalledWith(USER_A, BAR_ID);
    expect(h.notifications.create).toHaveBeenCalledTimes(1);
    expect(h.feed.createSystemPostSafe).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['BAR', BAR_OWNER],
    ['ADMIN', ADMIN_ID],
    ['SUPER_ADMIN', SUPER_ADMIN_ID],
  ] as const)('rechaza canje de rol %s sin mutar sesión ni efectos', async (_label, actorId) => {
    const h = buildHarness();
    await expect(h.service.redeem(actorId, h.payload)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(h.session.status).toBe(QrSessionStatus.ACTIVE);
    expect(h.unlocks.size).toBe(0);
    expect(h.missions.onQrUnlock).not.toHaveBeenCalled();
    expect(h.notifications.create).not.toHaveBeenCalled();
  });

  it('rechaza QR ya utilizado', async () => {
    const h = buildHarness({ sessionStatus: QrSessionStatus.USED });
    await expect(h.service.redeem(USER_A, h.payload)).rejects.toThrow(/ya fue utilizado/);
  });

  it('rechaza QR expirado e invalida sesión ACTIVE', async () => {
    const h = buildHarness({
      expiresAt: new Date(Date.now() - 1_000),
    });
    await expect(h.service.redeem(USER_A, h.payload)).rejects.toThrow(/expirado/);
    expect(h.session.status).toBe(QrSessionStatus.EXPIRED);
  });

  it('rechaza token inválido / payload manipulado / sesión inexistente', async () => {
    const h = buildHarness();
    await expect(
      h.service.redeem(USER_A, { ...h.payload, token: 'wrong-token' }),
    ).rejects.toThrow(/Token de seguridad inválido/);
    await expect(
      h.service.redeem(USER_A, { ...h.payload, businessId: '00000000-0000-4000-8000-000000000000' }),
    ).rejects.toThrow(/Payload inválido/);
    h.prisma.qrSession.findUnique.mockResolvedValueOnce(null);
    await expect(h.service.redeem(USER_A, h.payload)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('dos usuarios concurrentes: solo uno completa el canje; el otro falla sin duplicar XP', async () => {
    const h = buildHarness();
    const results = await Promise.allSettled([
      h.service.redeem(USER_A, h.payload),
      h.service.redeem(USER_B, h.payload),
    ]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const fail = results.filter((r) => r.status === 'rejected');
    expect(ok).toHaveLength(1);
    expect(fail).toHaveLength(1);
    expect(h.unlocks.size).toBe(1);
    expect(h.session.status).toBe(QrSessionStatus.USED);
    expect(h.missions.onQrUnlock).toHaveBeenCalledTimes(1);
    // Exactamente un usuario recibió +25 XP
    const xpA = h.users.get(USER_A)!.totalXp;
    const xpB = h.users.get(USER_B)!.totalXp;
    expect([xpA === 125 && xpB === 50, xpA === 100 && xpB === 75].some(Boolean)).toBe(true);
  });

  it('solicitudes duplicadas del mismo usuario: solo la primera otorga unlock/XP', async () => {
    const h = buildHarness();
    const results = await Promise.allSettled([
      h.service.redeem(USER_A, h.payload),
      h.service.redeem(USER_A, h.payload),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(h.unlocks.size).toBe(1);
    expect(h.users.get(USER_A)!.totalXp).toBe(125);
    expect(h.missions.onQrUnlock).toHaveBeenCalledTimes(1);
  });

  it('rollback integral si falla escritura intermedia: sesión vuelve a ACTIVE y sin efectos externos', async () => {
    const h = buildHarness({ failUnlockOnce: true });
    await expect(h.service.redeem(USER_A, h.payload)).rejects.toThrow(
      /simulated unlock write failure/,
    );
    expect(h.session.status).toBe(QrSessionStatus.ACTIVE);
    expect(h.session.scannedById).toBeNull();
    expect(h.unlocks.size).toBe(0);
    expect(h.users.get(USER_A)!.totalXp).toBe(100);
    expect(h.missions.onQrUnlock).not.toHaveBeenCalled();
    expect(h.notifications.create).not.toHaveBeenCalled();
    expect(h.feed.createSystemPostSafe).not.toHaveBeenCalled();
  });

  it('carrera canje ↔ cancelación (EXPIRE / qrDisabled / cierre BAR): canje rechazado sin mutaciones', async () => {
    // 1) Sesión cancelada/expirada concurrentemente justo antes del reclamo atómico
    const hExpire = buildHarness();
    const origTx = hExpire.prisma.$transaction.getMockImplementation()!;
    hExpire.prisma.$transaction.mockImplementation(async (fn: any) => {
      hExpire.mutateSession({ status: QrSessionStatus.EXPIRED });
      return origTx(fn);
    });
    await expect(hExpire.service.redeem(USER_A, hExpire.payload)).rejects.toThrow(
      /expirado|utilizado/,
    );
    expect(hExpire.unlocks.size).toBe(0);
    expect(hExpire.missions.onQrUnlock).not.toHaveBeenCalled();

    // 2) Admin deshabilita QR del local
    const hDisabled = buildHarness({ qrEnabled: false });
    await expect(hDisabled.service.redeem(USER_A, hDisabled.payload)).rejects.toBeInstanceOf(
      BarAccessDeniedException,
    );
    expect(hDisabled.session.status).toBe(QrSessionStatus.ACTIVE);
    expect(hDisabled.unlocks.size).toBe(0);

    // 3) Cierre/desactivación del BAR
    const hClosed = buildHarness({ barActive: false });
    await expect(hClosed.service.redeem(USER_A, hClosed.payload)).rejects.toThrow(
      /establecimiento no está disponible/,
    );
    expect(hClosed.unlocks.size).toBe(0);
  });

  it('rechaza canje si el usuario ya tenía la bebida desbloqueada (colección / QR distintos)', async () => {
    const h = buildHarness({ unlockExistsFor: USER_A });
    await expect(h.service.redeem(USER_A, h.payload)).rejects.toThrow(
      /Ya desbloqueaste esta bebida/,
    );
    expect(h.session.status).toBe(QrSessionStatus.ACTIVE);
    expect(h.users.get(USER_A)!.totalXp).toBe(100);
    expect(h.missions.onQrUnlock).not.toHaveBeenCalled();
  });

  it('fallo post-COMMIT de misiones/notificaciones no engaña al cliente ni permite repetir el canje', async () => {
    const h = buildHarness();
    h.missions.onQrUnlock.mockRejectedValueOnce(new Error('missions down'));
    h.notifications.create.mockRejectedValueOnce(new Error('notifications down'));

    await expect(h.service.redeem(USER_A, h.payload)).resolves.toMatchObject({
      drinkId: DRINK_ID,
      xpEarned: 25,
      totalXp: 125,
    });
    expect(h.session.status).toBe(QrSessionStatus.USED);
    expect(h.unlocks.size).toBe(1);
    expect(h.users.get(USER_A)!.totalXp).toBe(125);

    // Reintento: el canje transaccional ya cerró; no hay segunda recompensa
    await expect(h.service.redeem(USER_A, h.payload)).rejects.toThrow(
      /ya fue utilizado|Ya desbloqueaste/,
    );
    expect(h.unlocks.size).toBe(1);
    expect(h.users.get(USER_A)!.totalXp).toBe(125);
  });

  it('token hash helper alineado con sha256 del servicio', () => {
    expect(sha256(TOKEN)).toBe(TOKEN_HASH);
  });
});

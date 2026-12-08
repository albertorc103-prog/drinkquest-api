import { NotFoundException } from '@nestjs/common';
import { ProfileVisibility, Role } from '@prisma/client';
import { UsersService } from './users.service';

describe('FASE 6.3.7C.1 — SEC-7A-03 privacidad de perfiles y UserBlock', () => {
  const SELF = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const FRIEND = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const BLOCKED = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const DELETED = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const ADMIN = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

  type UserRow = {
    id: string;
    email: string;
    displayName: string;
    bio: string | null;
    avatarUrl: string | null;
    profileVisibility: ProfileVisibility;
    isOnline: boolean;
    emailVerified: boolean;
    createdAt: Date;
    coins: number;
    loginStreakDays: number;
    lastLoginEpochDay: number;
    streakBonusTierClaimed: number;
    dailyChestClaimedDay: number;
    totalXp: number;
    level: number;
    questProgress: unknown;
    achievementProgress: unknown;
    deletedAt: Date | null;
    role?: Role;
  };

  function makeUser(partial: Partial<UserRow> & Pick<UserRow, 'id' | 'email' | 'displayName'>): UserRow {
    return {
      bio: 'hola',
      avatarUrl: 'https://cdn/x.jpg',
      profileVisibility: ProfileVisibility.PUBLIC,
      isOnline: true,
      emailVerified: true,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      coins: 42,
      loginStreakDays: 7,
      lastLoginEpochDay: 20000,
      streakBonusTierClaimed: 1,
      dailyChestClaimedDay: 20000,
      totalXp: 500,
      level: 3,
      questProgress: {},
      achievementProgress: {},
      deletedAt: null,
      role: Role.USER,
      ...partial,
    };
  }

  function makeHarness(opts?: {
    friendships?: Array<[string, string]>;
    blocks?: Array<[string, string]>;
  }) {
    const users = new Map<string, UserRow>([
      [SELF, makeUser({ id: SELF, email: 'self@dq.test', displayName: 'Self' })],
      [OTHER, makeUser({ id: OTHER, email: 'other@dq.test', displayName: 'Other' })],
      [
        FRIEND,
        makeUser({
          id: FRIEND,
          email: 'friend@dq.test',
          displayName: 'Friend',
          profileVisibility: ProfileVisibility.PRIVATE,
        }),
      ],
      [
        BLOCKED,
        makeUser({
          id: BLOCKED,
          email: 'blocked@dq.test',
          displayName: 'Blocked',
          profileVisibility: ProfileVisibility.PUBLIC,
        }),
      ],
      [
        DELETED,
        makeUser({
          id: DELETED,
          email: 'gone@dq.test',
          displayName: 'DeletedUser',
          deletedAt: new Date('2026-06-01T00:00:00.000Z'),
        }),
      ],
      [
        ADMIN,
        makeUser({
          id: ADMIN,
          email: 'admin@dq.test',
          displayName: 'Admin',
          role: Role.ADMIN,
        }),
      ],
    ]);

    const friendshipPairs = new Set(
      (opts?.friendships ?? [[SELF, FRIEND]]).map(([a, b]) => (a < b ? `${a}|${b}` : `${b}|${a}`)),
    );
    const blockPairs = opts?.blocks ?? [[SELF, BLOCKED]];

    const prisma: any = {
      user: {
        findFirst: jest.fn(async ({ where, select }: any) => {
          const u = users.get(where.id);
          if (!u || (where.deletedAt === null && u.deletedAt)) return null;
          if (!select) return { ...u };
          const out: any = {};
          for (const key of Object.keys(select)) {
            if (select[key]) out[key] = (u as any)[key];
          }
          return out;
        }),
        findMany: jest.fn(async ({ where, take }: any) => {
          const q = where?.displayName?.contains?.toLowerCase?.() ?? '';
          const notIn: string[] = where?.id?.notIn ?? [];
          const notSingle = where?.id?.not;
          let rows = [...users.values()]
            .filter((u) => !u.deletedAt)
            .filter((u) => (notSingle ? u.id !== notSingle : true))
            .filter((u) => !notIn.includes(u.id))
            .filter((u) => u.displayName.toLowerCase().includes(q))
            .map((u) => ({
              id: u.id,
              displayName: u.displayName,
              avatarUrl: u.avatarUrl,
              isOnline: u.isOnline,
            }));
          if (typeof take === 'number') rows = rows.slice(0, take);
          return rows;
        }),
        update: jest.fn(),
      },
      friendship: {
        findUnique: jest.fn(async ({ where }: any) => {
          const key = `${where.userAId_userBId.userAId}|${where.userAId_userBId.userBId}`;
          return friendshipPairs.has(key) ? { id: 'f1' } : null;
        }),
      },
      userBlock: {
        findFirst: jest.fn(async ({ where }: any) => {
          const ors = where?.OR ?? [];
          for (const clause of ors) {
            for (const [a, b] of blockPairs) {
              if (
                (clause.initiatorId === a && clause.targetId === b) ||
                (clause.initiatorId === b && clause.targetId === a)
              ) {
                return { id: 'blk' };
              }
            }
          }
          return null;
        }),
        findMany: jest.fn(async ({ where }: any) => {
          const uid = where?.OR?.[0]?.initiatorId ?? where?.OR?.[1]?.targetId;
          return blockPairs
            .filter(([a, b]) => a === uid || b === uid)
            .map(([a, b]) => ({ initiatorId: a, targetId: b }));
        }),
      },
      userDrinkUnlock: {
        count: jest.fn(async () => 2),
        findMany: jest.fn(async () => []),
      },
      userAchievement: {
        count: jest.fn(async () => 1),
        findMany: jest.fn(async () => []),
      },
      userMission: {
        count: jest.fn(async () => 0),
      },
      drinkHistoryEntry: {
        findMany: jest.fn(async () => []),
      },
    };

    const accountDeletion = {} as any;
    const service = new UsersService(prisma, accountDeletion, {} as any);
    return { service, prisma, users };
  }

  const SENSITIVE = [
    'email',
    'emailVerified',
    'coins',
    'loginStreakDays',
    'lastLoginEpochDay',
    'streakBonusTierClaimed',
    'dailyChestClaimedDay',
  ] as const;

  it('perfil propio conserva email, coins y rachas', async () => {
    const { service } = makeHarness();
    const profile = await service.getProfile(SELF, SELF);
    expect(profile).toMatchObject({
      id: SELF,
      email: 'self@dq.test',
      emailVerified: true,
      coins: 42,
      loginStreakDays: 7,
      totalXp: 500,
      level: 3,
    });
  });

  it('perfil público ajeno omite campos sensibles y conserva stats sociales', async () => {
    const { service } = makeHarness();
    const profile = await service.getProfile(OTHER, SELF);
    expect(profile).toMatchObject({
      id: OTHER,
      displayName: 'Other',
      totalXp: 500,
      level: 3,
      drinkCount: 2,
      medalsCount: 1,
    });
    for (const key of SENSITIVE) {
      expect(profile).not.toHaveProperty(key);
    }
  });

  it('perfil privado sin amistad solo expone stub mínimo', async () => {
    const { service } = makeHarness({ friendships: [] });
    const profile = await service.getProfile(FRIEND, SELF);
    expect(profile).toEqual({
      id: FRIEND,
      displayName: 'Friend',
      profileVisibility: 'PRIVATE',
    });
    for (const key of SENSITIVE) {
      expect(profile).not.toHaveProperty(key);
    }
  });

  it('amigo puede ver perfil privado sin PII/economía', async () => {
    const { service } = makeHarness();
    const profile = await service.getProfile(FRIEND, SELF);
    expect(profile).toMatchObject({
      id: FRIEND,
      displayName: 'Friend',
      bio: 'hola',
      totalXp: 500,
    });
    for (const key of SENSITIVE) {
      expect(profile).not.toHaveProperty(key);
    }
  });

  it('bloqueo en ambos sentidos → 404 en getProfile por UUID', async () => {
    const { service } = makeHarness({
      blocks: [[SELF, BLOCKED]],
    });
    await expect(service.getProfile(BLOCKED, SELF)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.getProfile(SELF, BLOCKED)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('getSocialProfile también respeta bloqueo bilateral con 404', async () => {
    const { service } = makeHarness({
      blocks: [[BLOCKED, SELF]],
    });
    await expect(service.getSocialProfile(BLOCKED, SELF)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('getSocialProfile público no incluye email ni coins', async () => {
    const { service } = makeHarness();
    const profile = await service.getSocialProfile(OTHER, SELF);
    expect(profile).toMatchObject({ id: OTHER, isPrivate: false, level: 3 });
    for (const key of SENSITIVE) {
      expect(profile).not.toHaveProperty(key);
    }
  });

  it('búsqueda excluye usuarios bloqueados y no expone email', async () => {
    const { service } = makeHarness({
      blocks: [[SELF, BLOCKED]],
    });
    const results = await service.search('Block', SELF);
    expect(results.every((r) => r.id !== BLOCKED)).toBe(true);
    expect(results.every((r) => !('email' in r) && !('coins' in r))).toBe(true);
  });

  it('getOwnProfileWithProgress conserva email/coins del propietario', async () => {
    const { service } = makeHarness();
    const profile = await service.getOwnProfileWithProgress(SELF);
    expect(profile).toMatchObject({
      email: 'self@dq.test',
      coins: 42,
      questProgress: {},
      achievementProgress: {},
    });
  });

  it('desconocido no recibe rachas internas ni aunque el perfil sea PUBLIC', async () => {
    const { service } = makeHarness();
    const profile: any = await service.getProfile(OTHER, SELF);
    expect(profile.loginStreakDays).toBeUndefined();
    expect(profile.dailyChestClaimedDay).toBeUndefined();
    expect(profile.email).toBeUndefined();
  });

  it('SEC-7A-10: desconocido no ve presencia real (isOnline false) en perfil PUBLIC', async () => {
    const { service } = makeHarness();
    const profile: any = await service.getProfile(OTHER, SELF);
    expect(profile.isOnline).toBe(false);
  });

  it('SEC-7A-10: amigo sí ve isOnline; search no revela presencia', async () => {
    const { service } = makeHarness({
      friendships: [[SELF, OTHER]],
    });
    const profile: any = await service.getProfile(OTHER, SELF);
    expect(profile.isOnline).toBe(true);
    const results = await service.search('Other', SELF);
    expect(results.every((r) => r.isOnline === false)).toBe(true);
  });

  it('bloqueo bilateral prevalece sobre amistad y perfil PUBLIC', async () => {
    const { service } = makeHarness({
      friendships: [[SELF, BLOCKED]],
      blocks: [[SELF, BLOCKED]],
    });
    await expect(service.getProfile(BLOCKED, SELF)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.getSocialProfile(BLOCKED, SELF)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('stub privado no filtra PII por respuesta parcial', async () => {
    const { service } = makeHarness({ friendships: [] });
    const profile = await service.getProfile(FRIEND, SELF);
    expect(Object.keys(profile).sort()).toEqual(
      ['displayName', 'id', 'profileVisibility'].sort(),
    );
    const social = await service.getSocialProfile(FRIEND, SELF);
    expect(Object.keys(social).sort()).toEqual(
      ['displayName', 'id', 'isPrivate', 'profileVisibility'].sort(),
    );
    for (const key of SENSITIVE) {
      expect(social).not.toHaveProperty(key);
    }
  });

  it('proyección pública es allowlist (sin spread de PROFILE_SELECT)', async () => {
    const { service } = makeHarness();
    const profile = await service.getProfile(OTHER, SELF);
    const keys = Object.keys(profile);
    for (const key of SENSITIVE) {
      expect(keys).not.toContain(key);
    }
    expect(keys).toEqual(
      expect.arrayContaining([
        'id',
        'displayName',
        'bio',
        'avatarUrl',
        'profileVisibility',
        'isOnline',
        'totalXp',
        'level',
        'createdAt',
      ]),
    );
  });

  it('cuenta eliminada no reaparece en search ni getProfile', async () => {
    const { service } = makeHarness();
    await expect(service.getProfile(DELETED, SELF)).rejects.toBeInstanceOf(NotFoundException);
    const results = await service.search('Deleted', SELF);
    expect(results.every((r) => r.id !== DELETED)).toBe(true);
    expect(results).toHaveLength(0);
  });

  it('ADMIN vía getProfile no eleva a email ajeno (solo rutas admin)', async () => {
    const { service } = makeHarness();
    const profile = await service.getProfile(OTHER, ADMIN);
    expect(profile).not.toHaveProperty('email');
    expect(profile).not.toHaveProperty('coins');
    expect(profile).toMatchObject({ id: OTHER, displayName: 'Other' });
  });

  it('search aplica notIn de bloqueados antes del take', async () => {
    const { service, prisma } = makeHarness({
      blocks: [[SELF, BLOCKED]],
    });
    await service.search('Block', SELF);
    expect(prisma.userBlock.findMany).toHaveBeenCalled();
    const findManyArg = prisma.user.findMany.mock.calls[0][0];
    expect(findManyArg.where.id.notIn).toEqual(expect.arrayContaining([SELF, BLOCKED]));
    expect(findManyArg.take).toBe(20);
  });
});

import {
  BarDeletionAssistanceStatus,
  Role,
  SubscriptionStatus,
} from '@prisma/client';

export const SA_1_ID = '00000000-0000-4000-8000-000000000001';
export const SA_2_ID = '00000000-0000-4000-8000-000000000002';
export const ADMIN_1_ID = '00000000-0000-4000-8000-000000000011';
export const ADMIN_2_ID = '00000000-0000-4000-8000-000000000012';
export const USER_1_ID = '00000000-0000-4000-8000-000000000021';
export const USER_2_ID = '00000000-0000-4000-8000-000000000022';
export const BAR_OWNER_ID = '00000000-0000-4000-8000-000000000031';
export const ORPHAN_BAR_USER_ID = '00000000-0000-4000-8000-000000000032';
export const MISSING_USER_ID = '00000000-0000-4000-8000-000000000099';

export interface MockUserRow {
  id: string;
  email: string;
  passwordHash: string;
  displayName: string;
  role: Role;
  securityVersion: number;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface MockRefreshTokenRow {
  id: string;
  userId: string;
  familyId: string;
  tokenHash: string;
  expiresAt: Date;
  revokedAt: Date | null;
  replacedById: string | null;
  createdAt: Date;
}

export interface MockBarRow {
  id: string;
  ownerUserId: string | null;
  businessName: string;
  isActive: boolean;
  deletedAt: Date | null;
  subscription: {
    id: string;
    status: SubscriptionStatus;
    stripeCustomerId: string | null;
    stripeSubscriptionId: string | null;
  } | null;
}

export interface MockAssistanceRow {
  id: string;
  userId: string;
  barId: string;
  status: BarDeletionAssistanceStatus;
}

export function makeUserRow(
  overrides: Partial<MockUserRow> & Pick<MockUserRow, 'id' | 'role'>,
): MockUserRow {
  const now = new Date('2026-12-07T10:00:00.000Z');
  return {
    email: `user-${overrides.id.slice(-4)}@example.test`,
    passwordHash: '$2b$10$secret_hash_must_never_leak',
    displayName: `Display ${overrides.id.slice(-4)}`,
    securityVersion: 2,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function projectUser(row: MockUserRow, select?: Record<string, boolean>) {
  if (!select) return { ...row };
  const out: Record<string, unknown> = {};
  for (const [k, enabled] of Object.entries(select)) {
    if (enabled && k in row) {
      out[k] = (row as unknown as Record<string, unknown>)[k];
    }
  }
  return out;
}

/**
 * Mock transaccional en memoria con cola real de `pg_advisory_xact_lock`,
 * soporte de CAS en `user.updateMany` y rollback completo ante cualquier excepción.
 */
export function createStatefulAdminPrismaMock(seed?: {
  users?: MockUserRow[];
  refreshTokens?: MockRefreshTokenRow[];
  bars?: MockBarRow[];
  assistanceRequests?: MockAssistanceRow[];
}) {
  let users = new Map<string, MockUserRow>(
    (seed?.users ?? []).map((u) => [u.id, { ...u }]),
  );
  let refreshTokens = new Map<string, MockRefreshTokenRow>(
    (seed?.refreshTokens ?? []).map((t) => [t.id, { ...t }]),
  );
  let bars = new Map<string, MockBarRow>(
    (seed?.bars ?? []).map((b) => [b.id, { ...b, subscription: b.subscription ? { ...b.subscription } : null }]),
  );
  let assistanceRequests = new Map<string, MockAssistanceRow>(
    (seed?.assistanceRequests ?? []).map((a) => [a.id, { ...a }]),
  );

  // Async mutex map simulating PostgreSQL transaction-scoped advisory locks
  const lockChains = new Map<string, Promise<void>>();

  const acquireLock = async (key: string): Promise<() => void> => {
    const previous = lockChains.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => current);
    lockChains.set(key, chained);
    await previous;
    return () => {
      release();
    };
  };

  const writeSpies = {
    userUpdate: jest.fn(),
    userUpdateMany: jest.fn(),
    userCreate: jest.fn(),
    userDelete: jest.fn(),
    refreshTokenUpdateMany: jest.fn(),
    refreshTokenCreate: jest.fn(),
    refreshTokenUpdate: jest.fn(),
    barUpdate: jest.fn(),
  };

  const hooks: {
    onBeforeRefreshRevoke?: () => Promise<void> | void;
    onBeforeUserUpdateMany?: (state: { users: Map<string, MockUserRow> }) => Promise<void> | void;
  } = {};

  const buildModelApi = (
    getState: () => {
      users: Map<string, MockUserRow>;
      refreshTokens: Map<string, MockRefreshTokenRow>;
      bars: Map<string, MockBarRow>;
      assistanceRequests: Map<string, MockAssistanceRow>;
    },
    releaseCollectors?: Array<() => void>,
  ) => ({
    $executeRaw: jest.fn(async (_strings: TemplateStringsArray, ...values: unknown[]) => {
      const key = String(values[0] ?? 'global');
      if (releaseCollectors) {
        const release = await acquireLock(key);
        releaseCollectors.push(release);
      }
      return 1;
    }),
    user: {
      findFirst: jest.fn(async ({ where, select }: any) => {
        const state = getState();
        for (const row of state.users.values()) {
          if (where?.id && row.id !== where.id) continue;
          if (where?.deletedAt === null && row.deletedAt !== null) continue;
          if (where?.role && row.role !== where.role) continue;
          return projectUser(row, select);
        }
        return null;
      }),
      findMany: jest.fn(async ({ where, select }: any) => {
        const state = getState();
        const list: unknown[] = [];
        for (const row of state.users.values()) {
          if (where?.role && row.role !== where.role) continue;
          if (where?.deletedAt === null && row.deletedAt !== null) continue;
          list.push(projectUser(row, select));
        }
        return list;
      }),
      count: jest.fn(async ({ where }: any = {}) => {
        const state = getState();
        let count = 0;
        for (const row of state.users.values()) {
          if (where?.role && row.role !== where.role) continue;
          if (where?.deletedAt === null && row.deletedAt !== null) continue;
          if (where?.id?.not && row.id === where.id.not) continue;
          count += 1;
        }
        return count;
      }),
      update: (...args: any[]) => writeSpies.userUpdate(...args),
      updateMany: (...args: any[]) => writeSpies.userUpdateMany(...args),
      create: writeSpies.userCreate,
      delete: writeSpies.userDelete,
    },
    refreshToken: {
      findFirst: jest.fn(async ({ where, include, select }: any) => {
        const state = getState();
        for (const row of state.refreshTokens.values()) {
          if (where?.id && row.id !== where.id) continue;
          if (where?.tokenHash && row.tokenHash !== where.tokenHash) continue;
          if (where?.familyId && row.familyId !== where.familyId) continue;
          if (where?.userId && row.userId !== where.userId) continue;
          if (where?.revokedAt === null && row.revokedAt) continue;
          if (where?.expiresAt?.gt && row.expiresAt <= where.expiresAt.gt) continue;
          const base: Record<string, unknown> = { ...row };
          if (include?.user) {
            const u = state.users.get(row.userId);
            base.user = u ? projectUser(u, include.user.select) : null;
          }
          if (select) {
            const out: Record<string, unknown> = {};
            for (const key of Object.keys(select)) {
              if (select[key]) out[key] = base[key];
            }
            return out;
          }
          return base;
        }
        return null;
      }),
      updateMany: (...args: any[]) => writeSpies.refreshTokenUpdateMany(...args),
      create: writeSpies.refreshTokenCreate,
      update: writeSpies.refreshTokenUpdate,
    },
    bar: {
      findFirst: jest.fn(async ({ where, select }: any) => {
        const state = getState();
        for (const row of state.bars.values()) {
          if (where?.ownerUserId !== undefined && row.ownerUserId !== where.ownerUserId) {
            continue;
          }
          if (where?.deletedAt === null && row.deletedAt !== null) continue;
          if (where?.isActive !== undefined && row.isActive !== where.isActive) continue;
          if (!select) return { ...row };
          const out: Record<string, unknown> = {};
          if (select.id) out.id = row.id;
          if (select.subscription) {
            out.subscription = row.subscription ? { ...row.subscription } : null;
          }
          return out;
        }
        return null;
      }),
      update: writeSpies.barUpdate,
    },
    barDeletionAssistanceRequest: {
      findFirst: jest.fn(async ({ where }: any) => {
        const state = getState();
        for (const row of state.assistanceRequests.values()) {
          if (where?.userId && row.userId !== where.userId) continue;
          if (where?.status?.in && !where.status.in.includes(row.status)) continue;
          return { id: row.id };
        }
        return null;
      }),
    },
  });

  let activeStateGetter = () => ({ users, refreshTokens, bars, assistanceRequests });

  writeSpies.userUpdate.mockImplementation(async ({ where, data, select }: any) => {
    const state = activeStateGetter();
    const row = state.users.get(where.id);
    if (!row) throw new Error('Record not found');
    const next: MockUserRow = {
      ...row,
      ...(data.role !== undefined ? { role: data.role } : {}),
      ...(data.securityVersion?.increment
        ? { securityVersion: row.securityVersion + data.securityVersion.increment }
        : {}),
      updatedAt: new Date(),
    };
    state.users.set(row.id, next);
    return projectUser(next, select);
  });

  writeSpies.userUpdateMany.mockImplementation(async ({ where, data }: any) => {
    const state = activeStateGetter();
    if (hooks.onBeforeUserUpdateMany) {
      await hooks.onBeforeUserUpdateMany(state);
    }
    let count = 0;
    for (const row of state.users.values()) {
      if (where?.id && row.id !== where.id) continue;
      if (where?.deletedAt === null && row.deletedAt !== null) continue;
      if (where?.role && row.role !== where.role) continue;
      if (where?.securityVersion !== undefined && row.securityVersion !== where.securityVersion) {
        continue;
      }
      const next: MockUserRow = {
        ...row,
        ...(data.role !== undefined ? { role: data.role } : {}),
        ...(data.securityVersion?.increment
          ? { securityVersion: row.securityVersion + data.securityVersion.increment }
          : {}),
        updatedAt: new Date(),
      };
      state.users.set(row.id, next);
      count += 1;
    }
    return { count };
  });

  writeSpies.refreshTokenUpdateMany.mockImplementation(async ({ where, data }: any) => {
    const state = activeStateGetter();
    if (hooks.onBeforeRefreshRevoke) {
      await hooks.onBeforeRefreshRevoke();
    }
    let count = 0;
    for (const row of state.refreshTokens.values()) {
      if (where?.id && row.id !== where.id) continue;
      if (where?.userId && row.userId !== where.userId) continue;
      if (where?.familyId && row.familyId !== where.familyId) continue;
      if (where?.revokedAt === null && row.revokedAt !== null) continue;
      state.refreshTokens.set(row.id, {
        ...row,
        ...(data.revokedAt !== undefined ? { revokedAt: data.revokedAt } : {}),
      });
      count += 1;
    }
    return { count };
  });

  writeSpies.userDelete.mockImplementation(async ({ where }: any) => {
    const state = activeStateGetter();
    const row = state.users.get(where.id);
    if (!row) throw new Error('Record not found');
    state.users.delete(where.id);
    return row;
  });

  const rootApi = buildModelApi(() => ({ users, refreshTokens, bars, assistanceRequests }));

  const prisma = {
    ...rootApi,
    $transaction: jest.fn(async (fn: (tx: any) => Promise<any>) => {
      const releases: Array<() => void> = [];
      try {
        // Clone state AFTER lock acquisition? Wait: lock is acquired inside `fn(tx)`.
        // Using a proxy-backed state that clones from committed state right after locks or on start,
        // wait: if two TXs enter `$transaction` concurrently and TX2 waits on `acquireLock` inside `fn`,
        // TX2 must read `users` AFTER TX1 commits! So `tx` operates on a transactional working copy
        // initialized lazily after locks or committed atomically!
        type WorkingState = {
          users: Map<string, MockUserRow>;
          refreshTokens: Map<string, MockRefreshTokenRow>;
          bars: Map<string, MockBarRow>;
          assistanceRequests: Map<string, MockAssistanceRow>;
        };
        let working = null as WorkingState | null;

        const ensureWorking = (): WorkingState => {
          if (!working) {
            working = {
              users: new Map([...users.entries()].map(([k, v]) => [k, { ...v }])),
              refreshTokens: new Map(
                [...refreshTokens.entries()].map(([k, v]) => [k, { ...v }]),
              ),
              bars: new Map(
                [...bars.entries()].map(([k, v]) => [
                  k,
                  { ...v, subscription: v.subscription ? { ...v.subscription } : null },
                ]),
              ),
              assistanceRequests: new Map(
                [...assistanceRequests.entries()].map(([k, v]) => [k, { ...v }]),
              ),
            };
          }
          return working;
        };

        const txApi = {
          $executeRaw: jest.fn(async (_strings: TemplateStringsArray, ...values: unknown[]) => {
            const key = String(values[0] ?? 'global');
            const release = await acquireLock(key);
            releases.push(release);
            return 1;
          }),
          get user() {
            activeStateGetter = ensureWorking;
            return buildModelApi(ensureWorking).user;
          },
          get refreshToken() {
            activeStateGetter = ensureWorking;
            return buildModelApi(ensureWorking).refreshToken;
          },
          get bar() {
            activeStateGetter = ensureWorking;
            return buildModelApi(ensureWorking).bar;
          },
          get barDeletionAssistanceRequest() {
            activeStateGetter = ensureWorking;
            return buildModelApi(ensureWorking).barDeletionAssistanceRequest;
          },
          // SEC-7A-09: setUserRole purga FCM en la misma TX; mock no-op suficiente para política de roles.
          deviceToken: {
            deleteMany: jest.fn(async () => ({ count: 0 })),
          },
        };

        const result = await fn(txApi);
        const committed = working as WorkingState | null;
        if (committed) {
          users = committed.users;
          refreshTokens = committed.refreshTokens;
          bars = committed.bars;
          assistanceRequests = committed.assistanceRequests;
        }
        return result;
      } finally {
        activeStateGetter = () => ({ users, refreshTokens, bars, assistanceRequests });
        for (const release of releases.reverse()) {
          release();
        }
      }
    }),
    __state: {
      getUser: (id: string) => users.get(id),
      setUser: (row: MockUserRow) => users.set(row.id, { ...row }),
      getRefreshTokensForUser: (userId: string) =>
        [...refreshTokens.values()].filter((t) => t.userId === userId),
    },
    __spies: writeSpies,
    __hooks: hooks,
  };

  return prisma;
}

export function expectZeroDataWrites(
  prisma: ReturnType<typeof createStatefulAdminPrismaMock>,
) {
  expect(prisma.__spies.userUpdate).not.toHaveBeenCalled();
  expect(prisma.__spies.userUpdateMany).not.toHaveBeenCalled();
  expect(prisma.__spies.userCreate).not.toHaveBeenCalled();
  expect(prisma.__spies.userDelete).not.toHaveBeenCalled();
  expect(prisma.__spies.refreshTokenUpdateMany).not.toHaveBeenCalled();
  expect(prisma.__spies.refreshTokenCreate).not.toHaveBeenCalled();
  expect(prisma.__spies.refreshTokenUpdate).not.toHaveBeenCalled();
  expect(prisma.__spies.barUpdate).not.toHaveBeenCalled();
}

import {
  clearUserOnline,
  markSocketOnline,
  onlinePresenceSetKey,
  onlineSocketMarkerKey,
  PRESENCE_ONLINE_TTL_SECONDS,
  pruneStaleOnlineMembers,
  removeSocketOnline,
  renewSocketOnline,
} from './online-presence.util';

function createMemoryRedis() {
  const kv = new Map<string, string>();
  const sets = new Map<string, Set<string>>();
  const expires = new Map<string, number>();

  const client = {
    sadd: jest.fn(async (key: string, ...members: string[]) => {
      const s = sets.get(key) ?? new Set<string>();
      for (const m of members) s.add(m);
      sets.set(key, s);
      return members.length;
    }),
    srem: jest.fn(async (key: string, ...members: string[]) => {
      const s = sets.get(key);
      if (!s) return 0;
      let n = 0;
      for (const m of members) if (s.delete(m)) n += 1;
      if (s.size === 0) sets.delete(key);
      return n;
    }),
    scard: jest.fn(async (key: string) => sets.get(key)?.size ?? 0),
    smembers: jest.fn(async (key: string) => [...(sets.get(key) ?? new Set())]),
    expire: jest.fn(async (key: string, seconds: number) => {
      expires.set(key, seconds);
      return 1;
    }),
    set: jest.fn(async (key: string, val: string, ...args: unknown[]) => {
      kv.set(key, val);
      if (args[0] === 'EX' && typeof args[1] === 'number') {
        expires.set(key, args[1]);
      }
      return 'OK';
    }),
    del: jest.fn(async (...keys: string[]) => {
      let n = 0;
      for (const key of keys) {
        if (kv.delete(key) || sets.delete(key)) n += 1;
        expires.delete(key);
      }
      return n;
    }),
    exists: jest.fn(async (...keys: string[]) => {
      let n = 0;
      for (const key of keys) {
        if (kv.has(key) || sets.has(key)) n += 1;
      }
      return n;
    }),
    pipeline: jest.fn(() => {
      const ops: Array<() => Promise<[Error | null, unknown]>> = [];
      const pipe = {
        exists: (key: string) => {
          ops.push(async () => [null, await client.exists(key)]);
          return pipe;
        },
        exec: async () => {
          const out: Array<[Error | null, unknown]> = [];
          for (const op of ops) out.push(await op());
          return out;
        },
      };
      return pipe;
    }),
    __kv: kv,
    __sets: sets,
    __expires: expires,
  };

  return client;
}

describe('online-presence.util (SEC-7A-15)', () => {
  const userId = 'user-1';

  it('markSocketOnline fija TTL y marcador por socket', async () => {
    const redis = createMemoryRedis();
    await markSocketOnline(redis, userId, 'sock-a');
    expect(redis.__sets.get(onlinePresenceSetKey(userId))?.has('sock-a')).toBe(true);
    expect(redis.__kv.get(onlineSocketMarkerKey(userId, 'sock-a'))).toBe('1');
    expect(redis.__expires.get(onlinePresenceSetKey(userId))).toBe(PRESENCE_ONLINE_TTL_SECONDS);
    expect(redis.__expires.get(onlineSocketMarkerKey(userId, 'sock-a'))).toBe(
      PRESENCE_ONLINE_TTL_SECONDS,
    );
  });

  it('múltiples dispositivos coexisten; remove no tumba el otro', async () => {
    const redis = createMemoryRedis();
    await markSocketOnline(redis, userId, 'sock-a');
    await markSocketOnline(redis, userId, 'sock-b');
    await removeSocketOnline(redis, userId, 'sock-a');
    expect(redis.__sets.get(onlinePresenceSetKey(userId))?.has('sock-b')).toBe(true);
    expect(redis.__sets.get(onlinePresenceSetKey(userId))?.has('sock-a')).toBe(false);
    expect(redis.__kv.has(onlineSocketMarkerKey(userId, 'sock-a'))).toBe(false);
  });

  it('poda sockets muertos cuyo marcador expiró (caída de instancia)', async () => {
    const redis = createMemoryRedis();
    await markSocketOnline(redis, userId, 'alive');
    await markSocketOnline(redis, userId, 'dead');
    // Simula expiración del marcador del socket muerto
    redis.__kv.delete(onlineSocketMarkerKey(userId, 'dead'));
    const pruned = await pruneStaleOnlineMembers(redis, userId);
    expect(pruned).toBe(1);
    expect(redis.__sets.get(onlinePresenceSetKey(userId))?.has('dead')).toBe(false);
    expect(redis.__sets.get(onlinePresenceSetKey(userId))?.has('alive')).toBe(true);
  });

  it('renew renueva TTL sin dejar huérfanos indefinidos', async () => {
    const redis = createMemoryRedis();
    await markSocketOnline(redis, userId, 'alive');
    redis.__sets.get(onlinePresenceSetKey(userId))!.add('ghost');
    await renewSocketOnline(redis, userId, 'alive');
    expect(redis.__sets.get(onlinePresenceSetKey(userId))?.has('ghost')).toBe(false);
    expect(redis.__expires.get(onlinePresenceSetKey(userId))).toBe(PRESENCE_ONLINE_TTL_SECONDS);
  });

  it('clearUserOnline elimina set y marcadores', async () => {
    const redis = createMemoryRedis();
    await markSocketOnline(redis, userId, 'sock-a');
    await clearUserOnline(redis, userId);
    expect(redis.__sets.has(onlinePresenceSetKey(userId))).toBe(false);
    expect(redis.__kv.has(onlineSocketMarkerKey(userId, 'sock-a'))).toBe(false);
  });

  it('SET legacy sin marcadores: no poda masiva; solo EXPIRE (deploy/rollback)', async () => {
    const redis = createMemoryRedis();
    // Formato antiguo: solo SADD, sin online_sock:*
    await redis.sadd(onlinePresenceSetKey(userId), 'legacy-sock');
    const pruned = await pruneStaleOnlineMembers(redis, userId);
    expect(pruned).toBe(0);
    expect(redis.__sets.get(onlinePresenceSetKey(userId))?.has('legacy-sock')).toBe(true);
    expect(redis.__expires.get(onlinePresenceSetKey(userId))).toBe(PRESENCE_ONLINE_TTL_SECONDS);
  });

  it('formato mixto: conserva marcados y poda huérfanos sin marcador', async () => {
    const redis = createMemoryRedis();
    await markSocketOnline(redis, userId, 'alive');
    redis.__sets.get(onlinePresenceSetKey(userId))!.add('ghost-unmarked');
    const pruned = await pruneStaleOnlineMembers(redis, userId);
    expect(pruned).toBe(1);
    expect(redis.__sets.get(onlinePresenceSetKey(userId))?.has('alive')).toBe(true);
    expect(redis.__sets.get(onlinePresenceSetKey(userId))?.has('ghost-unmarked')).toBe(false);
  });
});

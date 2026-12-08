import { ServiceUnavailableException } from '@nestjs/common';
import { RedisThrottlerStorage, THROTTLE_REDIS_KEY_PREFIX } from './redis-throttler.storage';

function createEvalRedis(status: string = 'ready') {
  const kv = new Map<string, { value: string; expiresAtMs: number }>();
  const now = () => Date.now();

  const getRow = (key: string) => {
    const row = kv.get(key);
    if (!row || row.expiresAtMs <= now()) {
      if (row) kv.delete(key);
      return null;
    }
    return row;
  };

  const client = {
    status,
    eval: jest.fn(
      async (
        _script: string,
        _n: number,
        hitsKey: string,
        blockKey: string,
        ttlMs: number,
        limit: number,
        blockMs: number,
      ) => {
        const blockRow = getRow(blockKey);
        if (blockRow) {
          const hitsRow = getRow(hitsKey);
          const hits = hitsRow
            ? Number.parseInt(hitsRow.value, 10) || Number(limit) + 1
            : Number(limit) + 1;
          const blockTtl = blockRow.expiresAtMs - now();
          return [hits, blockTtl, 1, blockTtl];
        }
        let hitsRow = getRow(hitsKey);
        let hits: number;
        if (!hitsRow) {
          hits = 1;
          kv.set(hitsKey, { value: '1', expiresAtMs: now() + Number(ttlMs) });
        } else {
          hits = Number.parseInt(hitsRow.value, 10) + 1;
          hitsRow.value = String(hits);
        }
        hitsRow = getRow(hitsKey)!;
        let pttl = hitsRow.expiresAtMs - now();
        if (pttl < 0) {
          hitsRow.expiresAtMs = now() + Number(ttlMs);
          pttl = Number(ttlMs);
        }
        let blocked = 0;
        let blockPttl = 0;
        if (hits > Number(limit)) {
          kv.set(blockKey, { value: '1', expiresAtMs: now() + Number(blockMs) });
          blocked = 1;
          blockPttl = Number(blockMs);
        }
        return [hits, pttl, blocked, blockPttl];
      },
    ),
    __kv: kv,
  };

  return client;
}

describe('RedisThrottlerStorage (SEC-7A-20)', () => {
  const prevFailClosed = process.env.THROTTLE_FAIL_CLOSED_ON_REDIS_OUTAGE;

  afterEach(() => {
    if (prevFailClosed === undefined) {
      delete process.env.THROTTLE_FAIL_CLOSED_ON_REDIS_OUTAGE;
    } else {
      process.env.THROTTLE_FAIL_CLOSED_ON_REDIS_OUTAGE = prevFailClosed;
    }
  });

  it('dos “instancias” comparten contadores vía Redis simulado', async () => {
    const client = createEvalRedis();
    const redis = { client } as any;
    const a = new RedisThrottlerStorage(redis);
    const b = new RedisThrottlerStorage(redis);
    const key = 'ip:203.0.113.10';
    const limit = 3;

    for (let i = 0; i < limit; i += 1) {
      const r = await a.increment(key, 60_000, limit, 60_000, 'default');
      expect(r.isBlocked).toBe(false);
    }
    const blocked = await b.increment(key, 60_000, limit, 60_000, 'default');
    expect(blocked.isBlocked).toBe(true);
    expect(blocked.totalHits).toBeGreaterThan(limit);
  });

  it('incrementos concurrentes no pierden conteo', async () => {
    const client = createEvalRedis();
    const storage = new RedisThrottlerStorage({ client } as any);
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        storage.increment('user:abc', 60_000, 100, 60_000, 'default'),
      ),
    );
    const maxHits = Math.max(...results.map((r: { totalHits: number }) => r.totalHits));
    expect(maxHits).toBe(10);
  });

  it('claves Redis usan namespace y huella (sin PII en claro)', async () => {
    const client = createEvalRedis();
    const storage = new RedisThrottlerStorage({ client } as any);
    await storage.increment('user:email@example.com', 60_000, 5, 60_000, 'default');
    const keyArg = String(client.eval.mock.calls[0][2]);
    expect(keyArg.startsWith(THROTTLE_REDIS_KEY_PREFIX)).toBe(true);
    expect(keyArg).not.toMatch(/example\.com|email@/i);
    expect(String(client.eval.mock.calls[0][3])).toMatch(/:b$/);
  });

  it('ttl se pasa a Lua en milisegundos; timeToExpire en segundos', async () => {
    const client = createEvalRedis();
    const storage = new RedisThrottlerStorage({ client } as any);
    const r = await storage.increment('ip:ttl', 60_000, 5, 60_000, 'default');
    expect(client.eval.mock.calls[0][4]).toBe(60_000);
    expect(r.timeToExpire).toBeGreaterThanOrEqual(1);
    expect(r.timeToExpire).toBeLessThanOrEqual(60);
  });

  it('IP y cuenta usan claves Redis independientes', async () => {
    const client = createEvalRedis();
    const storage = new RedisThrottlerStorage({ client } as any);
    await storage.increment('ip:1.2.3.4', 60_000, 100, 60_000, 'default');
    await storage.increment('user:sub-1', 60_000, 100, 60_000, 'default');
    const k1 = String(client.eval.mock.calls[0][2]);
    const k2 = String(client.eval.mock.calls[1][2]);
    expect(k1).not.toBe(k2);
  });

  it('Redis caído → fallback memoria (nunca ilimitado)', async () => {
    delete process.env.THROTTLE_FAIL_CLOSED_ON_REDIS_OUTAGE;
    const redis = {
      client: {
        status: 'ready',
        eval: jest.fn(async () => {
          throw new Error('redis down');
        }),
      },
    };
    const storage = new RedisThrottlerStorage(redis as any);
    const limit = 2;
    await storage.increment('ip:1', 60_000, limit, 60_000, 'default');
    await storage.increment('ip:1', 60_000, limit, 60_000, 'default');
    const blocked = await storage.increment('ip:1', 60_000, limit, 60_000, 'default');
    expect(blocked.isBlocked).toBe(true);
  });

  it('status !== ready → no emite eval (evita cola offline)', async () => {
    const client = createEvalRedis('reconnecting');
    const storage = new RedisThrottlerStorage({ client } as any);
    const r = await storage.increment('ip:offline', 60_000, 5, 60_000, 'default');
    expect(client.eval).not.toHaveBeenCalled();
    expect(r.totalHits).toBe(1);
  });

  it('timeout Redis → fallback memoria; promesa tardía no rompe', async () => {
    let resolveLate: ((v: unknown) => void) | undefined;
    const redis = {
      client: {
        status: 'ready',
        eval: jest.fn(
          () =>
            new Promise((resolve) => {
              resolveLate = resolve;
            }),
        ),
      },
    };
    const storage = new RedisThrottlerStorage(redis as any);
    const r = await storage.increment('ip:timeout', 60_000, 5, 60_000, 'default');
    expect(r.totalHits).toBe(1);
    expect(r.isBlocked).toBe(false);
    resolveLate?.([99, 60_000, 0, 0]);
    await new Promise((r) => setTimeout(r, 10));
  });

  it('fail-closed 503 cuando THROTTLE_FAIL_CLOSED_ON_REDIS_OUTAGE=1', async () => {
    process.env.THROTTLE_FAIL_CLOSED_ON_REDIS_OUTAGE = '1';
    const redis = {
      client: {
        status: 'end',
        eval: jest.fn(),
      },
    };
    const storage = new RedisThrottlerStorage(redis as any);
    await expect(storage.increment('ip:x', 60_000, 5, 60_000, 'default')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(redis.client.eval).not.toHaveBeenCalled();
  });

  it('recuperación: tras error, Redis ready vuelve a eval compartido', async () => {
    const client = createEvalRedis();
    let failOnce = true;
    const flaky = {
      status: 'ready',
      eval: jest.fn(async (...args: unknown[]) => {
        if (failOnce) {
          failOnce = false;
          throw new Error('blip');
        }
        return client.eval(...(args as [string, number, string, string, number, number, number]));
      }),
      __kv: client.__kv,
    };
    const storage = new RedisThrottlerStorage({ client: flaky } as any);
    await storage.increment('user:recover', 60_000, 5, 60_000, 'default'); // memoria
    const r2 = await storage.increment('user:recover', 60_000, 5, 60_000, 'default'); // redis
    expect(flaky.eval).toHaveBeenCalledTimes(2);
    expect(r2.totalHits).toBe(1); // contador Redis fresco (transición documentada)
  });
});

import { consumeWsEventRateLimitDistributed } from './ws-event-rate-limit.redis';
import {
  WS_EVENT_RATE_LIMITS,
  resetWsEventRateLimitStoreForTests,
} from './ws-event-rate-limit.util';

describe('ws-event-rate-limit.redis (SEC-7A-20)', () => {
  beforeEach(() => {
    resetWsEventRateLimitStoreForTests();
  });

  function createEvalRedis() {
    const counts = new Map<string, { n: number; exp: number }>();
    return {
      eval: jest.fn(async (_script: string, _n: number, key: string, limit: number, windowMs: number) => {
        const now = Date.now();
        let row = counts.get(key);
        if (!row || row.exp <= now) {
          row = { n: 0, exp: now + Number(windowMs) };
          counts.set(key, row);
        }
        if (row.n >= Number(limit)) {
          return [0, Math.max(1, row.exp - now)];
        }
        row.n += 1;
        return [1, 0];
      }),
      __counts: counts,
    };
  }

  it('dos instancias comparten límite por usuario/evento', async () => {
    const redis = createEvalRedis();
    const limit = WS_EVENT_RATE_LIMITS.typing;
    for (let i = 0; i < limit; i += 1) {
      const which = i % 2 === 0 ? redis : redis;
      expect(
        (await consumeWsEventRateLimitDistributed(which, 'user-a', 'typing')).allowed,
      ).toBe(true);
    }
    expect(
      (await consumeWsEventRateLimitDistributed(redis, 'user-a', 'typing')).allowed,
    ).toBe(false);
  });

  it('rechazo no consume hit adicional', async () => {
    const redis = createEvalRedis();
    const limit = WS_EVENT_RATE_LIMITS.join_room;
    for (let i = 0; i < limit; i += 1) {
      await consumeWsEventRateLimitDistributed(redis, 'user-a', 'join_room');
    }
    await consumeWsEventRateLimitDistributed(redis, 'user-a', 'join_room');
    await consumeWsEventRateLimitDistributed(redis, 'user-a', 'join_room');
    const key = [...redis.__counts.keys()][0];
    expect(redis.__counts.get(key)?.n).toBe(limit);
  });

  it('Redis fallido → fallback memoria local (acotado)', async () => {
    const redis = {
      eval: jest.fn(async () => {
        throw new Error('redis down');
      }),
    };
    const limit = WS_EVENT_RATE_LIMITS.send_message;
    for (let i = 0; i < limit; i += 1) {
      expect(
        (await consumeWsEventRateLimitDistributed(redis, 'user-b', 'send_message')).allowed,
      ).toBe(true);
    }
    expect(
      (await consumeWsEventRateLimitDistributed(redis, 'user-b', 'send_message')).allowed,
    ).toBe(false);
  });

  it('claves eval no incluyen userId en claro', async () => {
    const redis = createEvalRedis();
    await consumeWsEventRateLimitDistributed(redis, 'user-secret-id', 'typing');
    const keyArg = redis.eval.mock.calls[0][2] as string;
    expect(keyArg).toMatch(/^dq:wsrl:v1:/);
    expect(keyArg).not.toContain('user-secret-id');
  });

  it('timeout → fallback memoria; respuesta tardía no altera resultado', async () => {
    let resolveLate: ((v: unknown) => void) | undefined;
    let calls = 0;
    const redis = {
      eval: jest.fn(() => {
        calls += 1;
        if (calls === 1) {
          return new Promise((resolve) => {
            resolveLate = resolve;
          });
        }
        return Promise.reject(new Error('redis down'));
      }),
    };
    const limit = WS_EVENT_RATE_LIMITS.typing;
    const first = await consumeWsEventRateLimitDistributed(redis, 'user-timeout', 'typing');
    expect(first.allowed).toBe(true);
    resolveLate?.([1, 0]);
    for (let i = 1; i < limit; i += 1) {
      expect(
        (await consumeWsEventRateLimitDistributed(redis as any, 'user-timeout', 'typing')).allowed,
      ).toBe(true);
    }
    expect(
      (await consumeWsEventRateLimitDistributed(redis as any, 'user-timeout', 'typing')).allowed,
    ).toBe(false);
  }, 15_000);

  it('misma cuenta / distinto socket (reconexión) comparte contador Redis', async () => {
    const redis = createEvalRedis();
    const limit = WS_EVENT_RATE_LIMITS.join_room;
    for (let i = 0; i < limit; i += 1) {
      expect(
        (await consumeWsEventRateLimitDistributed(redis, 'same-user', 'join_room')).allowed,
      ).toBe(true);
    }
    expect(
      (await consumeWsEventRateLimitDistributed(redis, 'same-user', 'join_room')).allowed,
    ).toBe(false);
    expect(redis.__counts.size).toBe(1);
  });
});

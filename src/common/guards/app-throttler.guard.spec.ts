import { ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { sign } from 'jsonwebtoken';
import { AppThrottlerGuard } from './app-throttler.guard';

const ACCESS_SECRET = 'test_access_secret_value_32chars_min!!';

function mockContext(req: Record<string, unknown>) {
  const resHeaders: Record<string, unknown> = {};
  return {
    getHandler: () => function login() {},
    getClass: () => class AuthController {},
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => ({
        header: (k: string, v: unknown) => {
          resHeaders[k] = v;
        },
      }),
    }),
  } as unknown as ExecutionContext;
}

describe('AppThrottlerGuard (SEC-7A-04 límites independientes)', () => {
  function buildGuard(storageHits: Map<string, number>) {
    const storage = {
      increment: jest.fn(async (key: string, _ttl: number, limit: number) => {
        const next = (storageHits.get(key) ?? 0) + 1;
        storageHits.set(key, next);
        const isBlocked = next > limit;
        return {
          totalHits: next,
          timeToExpire: 30,
          isBlocked,
          timeToBlockExpire: 30,
        };
      }),
    };
    const config = {
      get: (k: string) => {
        if (k === 'app.trustProxyHops') return 0;
        if (k === 'auth.accessSecret') return ACCESS_SECRET;
        return undefined;
      },
    } as unknown as ConfigService;

    const guard = new AppThrottlerGuard(
      { throttlers: [{ ttl: 60_000, limit: 3 }] } as any,
      storage as any,
      new Reflector(),
      config,
    );
    (guard as any).throttlers = [{ name: 'default', ttl: 60_000, limit: 3 }];
    (guard as any).commonOptions = {
      generateKey: (_ctx: unknown, suffix: string, name: string) =>
        `k:${name}:${suffix}`,
      getTracker: async () => 'unused',
    };
    return { guard, storage };
  }

  it('cambiar email no evade límite por IP', async () => {
    const hits = new Map<string, number>();
    const { guard } = buildGuard(hits);
    const limit = 3;

    for (let i = 0; i < limit; i++) {
      await (guard as any).handleRequest({
        context: mockContext({
          socket: { remoteAddress: '203.0.113.10' },
          headers: {},
          body: { email: `u${i}@ex.com` },
        }),
        limit,
        ttl: 60_000,
        throttler: { name: 'default' },
        blockDuration: 60_000,
        getTracker: async () => 'x',
        generateKey: (_c: unknown, suffix: string, name: string) => `k:${name}:${suffix}`,
      });
    }

    await expect(
      (guard as any).handleRequest({
        context: mockContext({
          socket: { remoteAddress: '203.0.113.10' },
          headers: {},
          body: { email: 'fresh@ex.com' },
        }),
        limit,
        ttl: 60_000,
        throttler: { name: 'default' },
        blockDuration: 60_000,
        getTracker: async () => 'x',
        generateKey: (_c: unknown, suffix: string, name: string) => `k:${name}:${suffix}`,
      }),
    ).rejects.toThrow();
  });

  it('cambiar IP no evade límite por cuenta (mismo email)', async () => {
    const hits = new Map<string, number>();
    const { guard } = buildGuard(hits);
    const limit = 3;

    for (let i = 0; i < limit; i++) {
      await (guard as any).handleRequest({
        context: mockContext({
          socket: { remoteAddress: `203.0.113.${i + 1}` },
          headers: {},
          body: { email: 'same@ex.com' },
        }),
        limit,
        ttl: 60_000,
        throttler: { name: 'default' },
        blockDuration: 60_000,
        getTracker: async () => 'x',
        generateKey: (_c: unknown, suffix: string, name: string) => `k:${name}:${suffix}`,
      });
    }

    await expect(
      (guard as any).handleRequest({
        context: mockContext({
          socket: { remoteAddress: '198.51.100.9' },
          headers: {},
          body: { email: 'same@ex.com' },
        }),
        limit,
        ttl: 60_000,
        throttler: { name: 'default' },
        blockDuration: 60_000,
        getTracker: async () => 'x',
        generateKey: (_c: unknown, suffix: string, name: string) => `k:${name}:${suffix}`,
      }),
    ).rejects.toThrow();
  });

  it('JWT validado impone tracker user: (rotación de sesión misma sub no evade)', async () => {
    const hits = new Map<string, number>();
    const { guard, storage } = buildGuard(hits);
    const token = sign({ sub: 'user-stable', sv: 1 }, ACCESS_SECRET, {
      algorithm: 'HS256',
      expiresIn: '15m',
    });
    const tokenRotated = sign({ sub: 'user-stable', sv: 2 }, ACCESS_SECRET, {
      algorithm: 'HS256',
      expiresIn: '15m',
    });

    await (guard as any).handleRequest({
      context: mockContext({
        socket: { remoteAddress: '203.0.113.1' },
        headers: { authorization: `Bearer ${token}` },
        body: {},
      }),
      limit: 5,
      ttl: 60_000,
      throttler: { name: 'default' },
      blockDuration: 60_000,
      getTracker: async () => 'x',
      generateKey: (_c: unknown, suffix: string) => `k:${suffix}`,
    });
    await (guard as any).handleRequest({
      context: mockContext({
        socket: { remoteAddress: '198.51.100.1' },
        headers: { authorization: `Bearer ${tokenRotated}` },
        body: {},
      }),
      limit: 5,
      ttl: 60_000,
      throttler: { name: 'default' },
      blockDuration: 60_000,
      getTracker: async () => 'x',
      generateKey: (_c: unknown, suffix: string) => `k:${suffix}`,
    });

    const userKeys = [...hits.keys()].filter((k) => k.includes('user:user-stable'));
    expect(userKeys.length).toBe(1);
    expect(hits.get(userKeys[0]!)).toBe(2);
    expect(storage.increment).toHaveBeenCalled();
  });
});

import { createHash } from 'node:crypto';
import {
  AccessRevocationService,
  AUTH_FORCE_DISCONNECT_CHANNEL,
} from './access-revocation.service';
import {
  canonicalSessionUserId,
  shouldDisconnectSocketForFamily,
  shouldDisconnectSocketForVersion,
  userAccountAdvisoryLockKey,
} from './session-security.util';

type SubHandler = (...args: unknown[]) => void;

function buildSubscriberMock() {
  const handlers = new Map<string, SubHandler[]>();
  const callOrder: string[] = [];
  const subscriber: {
    options: { db: number };
    subscribe: jest.Mock;
    unsubscribe: jest.Mock;
    quit: jest.Mock;
    disconnect: jest.Mock;
    removeAllListeners: jest.Mock;
    on: jest.Mock;
    emit: (event: string, ...args: unknown[]) => void;
    callOrder: string[];
    handlers: Map<string, SubHandler[]>;
  } = {
    options: { db: 0 },
    subscribe: jest.fn(async (channel: string) => {
      callOrder.push(`subscribe:${channel}`);
      return 1;
    }),
    unsubscribe: jest.fn(async () => 1),
    quit: jest.fn(async () => 'OK'),
    disconnect: jest.fn(),
    removeAllListeners: jest.fn((event?: string) => {
      if (event) handlers.delete(event);
      else handlers.clear();
    }),
    on: jest.fn((event: string, cb: SubHandler) => {
      callOrder.push(`on:${event}`);
      const list = handlers.get(event) ?? [];
      list.push(cb);
      handlers.set(event, list);
      return subscriber;
    }),
    emit: (event: string, ...args: unknown[]) => {
      for (const cb of handlers.get(event) ?? []) cb(...args);
    },
    callOrder,
    handlers,
  };
  return subscriber;
}

function redisStub(store = new Map<string, string>()) {
  const subscriber = buildSubscriberMock();
  return {
    client: {
      options: { db: 0 },
      set: jest.fn(async (key: string, value: string) => {
        store.set(key, value);
      }),
      get: jest.fn(async (key: string) => store.get(key) ?? null),
      del: jest.fn(async (key: string) => {
        store.delete(key);
        return 1;
      }),
      incr: jest.fn(async (key: string) => {
        const next = (Number.parseInt(store.get(key) ?? '0', 10) || 0) + 1;
        store.set(key, String(next));
        return next;
      }),
      expire: jest.fn(async () => 1),
      publish: jest.fn().mockResolvedValue(1),
      duplicate: jest.fn((override?: { db?: number }) => {
        if (override?.db != null) subscriber.options.db = override.db;
        return subscriber;
      }),
    },
    store,
    subscriber,
  };
}

describe('AccessRevocationService & session-security.util', () => {
  it('marca y consulta denylist Redis (clave auth:revoked:*)', async () => {
    const redis = redisStub();
    const service = new AccessRevocationService(redis as any);
    await service.markRevoked('u1', 60);
    expect(await service.isRevoked('u1')).toBe(true);
    expect(await service.isRevoked('u2')).toBe(false);
    expect(service.revokedKey('u1')).toBe('auth:revoked:u1');
  });

  it('normaliza UUIDs en mayúsculas/minúsculas para evitar fugas por casing', async () => {
    const redis = redisStub();
    const service = new AccessRevocationService(redis as any);
    const upper = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
    const lower = upper.toLowerCase();
    await service.markRevoked(upper, 60);
    expect(await service.isRevoked(lower)).toBe(true);
    expect(canonicalSessionUserId(upper)).toBe(lower);
  });

  it('clearRevoked elimina la denylist (rollback de eliminación fallida)', async () => {
    const redis = redisStub();
    const service = new AccessRevocationService(redis as any);
    await service.markRevoked('u1', 60);
    await service.clearRevoked('u1');
    expect(await service.isRevoked('u1')).toBe(false);
    expect(redis.client.del).toHaveBeenCalled();
  });

  it('markRevoked falla abierto si Redis cae (no tumba el flujo)', async () => {
    const redis = redisStub();
    redis.client.set = jest.fn().mockRejectedValue(new Error('redis down'));
    const service = new AccessRevocationService(redis as any);
    await expect(service.markRevoked('u1')).resolves.toBe(false);
  });

  it('isRevoked falla abierto (false) si Redis cae — DB es fuente de verdad post-delete', async () => {
    const redis = redisStub();
    redis.client.get = jest.fn().mockRejectedValue(new Error('redis down'));
    const service = new AccessRevocationService(redis as any);
    await expect(service.isRevoked('u1')).resolves.toBe(false);
  });

  it('forceDisconnect sin opciones publica texto plano compatible y ejecuta handler local aunque publish falle', async () => {
    const redis = redisStub();
    redis.client.publish = jest.fn().mockRejectedValue(new Error('pub fail'));
    const service = new AccessRevocationService(redis as any);
    const handler = jest.fn();
    service.setDisconnectHandler(handler);
    await service.forceDisconnect('u9');
    expect(handler).toHaveBeenCalledWith('u9');
  });

  it('forceDisconnect versionado publica sobre JSON con minSecurityVersion y propaga opciones a otras réplicas', async () => {
    const bus = new Set<ReturnType<typeof buildSubscriberMock>>();
    const redisA = redisStub();
    const redisB = redisStub();
    bus.add(redisA.subscriber);
    bus.add(redisB.subscriber);

    redisA.client.publish = jest.fn(async (channel: string, payload: string) => {
      for (const sub of bus) {
        sub.emit('message', channel, payload);
      }
      return bus.size;
    });

    const instanceA = new AccessRevocationService(redisA as any);
    const instanceB = new AccessRevocationService(redisB as any);
    const handlerA = jest.fn();
    const handlerB = jest.fn();
    instanceA.setDisconnectHandler(handlerA);
    instanceB.setDisconnectHandler(handlerB);
    instanceA.onModuleInit();
    instanceB.onModuleInit();

    await instanceA.forceDisconnect('user-77', {
      minSecurityVersion: 4,
      reason: 'logout_all',
    });

    // Instancia origen ejecuta exactamente 1 vez (deduplica su propio eco loopback)
    expect(handlerA).toHaveBeenCalledTimes(1);
    expect(handlerA).toHaveBeenCalledWith(
      'user-77',
      expect.objectContaining({ minSecurityVersion: 4, reason: 'logout_all' }),
    );

    // Instancia remota recibe el evento versionado por Redis Pub/Sub
    expect(handlerB).toHaveBeenCalledTimes(1);
    expect(handlerB).toHaveBeenCalledWith(
      'user-77',
      expect.objectContaining({ minSecurityVersion: 4, reason: 'logout_all' }),
    );
  });

  it('subscriber ignora mensajes malformados o con minSecurityVersion inválido sin caerse', () => {
    const redis = redisStub();
    const service = new AccessRevocationService(redis as any);
    const handler = jest.fn();
    service.setDisconnectHandler(handler);
    service.onModuleInit();

    redis.subscriber.emit('message', AUTH_FORCE_DISCONNECT_CHANNEL, '{broken-json');
    redis.subscriber.emit(
      'message',
      AUTH_FORCE_DISCONNECT_CHANNEL,
      JSON.stringify({ v: 1, minSecurityVersion: 2 }),
    );
    redis.subscriber.emit(
      'message',
      AUTH_FORCE_DISCONNECT_CHANNEL,
      JSON.stringify({ v: 1, userId: 'u1', minSecurityVersion: -1 }),
    );
    redis.subscriber.emit(
      'message',
      AUTH_FORCE_DISCONNECT_CHANNEL,
      JSON.stringify({ v: 1, userId: 'u1', minSecurityVersion: 1.5 }),
    );
    redis.subscriber.emit('message', 'other:channel', 'u1');

    expect(handler).not.toHaveBeenCalled();
  });

  it('onModuleInit: duplicate con db 0, error listener antes de subscribe', () => {
    const redis = redisStub();
    const service = new AccessRevocationService(redis as any);
    service.onModuleInit();

    expect(redis.client.duplicate).toHaveBeenCalledWith({ db: 0 });
    expect(redis.subscriber.options.db).toBe(0);
    expect(redis.subscriber.on).toHaveBeenCalledWith('error', expect.any(Function));
    expect(redis.subscriber.subscribe).toHaveBeenCalledWith(AUTH_FORCE_DISCONNECT_CHANNEL);

    const order = redis.subscriber.callOrder;
    const errorIdx = order.indexOf('on:error');
    const subscribeIdx = order.findIndex((x: string) => x.startsWith('subscribe:'));
    expect(errorIdx).toBeGreaterThanOrEqual(0);
    expect(subscribeIdx).toBeGreaterThan(errorIdx);
  });

  it('canal auth:force_disconnect legacy texto plano dispara handler local con 1 argumento', () => {
    const redis = redisStub();
    const service = new AccessRevocationService(redis as any);
    const handler = jest.fn();
    service.setDisconnectHandler(handler);
    service.onModuleInit();

    redis.subscriber.emit('message', AUTH_FORCE_DISCONNECT_CHANNEL, 'user-42');
    expect(handler).toHaveBeenCalledWith('user-42');
  });

  it('onModuleDestroy cierra subscriber (unsubscribe + quit)', async () => {
    const redis = redisStub();
    const service = new AccessRevocationService(redis as any);
    service.onModuleInit();
    await service.onModuleDestroy();
    expect(redis.subscriber.unsubscribe).toHaveBeenCalledWith(AUTH_FORCE_DISCONNECT_CHANNEL);
    expect(redis.subscriber.quit).toHaveBeenCalled();
    expect(redis.subscriber.disconnect).toHaveBeenCalled();
  });

  it('subscriber error es observable (no Unhandled silencioso)', () => {
    const redis = redisStub();
    const service = new AccessRevocationService(redis as any);
    const warn = jest.spyOn((service as any).logger, 'warn');
    service.onModuleInit();
    redis.subscriber.emit('error', new Error('Selected DB: 22'));
    expect(warn).toHaveBeenCalled();
    const payload = String(warn.mock.calls[0][0]);
    expect(payload).toContain('access_revocation_subscriber_error');
    expect(payload).toContain('Selected DB: 22');
    expect(payload).not.toMatch(/redis:\/\//i);
  });

  it('shouldDisconnectSocketForVersion preserva sesiones nuevas y desconecta anteriores', () => {
    expect(shouldDisconnectSocketForVersion(0, undefined)).toBe(true);
    expect(shouldDisconnectSocketForVersion(5, undefined)).toBe(true);
    expect(shouldDisconnectSocketForVersion(undefined, 1)).toBe(true);
    expect(shouldDisconnectSocketForVersion(2, 3)).toBe(true);
    expect(shouldDisconnectSocketForVersion(3, 3)).toBe(false);
    expect(shouldDisconnectSocketForVersion(4, 3)).toBe(false);
  });

  it('markSessionRevoked / isSessionRevoked usan auth:revoked_sid:* con TTL', async () => {
    const redis = redisStub();
    const service = new AccessRevocationService(redis as any);
    const fid = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
    await service.markSessionRevoked(fid, 120);
    expect(await service.isSessionRevoked(fid.toLowerCase())).toBe(true);
    expect(service.revokedSessionKey(fid)).toBe(
      'auth:revoked_sid:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    );
    expect(redis.client.set).toHaveBeenCalledWith(
      'auth:revoked_sid:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '1',
      'EX',
      120,
    );
  });

  it('forceDisconnect con familyId publica JSON acotado y no tumba otras familias', async () => {
    const redis = redisStub();
    const service = new AccessRevocationService(redis as any);
    const handler = jest.fn();
    service.setDisconnectHandler(handler);
    await service.forceDisconnect('user-1', {
      familyId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      reason: 'logout',
    });
    expect(handler).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({
        familyId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        reason: 'logout',
      }),
    );
    const published = String(redis.client.publish.mock.calls[0][1]);
    expect(published).toContain('familyId');
    expect(published).toContain('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
  });

  it('contadores de verificación de email se incrementan y limpian', async () => {
    const redis = redisStub();
    const service = new AccessRevocationService(redis as any);
    const hash = 'ip:203.0.113.9';
    expect(await service.registerFailedVerificationAttempt(hash)).toBe(1);
    expect(await service.registerFailedVerificationAttempt(hash)).toBe(2);
    expect(await service.getVerificationAttempts(hash)).toBe(2);
    await service.clearVerificationAttempts(hash);
    expect(await service.getVerificationAttempts(hash)).toBe(0);
  });

  it('contadores locales de verificación fallan cerrados ante Redis caído', async () => {
    const redis = redisStub();
    redis.client.incr = jest.fn().mockRejectedValue(new Error('redis down'));
    redis.client.get = jest.fn().mockRejectedValue(new Error('redis down'));
    const service = new AccessRevocationService(redis as any);
    expect(await service.registerFailedVerificationAttempt('user:u1')).toBe(1);
    expect(await service.registerFailedVerificationAttempt('user:u1')).toBe(2);
    expect(await service.getVerificationAttempts('user:u1')).toBe(2);
    await service.clearVerificationAttempts('user:u1');
    expect(await service.getVerificationAttempts('user:u1')).toBe(0);
  });

  it('shouldDisconnectSocketForFamily preserva otras familias y sockets legacy en logout individual', () => {
    expect(shouldDisconnectSocketForFamily('f1', undefined)).toBe(true);
    expect(shouldDisconnectSocketForFamily('f1', 'f1')).toBe(true);
    expect(shouldDisconnectSocketForFamily('f1', 'f2')).toBe(false);
    expect(shouldDisconnectSocketForFamily(undefined, 'f1')).toBe(false);
  });

  it('userAccountAdvisoryLockKey coincide exactamente con la semilla account-delete:${uuid}', () => {
    const id = '11111111-2222-4333-8444-555555555555';
    const expected =
      Number.parseInt(
        createHash('sha256').update(`account-delete:${id}`).digest('hex').slice(0, 8),
        16,
      ) | 0;
    expect(userAccountAdvisoryLockKey(id.toUpperCase())).toBe(expected);
  });
});

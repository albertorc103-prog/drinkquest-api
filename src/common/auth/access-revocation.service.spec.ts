import {
  AccessRevocationService,
  AUTH_FORCE_DISCONNECT_CHANNEL,
} from './access-revocation.service';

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

describe('AccessRevocationService', () => {
  it('marca y consulta denylist Redis (clave auth:revoked:*)', async () => {
    const redis = redisStub();
    const service = new AccessRevocationService(redis as any);
    await service.markRevoked('u1', 60);
    expect(await service.isRevoked('u1')).toBe(true);
    expect(await service.isRevoked('u2')).toBe(false);
    expect(service.revokedKey('u1')).toBe('auth:revoked:u1');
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

  it('forceDisconnect publica y ejecuta handler local aunque publish falle', async () => {
    const redis = redisStub();
    redis.client.publish = jest.fn().mockRejectedValue(new Error('pub fail'));
    const service = new AccessRevocationService(redis as any);
    const handler = jest.fn();
    service.setDisconnectHandler(handler);
    await service.forceDisconnect('u9');
    expect(handler).toHaveBeenCalledWith('u9');
  });

  it('onModuleInit: duplicate con db 0, error listener antes de subscribe', () => {
    const redis = redisStub();
    const service = new AccessRevocationService(redis as any);
    service.onModuleInit();

    expect(redis.client.duplicate).toHaveBeenCalledWith({ db: 0 });
    expect(redis.subscriber.options.db).toBe(0);
    expect(redis.subscriber.on).toHaveBeenCalledWith(
      'error',
      expect.any(Function),
    );
    expect(redis.subscriber.subscribe).toHaveBeenCalledWith(
      AUTH_FORCE_DISCONNECT_CHANNEL,
    );

    const order = redis.subscriber.callOrder;
    const errorIdx = order.indexOf('on:error');
    const subscribeIdx = order.findIndex((x: string) =>
      x.startsWith('subscribe:'),
    );
    expect(errorIdx).toBeGreaterThanOrEqual(0);
    expect(subscribeIdx).toBeGreaterThan(errorIdx);
  });

  it('canal auth:force_disconnect dispara handler local', () => {
    const redis = redisStub();
    const service = new AccessRevocationService(redis as any);
    const handler = jest.fn();
    service.setDisconnectHandler(handler);
    service.onModuleInit();

    redis.subscriber.emit(
      'message',
      AUTH_FORCE_DISCONNECT_CHANNEL,
      'user-42',
    );
    expect(handler).toHaveBeenCalledWith('user-42');
  });

  it('onModuleDestroy cierra subscriber (unsubscribe + quit)', async () => {
    const redis = redisStub();
    const service = new AccessRevocationService(redis as any);
    service.onModuleInit();
    await service.onModuleDestroy();
    expect(redis.subscriber.unsubscribe).toHaveBeenCalledWith(
      AUTH_FORCE_DISCONNECT_CHANNEL,
    );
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
});

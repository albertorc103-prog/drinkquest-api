import { AccessRevocationService } from './access-revocation.service';

function redisStub(store = new Map<string, string>()) {
  return {
    client: {
      set: jest.fn(async (key: string, value: string) => {
        store.set(key, value);
      }),
      get: jest.fn(async (key: string) => store.get(key) ?? null),
      del: jest.fn(async (key: string) => {
        store.delete(key);
        return 1;
      }),
      publish: jest.fn().mockResolvedValue(1),
      duplicate: jest.fn(() => ({
        subscribe: jest.fn(),
        on: jest.fn(),
        unsubscribe: jest.fn(),
        disconnect: jest.fn(),
      })),
    },
    store,
  };
}

describe('AccessRevocationService', () => {
  it('marca y consulta denylist Redis', async () => {
    const redis = redisStub();
    const service = new AccessRevocationService(redis as any);
    await service.markRevoked('u1', 60);
    expect(await service.isRevoked('u1')).toBe(true);
    expect(await service.isRevoked('u2')).toBe(false);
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
});

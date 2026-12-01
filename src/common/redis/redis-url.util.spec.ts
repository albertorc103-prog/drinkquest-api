import Redis from 'ioredis';
import {
  attachRedisErrorHandler,
  createRedisClient,
  createRedisClientFromOptions,
  duplicateRedisClient,
  normalizeRedisUrl,
  redisOptionsFromHostPort,
  redisOptionsFromUrl,
} from './redis-url.util';

function redact(url: string): string {
  return url.replace(/:([^:@/]+)@/, ':***@');
}

describe('redis-url.util (hotfix db 0)', () => {
  const clients: Redis[] = [];

  afterEach(() => {
    while (clients.length) {
      const c = clients.pop();
      try {
        c?.removeAllListeners();
        c?.disconnect(false);
      } catch {
        /* ignore */
      }
    }
  });

  function track(client: Redis): Redis {
    clients.push(client);
    return client;
  }

  const noConnect = { lazyConnect: true, enableOfflineQueue: false } as const;

  it('normaliza URL sin índice de DB', () => {
    expect(normalizeRedisUrl('redis://:pass@host:6379')).toBe(
      'redis://:pass@host:6379',
    );
    expect(redisOptionsFromUrl('redis://:pass@host:6379').db).toBe(0);
  });

  it('normaliza URL con /0 a db 0', () => {
    const opts = redisOptionsFromUrl('redis://:pass@host:6379/0');
    expect(opts.db).toBe(0);
    expect(opts.host).toBe('host');
    expect(opts.port).toBe(6379);
  });

  it('fuerza db 0 con URL /22', () => {
    const opts = redisOptionsFromUrl(
      'rediss://default:TOKEN@xxx.upstash.io:6379/22',
    );
    expect(opts.db).toBe(0);
    expect(opts.host).toBe('xxx.upstash.io');
    expect(opts.username).toBe('default');
    expect(opts.password).toBe('TOKEN');
    expect(opts.tls).toEqual({});
  });

  it('ignora ?db=22 y fuerza db 0', () => {
    const opts = redisOptionsFromUrl('redis://:pass@host:6379?db=22');
    expect(opts.db).toBe(0);
    expect(normalizeRedisUrl('redis://:pass@host:6379?db=22')).not.toMatch(
      /db=22/,
    );
  });

  it('decodifica password con caracteres especiales codificados', () => {
    const raw =
      'rediss://default:p%40ss%2Fword%23x@xxx.upstash.io:6379/22';
    const opts = redisOptionsFromUrl(raw);
    expect(opts.password).toBe('p@ss/word#x');
    expect(opts.db).toBe(0);
    expect(opts.tls).toEqual({});
    // no filtrar secretos en asserts de mensaje
    expect(redact(raw)).not.toContain('p%40ss');
  });

  it('rediss:// habilita TLS', () => {
    const opts = redisOptionsFromUrl(
      'rediss://default:tok@host.example:6379',
    );
    expect(opts.tls).toEqual({});
    expect(opts.db).toBe(0);
  });

  it('host/port sin URL fuerza db 0', () => {
    const opts = redisOptionsFromHostPort({
      host: '127.0.0.1',
      port: 6380,
      password: 'secret',
    });
    expect(opts).toEqual({
      host: '127.0.0.1',
      port: 6380,
      password: 'secret',
      db: 0,
    });
  });

  it('createRedisClient deja options.db=0 y registra error handler', () => {
    const client = track(
      createRedisClient('redis://:pass@host:6379/22', { ...noConnect }),
    );
    expect(client.options.db).toBe(0);
    expect(client.listenerCount('error')).toBeGreaterThanOrEqual(1);
  });

  it('createRedisClientFromOptions deja options.db=0', () => {
    const client = track(
      createRedisClientFromOptions(
        { host: 'localhost', port: 6379, password: 'x' },
        { ...noConnect },
      ),
    );
    expect(client.options.db).toBe(0);
    expect(client.listenerCount('error')).toBeGreaterThanOrEqual(1);
  });

  it('duplicateRedisClient conserva db 0 y añade error listener', () => {
    const primary = track(
      createRedisClient('rediss://default:t@h:6379/22', { ...noConnect }),
    );
    const errors: string[] = [];
    const dup = track(
      duplicateRedisClient(primary, 'test_dup', (m) => errors.push(m)),
    );
    expect(dup.options.db).toBe(0);
    expect(dup.listenerCount('error')).toBeGreaterThanOrEqual(1);

    dup.emit('error', new Error('simulated'));
    expect(errors).toEqual(['simulated']);
  });

  it('attachRedisErrorHandler no lanza Unhandled al emitir error', () => {
    const client = track(
      new Redis({ host: '127.0.0.1', port: 6379, db: 0, ...noConnect }),
    );
    const seen: string[] = [];
    attachRedisErrorHandler(client, 'unit', (m) => seen.push(m));
    expect(() => client.emit('error', new Error('boom'))).not.toThrow();
    expect(seen).toEqual(['boom']);
  });

  it('nunca deja db 22 aunque overrides intenten cambiarlo', () => {
    const client = track(
      createRedisClient(
        'redis://host:6379/22',
        { ...noConnect, db: 22 } as Record<string, unknown> as any,
      ),
    );
    expect(client.options.db).toBe(0);
  });
});

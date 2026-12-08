import { createRequire } from 'node:module';
import Redis from 'ioredis';
import {
  attachRedisErrorHandler,
  createRedisClient,
  createRedisClientFromOptions,
  duplicateRedisClient,
  parseRedisUrlCompatible,
  parseRedisUrlLikeIoredis,
  redisOptionsFromHostPort,
  redisOptionsFromUrl,
  sanitizeRedisUrlInput,
  sensitiveFingerprint,
  warnIfInsecureProductionRedisUrl,
} from './redis-url.util';

const nodeRequire = createRequire(__filename);
const { parseURL: ioredisParseURL } = nodeRequire('ioredis/built/utils/index.js') as {
  parseURL: (url: string) => Record<string, unknown>;
};

describe('redis-url.util (compat ioredis + db 0)', () => {
  const clients: Redis[] = [];
  const noConnect = { lazyConnect: true, enableOfflineQueue: false } as const;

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

  function expectCredsMatchIoredis(raw: string) {
    const ours = parseRedisUrlCompatible(raw);
    const theirs = ioredisParseURL(sanitizeRedisUrlInput(raw));
    expect(ours.options.host).toBe(String(theirs.host));
    expect(ours.options.port).toBe(
      theirs.port != null ? Number.parseInt(String(theirs.port), 10) || 6379 : 6379,
    );
    expect(ours.options.username ?? undefined).toBe(
      theirs.username != null && String(theirs.username) !== ''
        ? String(theirs.username)
        : undefined,
    );
    expect(ours.options.password ?? undefined).toBe(
      theirs.password != null && String(theirs.password) !== ''
        ? String(theirs.password)
        : undefined,
    );
    expect(ours.options.db).toBe(0);
  }

  it('WHATWG-válida sin índice', () => {
    const raw = 'redis://:secret@host.example:6379';
    const { options, meta } = parseRedisUrlCompatible(raw);
    expect(options.db).toBe(0);
    expect(options.host).toBe('host.example');
    expect(options.port).toBe(6379);
    expect(options.password).toBe('secret');
    expect(meta.originalDb).toBeNull();
    expectCredsMatchIoredis(raw);
  });

  it('rediss + TLS + /22 → db efectivo 0 y tls {}', () => {
    const raw = 'rediss://default:TOKEN@xxx.upstash.io:6379/22';
    const { options, meta } = parseRedisUrlCompatible(raw);
    expect(options.db).toBe(0);
    expect(options.tls).toEqual({});
    expect(options.username).toBe('default');
    expect(options.password).toBe('TOKEN');
    expect(meta.originalDb).toBe('22');
    expect(meta.tls).toBe(true);
    expectCredsMatchIoredis(raw);
  });

  it('?db=22 → originalDb detectado, efectivo 0', () => {
    const raw = 'redis://:pass@host:6379?db=22';
    const { options, meta } = parseRedisUrlCompatible(raw);
    expect(options.db).toBe(0);
    expect(meta.originalDb).toBe('22');
    expectCredsMatchIoredis(raw);
  });

  it('password percent-encoded se preserva como en ioredis (sin doble decode)', () => {
    const raw = 'rediss://default:p%40ss%2Fword@host:6379/22';
    const { options } = parseRedisUrlCompatible(raw);
    const theirs = ioredisParseURL(raw);
    expect(options.password).toBe(String(theirs.password));
    expect(options.db).toBe(0);
    expect(options.tls).toEqual({});
  });

  it('legacy: password con / (WHATWG falla, ioredis acepta)', () => {
    const raw = 'rediss://default:tok/en@host.example:6379/22';
    expect(() => new URL(raw)).toThrow();
    const { options, meta } = parseRedisUrlCompatible(raw);
    expect(options.db).toBe(0);
    expect(options.tls).toEqual({});
    expect(meta.scheme).toBe('rediss');
    expectCredsMatchIoredis(raw);
  });

  it('legacy: password con #', () => {
    const raw = 'rediss://default:tok#en@host.example:6379/22';
    const { options } = parseRedisUrlCompatible(raw);
    expect(options.db).toBe(0);
    expectCredsMatchIoredis(raw);
  });

  it('legacy: password con ?', () => {
    const raw = 'rediss://default:tok?en@host.example:6379/22';
    const { options } = parseRedisUrlCompatible(raw);
    expect(options.db).toBe(0);
    expectCredsMatchIoredis(raw);
  });

  it('username + password presentes', () => {
    const raw = 'redis://myuser:mypass@127.0.0.1:6381';
    const { options, meta } = parseRedisUrlCompatible(raw);
    expect(options.username).toBe('myuser');
    expect(options.password).toBe('mypass');
    expect(meta.hasUsername).toBe(true);
    expect(meta.hasPassword).toBe(true);
    expect(options.port).toBe(6381);
  });

  it('comillas y espacios externos se sanitizan', () => {
    const inner = 'rediss://default:TOKEN@host:6379/22';
    const quoted = `  "${inner}"  `;
    expect(sanitizeRedisUrlInput(quoted)).toBe(inner);
    const { options, meta } = parseRedisUrlCompatible(quoted);
    expect(options.db).toBe(0);
    expect(options.password).toBe('TOKEN');
    expect(meta.originalDb).toBe('22');
  });

  it('host/port path fuerza db 0', () => {
    expect(
      redisOptionsFromHostPort({ host: '127.0.0.1', port: 6380, password: 'x' }),
    ).toEqual({ host: '127.0.0.1', port: 6380, password: 'x', db: 0 });
  });

  it('URL realmente inválida / vacía falla', () => {
    expect(() => parseRedisUrlCompatible('')).toThrow(/redis_url_empty/);
    expect(() => parseRedisUrlCompatible('   ')).toThrow(/redis_url_empty/);
    expect(() => parseRedisUrlCompatible('redis://')).toThrow(
      /redis_url_missing_host|redis_url_invalid/,
    );
    expect(() => parseRedisUrlCompatible('rediss://:6379')).toThrow(
      /redis_url_missing_host|redis_url_invalid/,
    );
  });

  it('createRedisClient: options.db=0 + error handler; no SELECT 22', () => {
    const client = track(
      createRedisClient('rediss://default:tok/en@h:6379/22', { ...noConnect }),
    );
    expect(client.options.db).toBe(0);
    expect(client.listenerCount('error')).toBeGreaterThanOrEqual(1);
    expect(client.options.tls).toBeTruthy();
  });

  it('createRedisClientFromOptions db 0', () => {
    const client = track(
      createRedisClientFromOptions(
        { host: 'localhost', port: 6379, password: 'x' },
        { ...noConnect },
      ),
    );
    expect(client.options.db).toBe(0);
  });

  it('duplicateRedisClient conserva db 0 y error listener', () => {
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

  it('overrides no pueden forzar db 22', () => {
    const client = track(
      createRedisClient(
        'redis://host:6379/22',
        { ...noConnect, db: 22 } as Record<string, unknown> as any,
      ),
    );
    expect(client.options.db).toBe(0);
  });

  it('overrides no pueden desactivar verificación TLS en rediss', () => {
    const client = track(
      createRedisClient('rediss://default:t@h:6379', {
        ...noConnect,
        tls: { rejectUnauthorized: false },
      }),
    );
    expect(client.options.tls).toBeTruthy();
    expect(
      (client.options.tls as { rejectUnauthorized?: boolean }).rejectUnauthorized,
    ).not.toBe(false);
  });

  it('parseRedisUrlLikeIoredis alinea host/db con ioredis parseURL en fixture /22', () => {
    const raw = 'rediss://default:TOKEN@xxx.upstash.io:6379/22';
    const a = parseRedisUrlLikeIoredis(raw);
    const b = ioredisParseURL(raw);
    expect(a.host).toBe(b.host);
    expect(String(a.db)).toBe(String(b.db));
    expect(a.username).toBe(b.username);
    expect(a.password).toBe(b.password);
  });

  it('redisOptionsFromUrl expone db 0', () => {
    expect(redisOptionsFromUrl('redis://:x@h:6379/0').db).toBe(0);
  });

  it('attachRedisErrorHandler evita throw no manejado', () => {
    const client = track(
      new Redis({ host: '127.0.0.1', port: 6379, db: 0, ...noConnect }),
    );
    const seen: string[] = [];
    attachRedisErrorHandler(client, 'unit', (m) => seen.push(m));
    expect(() => client.emit('error', new Error('boom'))).not.toThrow();
    expect(seen).toEqual(['boom']);
  });

  it('sensitiveFingerprint estable y no vacío para secretos', () => {
    expect(sensitiveFingerprint('abc')).toBe(sensitiveFingerprint('abc'));
    expect(sensitiveFingerprint('abc')).not.toBe(sensitiveFingerprint('abd'));
    expect(sensitiveFingerprint('')).toBe('empty');
  });

  it('SEC-7A-20: production + redis:// externo → warning sin credenciales', () => {
    const msgs: string[] = [];
    const warned = warnIfInsecureProductionRedisUrl(
      'redis://:supersecret@redis.example.com:6379/0',
      'production',
      (m) => msgs.push(m),
    );
    expect(warned).toBe(true);
    expect(msgs.join('')).toContain('redis_url_insecure_scheme_production');
    expect(msgs.join('')).not.toContain('supersecret');
  });

  it('SEC-7A-20: rediss o host privado no advierten', () => {
    expect(
      warnIfInsecureProductionRedisUrl('rediss://:x@redis.example.com:6379', 'production'),
    ).toBe(false);
    expect(
      warnIfInsecureProductionRedisUrl('redis://:x@127.0.0.1:6379', 'production'),
    ).toBe(false);
    expect(
      warnIfInsecureProductionRedisUrl('redis://:x@redis.example.com:6379', 'development'),
    ).toBe(false);
  });
});

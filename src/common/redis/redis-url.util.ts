import type { RedisOptions } from 'ioredis';
import Redis from 'ioredis';

export type DrinkQuestRedisOptions = RedisOptions & { db: 0 };

/**
 * Render Redis / Upstash solo soportan DB 0.
 * URLs tipo redis://host:6379/22 o ?db=22 provocan
 * ERR Only 0th database is supported.
 *
 * Nunca construir con `new Redis(urlString, { db: 0 })`:
 * ioredis aplica defaults() y el db de la URL gana sobre el objeto.
 */

function stripTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, '');
}

/**
 * Quita el índice lógico del path (`/22`, `/0`) y el query `db=`.
 * No registra ni devuelve secretos.
 */
export function normalizeRedisUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    parsed.pathname = '';
    parsed.searchParams.delete('db');
    return stripTrailingSlashes(parsed.toString());
  } catch {
    return stripTrailingSlashes(
      trimmed
        .replace(/\/\d+(?=[?#]|$)/, '')
        .replace(/([?&])db=\d+(&)?/i, (_, pre: string, post?: string) =>
          post ? pre : '',
        )
        .replace(/\?$/, '')
        .replace(/&&/g, '&'),
    );
  }
}

/**
 * Opciones explícitas con db: 0. Única vía segura hacia ioredis.
 * Lanza si la URL no se puede interpretar (mejor fallar en boot que SELECT 22).
 */
export function redisOptionsFromUrl(rawUrl: string): DrinkQuestRedisOptions {
  const normalized = normalizeRedisUrl(rawUrl);
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error('redis_url_invalid');
  }

  if (!parsed.hostname) {
    throw new Error('redis_url_missing_host');
  }

  const options: DrinkQuestRedisOptions = {
    host: parsed.hostname,
    port: parsed.port ? parseInt(parsed.port, 10) : 6379,
    db: 0,
    // Conservar comportamiento ioredis por defecto (reconexión).
    // maxRetriesPerRequest permanece en default del cliente.
  };

  if (parsed.username) {
    options.username = decodeURIComponent(parsed.username);
  }
  if (parsed.password) {
    options.password = decodeURIComponent(parsed.password);
  }
  if (parsed.protocol === 'rediss:') {
    options.tls = {};
  }

  // family / otros query params no sensibles conocidos
  const family = parsed.searchParams.get('family');
  if (family != null && family !== '') {
    const n = Number.parseInt(family, 10);
    if (!Number.isNaN(n)) options.family = n;
  }

  return options;
}

export function redisOptionsFromHostPort(input: {
  host?: string;
  port?: number;
  password?: string;
  username?: string;
  tls?: boolean | RedisOptions['tls'];
}): DrinkQuestRedisOptions {
  const options: DrinkQuestRedisOptions = {
    host: input.host ?? 'localhost',
    port: input.port ?? 6379,
    db: 0,
  };
  if (input.username) options.username = input.username;
  if (input.password) options.password = input.password;
  if (input.tls === true) options.tls = {};
  else if (input.tls) options.tls = input.tls;
  return options;
}

/** Adjunta listener para evitar Unhandled error event; mensaje sin credenciales. */
export function attachRedisErrorHandler(
  client: Redis,
  source: string,
  onError?: (message: string) => void,
): void {
  client.on('error', (err: unknown) => {
    const message = err instanceof Error ? err.message : 'unknown';
    // Nunca incluir host/password/URL.
    if (onError) {
      onError(message);
      return;
    }
    // Fallback mínimo observable en stdout (Nest logger cubre el subscriber).
    // eslint-disable-next-line no-console
    console.warn(
      JSON.stringify({
        event: 'redis_client_error',
        source,
        error: message,
      }),
    );
  });
}

export function createRedisClient(
  rawUrl: string,
  overrides: Omit<RedisOptions, 'db'> = {},
): Redis {
  const options: DrinkQuestRedisOptions = {
    ...redisOptionsFromUrl(rawUrl),
    ...overrides,
    db: 0,
  };
  const client = new Redis(options);
  attachRedisErrorHandler(client, 'primary');
  return client;
}

export function createRedisClientFromOptions(
  partial: {
    host?: string;
    port?: number;
    password?: string;
    username?: string;
    tls?: boolean | RedisOptions['tls'];
  },
  overrides: Omit<RedisOptions, 'db'> = {},
): Redis {
  const options: DrinkQuestRedisOptions = {
    ...redisOptionsFromHostPort(partial),
    ...overrides,
    db: 0,
  };
  const client = new Redis(options);
  attachRedisErrorHandler(client, 'primary_host_port');
  return client;
}

/** Duplica conservando db:0 y registra error antes de cualquier comando. */
export function duplicateRedisClient(
  client: Redis,
  source = 'duplicate',
  onError?: (message: string) => void,
): Redis {
  const dup = client.duplicate({ db: 0 });
  attachRedisErrorHandler(dup, source, onError);
  return dup;
}

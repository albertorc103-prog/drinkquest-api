import { createHash } from 'node:crypto';
import { parse as legacyUrlParse } from 'node:url';
import type { RedisOptions } from 'ioredis';
import Redis from 'ioredis';

export type DrinkQuestRedisOptions = RedisOptions & { db: 0 };

export type RedisUrlParseMeta = {
  scheme: 'redis' | 'rediss' | 'unknown';
  tls: boolean;
  hostPresent: boolean;
  port: number;
  hasUsername: boolean;
  hasPassword: boolean;
  /** Índice lógico detectado por el parser legacy (path/query); nunca se usa para SELECT. */
  originalDb: string | null;
  /** Siempre 0 en opciones efectivas. */
  effectiveDb: 0;
};

/**
 * Render/Upstash solo soportan DB 0.
 * Nunca construir con `new Redis(urlString, { db: 0 })`:
 * ioredis `defaults()` hace que el db de la URL gane sobre el objeto.
 *
 * El parseo replica el contrato de `ioredis/built/utils.parseURL`
 * (Node legacy `url.parse`), que acepta URLs que WHATWG rechaza.
 */

export function sanitizeRedisUrlInput(rawUrl: string): string {
  let s = String(rawUrl ?? '');
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  s = s.trim();
  if (
    (s.startsWith('"') && s.endsWith('"') && s.length >= 2) ||
    (s.startsWith("'") && s.endsWith("'") && s.length >= 2)
  ) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

function detectScheme(sanitized: string): 'redis' | 'rediss' | 'unknown' {
  if (/^rediss:\/\//i.test(sanitized)) return 'rediss';
  if (/^redis:\/\//i.test(sanitized)) return 'redis';
  return 'unknown';
}

/**
 * Equivalente funcional a ioredis `parseURL` (misma base: legacy url.parse).
 * No loguea ni expone secretos.
 */
export function parseRedisUrlLikeIoredis(url: string): Record<string, unknown> {
  let input = url;
  let parsed = legacyUrlParse(input, true, true);
  if (!parsed.slashes && input[0] !== '/') {
    input = `//${input}`;
    parsed = legacyUrlParse(input, true, true);
  }

  const query = (parsed.query || {}) as Record<string, unknown>;
  const result: Record<string, unknown> = {};

  if (parsed.auth) {
    const index = parsed.auth.indexOf(':');
    result.username = index === -1 ? parsed.auth : parsed.auth.slice(0, index);
    result.password = index === -1 ? '' : parsed.auth.slice(index + 1);
  }

  if (parsed.pathname) {
    if (parsed.protocol === 'redis:' || parsed.protocol === 'rediss:') {
      if (parsed.pathname.length > 1) {
        result.db = parsed.pathname.slice(1);
      }
    } else {
      result.path = parsed.pathname;
    }
  }

  if (parsed.host) {
    result.host = parsed.hostname;
  }
  if (parsed.port) {
    result.port = parsed.port;
  }

  if (typeof query.family === 'string') {
    const intFamily = Number.parseInt(query.family, 10);
    if (!Number.isNaN(intFamily)) {
      result.family = intFamily;
    }
  }

  // Igual que ioredis: query rellena campos ausentes (incl. db=).
  for (const [key, value] of Object.entries(query)) {
    if (result[key] === undefined) {
      result[key] = value;
    }
  }

  return result;
}

function asNonEmptyString(value: unknown): string | undefined {
  if (value == null) return undefined;
  const s = String(value);
  return s.length > 0 ? s : undefined;
}

function asPort(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.trunc(value);
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number.parseInt(value, 10);
    if (!Number.isNaN(n) && n > 0) return n;
  }
  return 6379;
}

function asFamily(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number.parseInt(value, 10);
    if (!Number.isNaN(n)) return n;
  }
  return undefined;
}

/** Fingerprint no reversible para comparar secretos sin imprimirlos. */
export function sensitiveFingerprint(value: string | undefined | null): string {
  if (value == null || value === '') return 'empty';
  return createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 16);
}

/**
 * Parseo compatible con ioredis. No usa WHATWG como puerta de fallo.
 * No aplica decodeURIComponent (evita doble decodificación respecto al legacy parse).
 */
/**
 * SEC-7A-20: en production, `redis://` hacia host no-privado sin TLS → warning
 * (no desactiva TLS; no imprime credenciales).
 */
export function warnIfInsecureProductionRedisUrl(
  rawUrl: string | undefined | null,
  nodeEnv: string | undefined | null,
  warn: (message: string) => void = (m) => {
    // eslint-disable-next-line no-console
    console.warn(m);
  },
): boolean {
  if (String(nodeEnv ?? '').toLowerCase() !== 'production') return false;
  if (!rawUrl?.trim()) return false;
  try {
    const { meta, options } = parseRedisUrlCompatible(rawUrl);
    if (meta.tls || meta.scheme === 'rediss') return false;
    const host = String(options.host ?? '').toLowerCase();
    if (isLikelyPrivateOrLocalRedisHost(host)) return false;
    warn(
      JSON.stringify({
        event: 'redis_url_insecure_scheme_production',
        scheme: meta.scheme,
        hostFingerprint: sensitiveFingerprint(host),
        hint: 'Prefer rediss:// with certificate verification for external Redis',
      }),
    );
    return true;
  } catch {
    return false;
  }
}

function isLikelyPrivateOrLocalRedisHost(host: string): boolean {
  if (!host) return true;
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return true;
  if (host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (/^10\.\d+\.\d+\.\d+$/.test(host)) return true;
  if (/^192\.168\.\d+\.\d+$/.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+$/.test(host)) return true;
  return false;
}

export function parseRedisUrlCompatible(rawUrl: string): {
  options: DrinkQuestRedisOptions;
  meta: RedisUrlParseMeta;
} {
  const sanitized = sanitizeRedisUrlInput(rawUrl);
  if (!sanitized) {
    throw new Error('redis_url_empty');
  }

  const scheme = detectScheme(sanitized);
  let parsed: Record<string, unknown>;
  try {
    parsed = parseRedisUrlLikeIoredis(sanitized);
  } catch {
    throw new Error('redis_url_invalid');
  }

  const host = asNonEmptyString(parsed.host);
  if (!host) {
    throw new Error('redis_url_missing_host');
  }

  const username = asNonEmptyString(parsed.username);
  const password = asNonEmptyString(parsed.password);
  const port = asPort(parsed.port);
  const family = asFamily(parsed.family);
  const originalDb =
    parsed.db != null && String(parsed.db).length > 0 ? String(parsed.db) : null;

  const tls = scheme === 'rediss';
  // tls: {} → TLS con verificación de certificados por defecto de Node.
  // Nunca rejectUnauthorized: false.

  const options: DrinkQuestRedisOptions = {
    host,
    port,
    db: 0,
  };
  if (username !== undefined) options.username = username;
  if (password !== undefined) options.password = password;
  if (family !== undefined) options.family = family;
  if (tls) options.tls = {};

  return {
    options,
    meta: {
      scheme,
      tls,
      hostPresent: true,
      port,
      hasUsername: username !== undefined,
      hasPassword: password !== undefined,
      originalDb,
      effectiveDb: 0,
    },
  };
}

/** Sanitización superficial; el parseo canónico es parseRedisUrlCompatible. */
export function normalizeRedisUrl(rawUrl: string): string {
  const sanitized = sanitizeRedisUrlInput(rawUrl);
  return sanitized.replace(/\/\d+(?=[?#]|$)/, '').replace(/[?&]db=\d+/gi, '');
}

export function redisOptionsFromUrl(rawUrl: string): DrinkQuestRedisOptions {
  return parseRedisUrlCompatible(rawUrl).options;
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

export function attachRedisErrorHandler(
  client: Redis,
  source: string,
  onError?: (message: string) => void,
): void {
  client.on('error', (err: unknown) => {
    const raw = err instanceof Error ? err.message : 'unknown';
    // Evitar volcar URLs con credenciales que a veces aparecen en mensajes ioredis.
    const message = raw
      .replace(/\b(?:redis|rediss):\/\/[^\s"']+/gi, '[REDACTED]')
      .replace(/AUTH\s+\S+/gi, 'AUTH [REDACTED]');
    if (onError) {
      onError(message);
      return;
    }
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
  const { options: base } = parseRedisUrlCompatible(rawUrl);
  const options: DrinkQuestRedisOptions = {
    ...base,
    ...overrides,
    db: 0,
  };
  if (base.tls) {
    const tlsOverride = options.tls;
    if (tlsOverride && typeof tlsOverride === 'object') {
      const typed = tlsOverride as { rejectUnauthorized?: boolean };
      if (typed.rejectUnauthorized === false) {
        options.tls = { ...typed, rejectUnauthorized: true };
      }
    } else if (!tlsOverride) {
      options.tls = {};
    }
  }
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

export function duplicateRedisClient(
  client: Redis,
  source = 'duplicate',
  onError?: (message: string) => void,
): Redis {
  const dup = client.duplicate({ db: 0 });
  attachRedisErrorHandler(dup, source, onError);
  return dup;
}

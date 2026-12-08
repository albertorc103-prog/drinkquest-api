import {
  Injectable,
  Logger,
  OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ThrottlerStorage } from '@nestjs/throttler';
import { createHash } from 'crypto';
import { RedisService } from '../redis/redis.service';

/** Namespace aislado; claves sin PII (huella SHA-256 del tracker Nest). */
export const THROTTLE_REDIS_KEY_PREFIX = 'dq:thrtl:v1:';
const REDIS_OP_TIMEOUT_MS = 250;
const MEMORY_SOFT_CAP = 5_000;
const MEMORY_HARD_CAP = 8_000;

/** Alineado a `@nestjs/throttler` (tipo no reexportado en el barrel v6). */
type ThrottlerStorageRecord = {
  totalHits: number;
  timeToExpire: number;
  isBlocked: boolean;
  timeToBlockExpire: number;
};

type MemoryBucket = {
  hits: number;
  expiresAtMs: number;
  blockedUntilMs: number;
};

/**
 * Lua atómico: bloqueo + INCR + PEXPIRE + SET bloqueo.
 * Evita claves sin TTL entre INCR y PEXPIRE.
 * Retorno: {hits, pttlMs, blocked(0|1), blockPttlMs}
 */
const INCREMENT_LUA = `
local hitsKey = KEYS[1]
local blockKey = KEYS[2]
local ttlMs = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
local blockMs = tonumber(ARGV[3])
local blockTtl = redis.call('PTTL', blockKey)
if blockTtl > 0 then
  local hits = tonumber(redis.call('GET', hitsKey) or '0')
  if hits <= 0 then hits = limit + 1 end
  return {hits, blockTtl, 1, blockTtl}
end
local hits = redis.call('INCR', hitsKey)
if hits == 1 then
  redis.call('PEXPIRE', hitsKey, ttlMs)
end
local pttl = redis.call('PTTL', hitsKey)
if pttl < 0 then
  redis.call('PEXPIRE', hitsKey, ttlMs)
  pttl = ttlMs
end
local blocked = 0
local blockPttl = 0
if hits > limit then
  redis.call('SET', blockKey, '1', 'PX', blockMs)
  blocked = 1
  blockPttl = blockMs
end
return {hits, pttl, blocked, blockPttl}
`;

/**
 * SEC-7A-20: almacenamiento Throttler compartido vía Redis (ioredis existente).
 *
 * Política de fallos (definitiva):
 * - Redis ready → contadores globales atómicos (Lua).
 * - Redis no ready / timeout / error → fallback memoria **del proceso**
 *   (límites locales; **nunca ilimitado**; **no** conserva techo multi-instancia).
 * - Fail-closed 503 opcional: `THROTTLE_FAIL_CLOSED_ON_REDIS_OUTAGE=1`
 *   (recomendado si ops acepta denegar auth/tráfico ante outage Redis).
 */
@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage, OnModuleDestroy {
  private readonly logger = new Logger(RedisThrottlerStorage.name);
  private readonly memory = new Map<string, MemoryBucket>();
  private redisFailLogged = false;
  private memoryHitsSincePrune = 0;

  constructor(private readonly redis: RedisService) {}

  onModuleDestroy(): void {
    this.memory.clear();
  }

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    // Nest Throttler v6 pasa ttl/blockDuration en **milisegundos**.
    const ttlMs = Math.max(1, ttl);
    const blockMs = Math.max(ttlMs, blockDuration || ttlMs);
    const storageKey = this.toStorageKey(key, throttlerName);

    const client = this.redis.client as { status?: string; eval?: Function };
    if (client?.status && client.status !== 'ready') {
      return this.onRedisUnavailable(storageKey, ttlMs, limit, blockMs, 'redis_not_ready');
    }

    try {
      return await this.withTimeout(
        this.incrementRedis(storageKey, ttlMs, limit, blockMs),
        REDIS_OP_TIMEOUT_MS,
      );
    } catch (err) {
      const reason = err instanceof Error ? err.message.slice(0, 120) : 'unknown';
      return this.onRedisUnavailable(storageKey, ttlMs, limit, blockMs, reason);
    }
  }

  private onRedisUnavailable(
    storageKey: string,
    ttlMs: number,
    limit: number,
    blockMs: number,
    reason: string,
  ): ThrottlerStorageRecord {
    if (!this.redisFailLogged) {
      this.redisFailLogged = true;
      this.logger.warn(
        JSON.stringify({
          event: 'throttler_redis_fallback_memory',
          error: reason,
          globalLimitGuaranteed: false,
        }),
      );
    }
    if (this.failClosedEnabled()) {
      throw new ServiceUnavailableException({
        code: 'THROTTLE_BACKEND_UNAVAILABLE',
        message: 'Rate limit backend temporarily unavailable',
      });
    }
    return this.incrementMemory(storageKey, ttlMs, limit, blockMs);
  }

  private failClosedEnabled(): boolean {
    const raw = String(process.env.THROTTLE_FAIL_CLOSED_ON_REDIS_OUTAGE ?? '')
      .trim()
      .toLowerCase();
    return raw === '1' || raw === 'true' || raw === 'yes';
  }

  private toStorageKey(key: string, throttlerName: string): string {
    const material = `${throttlerName}|${key}`;
    const digest = createHash('sha256').update(material).digest('hex').slice(0, 40);
    return `${THROTTLE_REDIS_KEY_PREFIX}${digest}`;
  }

  private async incrementRedis(
    storageKey: string,
    ttlMs: number,
    limit: number,
    blockMs: number,
  ): Promise<ThrottlerStorageRecord> {
    const hitsKey = `${storageKey}:h`;
    const blockKey = `${storageKey}:b`;
    const client = this.redis.client;

    const raw = (await client.eval(
      INCREMENT_LUA,
      2,
      hitsKey,
      blockKey,
      ttlMs,
      limit,
      blockMs,
    )) as [number, number, number, number];

    const hits = Number(raw?.[0]) || 0;
    const pttlMs = Number(raw?.[1]) || ttlMs;
    const blocked = Number(raw?.[2]) === 1;
    const blockPttlMs = Number(raw?.[3]) || 0;

    return {
      totalHits: hits,
      // Nest headers / Retry-After esperan segundos.
      timeToExpire: Math.max(1, Math.ceil(pttlMs / 1000)),
      isBlocked: blocked,
      timeToBlockExpire: blocked ? Math.max(1, Math.ceil(blockPttlMs / 1000)) : 0,
    };
  }

  private incrementMemory(
    storageKey: string,
    ttlMs: number,
    limit: number,
    blockMs: number,
  ): ThrottlerStorageRecord {
    const now = Date.now();
    this.memoryHitsSincePrune += 1;
    if (this.memoryHitsSincePrune >= 256 || this.memory.size >= MEMORY_SOFT_CAP) {
      this.pruneMemory(now);
      this.memoryHitsSincePrune = 0;
    }

    let bucket = this.memory.get(storageKey);
    if (!bucket || bucket.expiresAtMs <= now) {
      bucket = { hits: 0, expiresAtMs: now + ttlMs, blockedUntilMs: 0 };
      this.memory.set(storageKey, bucket);
    }

    if (bucket.blockedUntilMs > now) {
      return {
        totalHits: bucket.hits,
        timeToExpire: Math.max(1, Math.ceil((bucket.blockedUntilMs - now) / 1000)),
        isBlocked: true,
        timeToBlockExpire: Math.max(1, Math.ceil((bucket.blockedUntilMs - now) / 1000)),
      };
    }

    bucket.hits += 1;
    let isBlocked = false;
    let timeToBlockExpire = 0;
    if (bucket.hits > limit) {
      bucket.blockedUntilMs = now + blockMs;
      isBlocked = true;
      timeToBlockExpire = Math.max(1, Math.ceil(blockMs / 1000));
    }

    return {
      totalHits: bucket.hits,
      timeToExpire: Math.max(1, Math.ceil((bucket.expiresAtMs - now) / 1000)),
      isBlocked,
      timeToBlockExpire,
    };
  }

  private pruneMemory(now: number): void {
    for (const [k, b] of this.memory) {
      if (b.expiresAtMs <= now && b.blockedUntilMs <= now) {
        this.memory.delete(k);
      }
    }
    if (this.memory.size <= MEMORY_HARD_CAP) return;
    const excess = this.memory.size - MEMORY_HARD_CAP;
    let i = 0;
    for (const k of this.memory.keys()) {
      this.memory.delete(k);
      i += 1;
      if (i >= excess) break;
    }
  }

  /**
   * Timeout acotado. Si Redis responde tarde, el resultado se ignora para la
   * respuesta HTTP (puede haber quedado un hit en Redis → sesgo conservador).
   */
  private withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        settled = true;
        reject(new Error('throttler_redis_timeout'));
      }, ms);
      promise.then(
        (v) => {
          clearTimeout(timer);
          if (!settled) resolve(v);
        },
        (e) => {
          clearTimeout(timer);
          if (!settled) reject(e);
        },
      );
    });
  }
}

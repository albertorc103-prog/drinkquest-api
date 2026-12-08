import { createHash } from 'crypto';
import type { Redis } from 'ioredis';
import {
  WS_EVENT_RATE_LIMITS,
  consumeWsEventRateLimit,
  type WsEventRateLimitResult,
} from './ws-event-rate-limit.util';

const WS_RL_PREFIX = 'dq:wsrl:v1:';
const WINDOW_MS = 60_000;
const REDIS_OP_TIMEOUT_MS = 200;

/** Lua: no consume hit si ya está al límite (alineado con util in-memory). */
const CONSUME_LUA = `
local current = tonumber(redis.call('GET', KEYS[1]) or '0')
local limit = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
if current >= limit then
  local pttl = redis.call('PTTL', KEYS[1])
  if pttl < 0 then pttl = windowMs end
  return {0, pttl}
end
local hits = redis.call('INCR', KEYS[1])
if hits == 1 then
  redis.call('PEXPIRE', KEYS[1], windowMs)
end
return {1, 0}
`;

export type RedisLikeForWsRateLimit = {
  eval(
    script: string,
    numKeys: number,
    ...args: (string | number)[]
  ): Promise<unknown>;
};

/**
 * SEC-7A-20: rate limit WS compartido por instancia vía Redis.
 * Clave: hash(userId|event) — sin PII en claro.
 * Ante Redis down/timeout → fallback memoria local (nunca ilimitado).
 */
export async function consumeWsEventRateLimitDistributed(
  redis: RedisLikeForWsRateLimit | Redis | null | undefined,
  userId: string,
  eventName: string,
  nowMs: number = Date.now(),
): Promise<WsEventRateLimitResult> {
  const limit = WS_EVENT_RATE_LIMITS[eventName];
  if (limit === undefined) {
    return { allowed: true };
  }
  if (!redis || !userId) {
    return consumeWsEventRateLimit(userId, eventName, nowMs);
  }

  // Evita encolar comandos en offline queue de ioredis (status !== ready).
  const status = (redis as { status?: string }).status;
  if (typeof status === 'string' && status !== 'ready') {
    return consumeWsEventRateLimit(userId, eventName, nowMs);
  }

  const digest = createHash('sha256')
    .update(`${userId}|${eventName}`)
    .digest('hex')
    .slice(0, 40);
  const key = `${WS_RL_PREFIX}${digest}`;

  try {
    const raw = (await withTimeout(
      redis.eval(CONSUME_LUA, 1, key, limit, WINDOW_MS),
      REDIS_OP_TIMEOUT_MS,
    )) as [number, number];
    const allowed = Number(raw?.[0]) === 1;
    if (allowed) return { allowed: true };
    const retryAfterMs = Math.max(1, Number(raw?.[1]) || WINDOW_MS);
    return { allowed: false, retryAfterMs };
  } catch {
    // Fallback local: nunca ilimitado; no garantiza techo multi-instancia.
    return consumeWsEventRateLimit(userId, eventName, nowMs);
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      settled = true;
      reject(new Error('ws_rl_redis_timeout'));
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

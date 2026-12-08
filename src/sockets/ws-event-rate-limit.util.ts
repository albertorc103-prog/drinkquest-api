const WINDOW_MS = 60_000;
const MAX_MAP_ENTRIES = 10_000;

/** Límites por evento WS protegido (ventana 60 s, por usuario). */
export const WS_EVENT_RATE_LIMITS: Readonly<Record<string, number>> = {
  typing: 30,
  send_message: 60,
  toggle_reaction: 60,
  join_room: 20,
  read_message: 120,
  read_room: 120,
};

type Bucket = {
  hits: number[];
  lastAccessMs: number;
};

const buckets = new Map<string, Bucket>();

function pruneBucketHits(bucket: Bucket, now: number): void {
  const cutoff = now - WINDOW_MS;
  if (bucket.hits.length === 0) return;
  let start = 0;
  while (start < bucket.hits.length && bucket.hits[start] <= cutoff) {
    start += 1;
  }
  if (start > 0) {
    bucket.hits = bucket.hits.slice(start);
  }
}

/** Elimina buckets sin hits válidos en ventana (cada consumo, no solo al llenar el mapa). */
function pruneExpiredMapEntries(now: number, retainEmptyKey?: string): void {
  for (const [key, bucket] of buckets) {
    pruneBucketHits(bucket, now);
    if (bucket.hits.length === 0 && key !== retainEmptyKey) {
      buckets.delete(key);
    }
  }
  if (buckets.size <= MAX_MAP_ENTRIES) return;
  const sorted = [...buckets.entries()].sort(
    (a, b) => a[1].lastAccessMs - b[1].lastAccessMs,
  );
  const excess = buckets.size - MAX_MAP_ENTRIES;
  for (let i = 0; i < excess && i < sorted.length; i += 1) {
    buckets.delete(sorted[i][0]);
  }
}

export type WsEventRateLimitResult = {
  allowed: boolean;
  retryAfterMs?: number;
};

/**
 * Consumo atómico de cuota in-memory por `userId:eventName` (sliding window 60 s).
 * Eventos sin límite definido → permitidos.
 */
export function consumeWsEventRateLimit(
  userId: string,
  eventName: string,
  nowMs: number = Date.now(),
): WsEventRateLimitResult {
  const limit = WS_EVENT_RATE_LIMITS[eventName];
  if (limit === undefined) {
    return { allowed: true };
  }

  const key = `${userId}:${eventName}`;
  let bucket = buckets.get(key);
  if (!bucket) {
    bucket = { hits: [], lastAccessMs: nowMs };
    buckets.set(key, bucket);
  }
  bucket.lastAccessMs = nowMs;

  pruneBucketHits(bucket, nowMs);
  // No borrar el bucket activo vacío antes del push (rompía la ventana deslizante).
  pruneExpiredMapEntries(nowMs, key);

  if (bucket.hits.length >= limit) {
    const oldest = bucket.hits[0] ?? nowMs;
    const retryAfterMs = Math.max(1, oldest + WINDOW_MS - nowMs);
    return { allowed: false, retryAfterMs };
  }

  bucket.hits.push(nowMs);
  pruneExpiredMapEntries(nowMs);
  return { allowed: true };
}

/** Solo para pruebas unitarias. */
export function resetWsEventRateLimitStoreForTests(): void {
  buckets.clear();
}
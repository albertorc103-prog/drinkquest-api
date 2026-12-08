/**
 * SEC-7A-15 — presencia Redis acotada.
 *
 * Estrategia:
 * - SET `online:{userId}` = socket ids activos (multi-dispositivo).
 * - STRING `online_sock:{userId}:{socketId}` = marcador por socket con TTL.
 * - EXPIRE del SET renovado solo desde conexiones autenticadas vigentes.
 * - Podado de miembros huérfanos (socket muerto sin marcador) en mark/renew.
 *
 * TTL 120 s: cota de presencia pegada tras caída de instancia sin disconnect.
 * Renovación ~TTL/3 mantiene claves vivas sin timers agresivos.
 * NO confundir con revocación de sesión (sv/fid): la expiración solo afecta
 * presencia online, no invalida JWT ni familias.
 */

export const PRESENCE_ONLINE_TTL_SECONDS = 120;
export const PRESENCE_RENEW_INTERVAL_MS = 40_000;

export function onlinePresenceSetKey(userId: string): string {
  return `online:${userId}`;
}

export function onlineSocketMarkerKey(userId: string, socketId: string): string {
  return `online_sock:${userId}:${socketId}`;
}

export type RedisPresenceClient = {
  sadd(key: string, ...members: string[]): Promise<unknown>;
  srem(key: string, ...members: string[]): Promise<unknown>;
  scard(key: string): Promise<number>;
  smembers?(key: string): Promise<string[]>;
  expire(key: string, seconds: number): Promise<unknown>;
  set(key: string, value: string, ...args: unknown[]): Promise<unknown>;
  del(...keys: string[]): Promise<unknown>;
  exists(...keys: string[]): Promise<number>;
  pipeline?(): {
    exists(key: string): unknown;
    exec(): Promise<Array<[Error | null, unknown]> | null>;
  };
};

/** Marca socket online: SADD + marcador con TTL + EXPIRE del set + poda huérfanos. */
export async function markSocketOnline(
  redis: RedisPresenceClient,
  userId: string,
  socketId: string,
  ttlSeconds: number = PRESENCE_ONLINE_TTL_SECONDS,
): Promise<void> {
  if (!userId || !socketId) return;
  const setKey = onlinePresenceSetKey(userId);
  const markerKey = onlineSocketMarkerKey(userId, socketId);
  await redis.sadd(setKey, socketId);
  await redis.set(markerKey, '1', 'EX', ttlSeconds);
  await redis.expire(setKey, ttlSeconds);
  await pruneStaleOnlineMembers(redis, userId, ttlSeconds);
}

/** Renueva TTL solo para un socket autenticado vigente; poda huérfanos. */
export async function renewSocketOnline(
  redis: RedisPresenceClient,
  userId: string,
  socketId: string,
  ttlSeconds: number = PRESENCE_ONLINE_TTL_SECONDS,
): Promise<void> {
  if (!userId || !socketId) return;
  const setKey = onlinePresenceSetKey(userId);
  const markerKey = onlineSocketMarkerKey(userId, socketId);
  await redis.sadd(setKey, socketId);
  await redis.set(markerKey, '1', 'EX', ttlSeconds);
  await redis.expire(setKey, ttlSeconds);
  await pruneStaleOnlineMembers(redis, userId, ttlSeconds);
}

/** Quita un socket; no borra el set si quedan otros dispositivos. */
export async function removeSocketOnline(
  redis: RedisPresenceClient,
  userId: string,
  socketId: string,
): Promise<void> {
  if (!userId || !socketId) return;
  const setKey = onlinePresenceSetKey(userId);
  const markerKey = onlineSocketMarkerKey(userId, socketId);
  await redis.srem(setKey, socketId);
  await redis.del(markerKey);
}

/** Elimina presencia total (revocación de cuenta / limpieza forzada). */
export async function clearUserOnline(
  redis: RedisPresenceClient,
  userId: string,
): Promise<void> {
  if (!userId) return;
  const setKey = onlinePresenceSetKey(userId);
  let members: string[] = [];
  if (typeof redis.smembers === 'function') {
    members = await redis.smembers(setKey);
  }
  if (members.length > 0) {
    await redis.del(...members.map((id) => onlineSocketMarkerKey(userId, id)));
  }
  await redis.del(setKey);
}

/**
 * Quita del SET los socket ids cuyo marcador expiró (instancia caída).
 * Una conexión viva no mantiene indefinidamente registros muertos.
 *
 * Compatibilidad deploy/rollback (formato legacy = solo SET sin marcadores):
 * si **ningún** miembro tiene `online_sock:*`, no se hace SREM masivo
 * (evitar tumbar presencia de instancias antiguas); solo se acota con EXPIRE.
 * Cuando ya hay ≥1 marcador (formato nuevo), se podan los huérfanos sin marcador.
 */
export async function pruneStaleOnlineMembers(
  redis: RedisPresenceClient,
  userId: string,
  ttlSeconds: number = PRESENCE_ONLINE_TTL_SECONDS,
): Promise<number> {
  if (!userId || typeof redis.smembers !== 'function') return 0;
  const setKey = onlinePresenceSetKey(userId);
  const members = (await redis.smembers(setKey)) ?? [];
  if (!Array.isArray(members) || members.length === 0) return 0;

  const stale: string[] = [];
  let markerCount = 0;
  if (typeof redis.pipeline === 'function') {
    const pipe = redis.pipeline();
    for (const id of members) {
      pipe.exists(onlineSocketMarkerKey(userId, id));
    }
    const results = await pipe.exec();
    members.forEach((id, i) => {
      const exists = Number(results?.[i]?.[1] ?? 0) > 0;
      if (exists) markerCount += 1;
      else stale.push(id);
    });
  } else {
    for (const id of members) {
      const exists = (await redis.exists(onlineSocketMarkerKey(userId, id))) > 0;
      if (exists) markerCount += 1;
      else stale.push(id);
    }
  }

  if (markerCount === 0) {
    // SET legacy (pre-SEC-7A-15): no borrar miembros; acotar con TTL.
    await redis.expire(setKey, ttlSeconds);
    return 0;
  }

  if (stale.length > 0) {
    await redis.srem(setKey, ...stale);
  }
  return stale.length;
}

import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { RedisService } from '../redis/redis.service';
import {
  onlinePresenceSetKey,
  pruneStaleOnlineMembers,
} from './online-presence.util';

/**
 * Presencia en tiempo real: Redis `online:{userId}` (set de socket ids) es la autoridad.
 * SEC-7A-15: ante fallo Redis → fail-closed (offline), sin afirmar presencia pegada vía DB.
 * El flag `User.isOnline` en Postgres es caché secundaria; se sana cuando Redis confirma offline.
 */
@Injectable()
export class PresenceService {
  private readonly logger = new Logger(PresenceService.name);

  constructor(
    private readonly redis: RedisService,
    private readonly prisma: PrismaService,
  ) {}

  async areOnline(userIds: string[]): Promise<Map<string, boolean>> {
    const unique = [...new Set(userIds.filter((id) => !!id))];
    const map = new Map<string, boolean>();
    if (unique.length === 0) return map;

    try {
      for (const id of unique) {
        await pruneStaleOnlineMembers(this.redis.client, id);
      }

      const pipeline = this.redis.client.pipeline();
      for (const id of unique) {
        pipeline.scard(onlinePresenceSetKey(id));
      }
      const results = await pipeline.exec();
      const staleOnlineIds: string[] = [];

      unique.forEach((id, i) => {
        const count = Number(results?.[i]?.[1] ?? 0);
        const online = count > 0;
        map.set(id, online);
        if (!online) staleOnlineIds.push(id);
      });

      // Sana flags DB pegados en true tras reinicios / disconnects perdidos.
      if (staleOnlineIds.length > 0) {
        void this.prisma.user
          .updateMany({
            where: { id: { in: staleOnlineIds }, isOnline: true },
            data: { isOnline: false },
          })
          .catch((err) => {
            this.logger.warn(
              JSON.stringify({
                event: 'presence_db_heal_failed',
                error: err instanceof Error ? err.message : String(err),
              }),
            );
          });
      }

      return map;
    } catch (err) {
      this.logger.warn(
        JSON.stringify({
          event: 'presence_redis_fail_closed',
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      // SEC-7A-15: sin afirmar presencia ante fallo Redis (no fallback a isOnline pegado).
      for (const id of unique) {
        map.set(id, false);
      }
      return map;
    }
  }
}

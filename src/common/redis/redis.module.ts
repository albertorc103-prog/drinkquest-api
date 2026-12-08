import { Global, Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { REDIS_CLIENT } from './redis.constants';
import { RedisService } from './redis.service';
import {
  createRedisClient,
  createRedisClientFromOptions,
  warnIfInsecureProductionRedisUrl,
} from './redis-url.util';

@Global()
@Module({
  providers: [
    {
      provide: REDIS_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const url = config.get<string>('redis.url');
        const nodeEnv = config.get<string>('app.nodeEnv') ?? process.env.NODE_ENV;
        const logger = new Logger('RedisModule');
        warnIfInsecureProductionRedisUrl(url, nodeEnv, (m) => logger.warn(m));
        if (url) return createRedisClient(url);
        return createRedisClientFromOptions({
          host: config.get<string>('redis.host'),
          port: config.get<number>('redis.port'),
          password: config.get<string>('redis.password'),
        });
      },
    },
    RedisService,
  ],
  exports: [REDIS_CLIENT, RedisService],
})
export class RedisModule {}

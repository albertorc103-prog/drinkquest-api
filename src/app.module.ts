import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { GlobalExceptionFilter } from './common/filters/global-exception.filter';
import { AppThrottlerGuard } from './common/guards/app-throttler.guard';
import { RequestLoggingInterceptor } from './common/interceptors/request-logging.interceptor';
import { RedisService } from './common/redis/redis.service';
import { RedisThrottlerStorage } from './common/throttler/redis-throttler.storage';
import { AdminModule } from './modules/admin/admin.module';
import { AuthModule } from './modules/auth/auth.module';
import { EmailVerifiedGuard } from './modules/auth/guards/email-verified.guard';
import { BarMissionsModule } from './modules/bar-missions/bar-missions.module';
import { BarsModule } from './modules/bars/bars.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { ChatModule } from './modules/chat/chat.module';
import { CommercialLeadsModule } from './modules/commercial-leads/commercial-leads.module';
import { DrinksModule } from './modules/drinks/drinks.module';
import { FeedModule } from './modules/feed/feed.module';
import { FriendsModule } from './modules/friends/friends.module';
import { ReportsModule } from './modules/reports/reports.module';
import { MissionsModule } from './modules/missions/missions.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { PromotionsModule } from './modules/promotions/promotions.module';
import { QrModule } from './modules/qr/qr.module';
import { SpecialDrinksModule } from './modules/special-drinks/special-drinks.module';
import { RooftopModule } from './modules/rooftop/rooftop.module';
import { ReservationsModule } from './modules/reservations/reservations.module';
import { GlobalEventsModule } from './modules/global-events/global-events.module';
import { VenueEventsModule } from './modules/venue-events/venue-events.module';
import { LeaderboardModule } from './modules/leaderboard/leaderboard.module';
import { MagazineModule } from './modules/magazine/magazine.module';
import { PlaceVisitsModule } from './modules/place-visits/place-visits.module';
import { UploadsModule } from './modules/uploads/uploads.module';
import { UsersModule } from './modules/users/users.module';
import { AppConfigModule } from './config/config.module';
import { DatabaseModule } from './database/database.module';
import { HealthModule } from './common/health/health.module';
import { RedisModule } from './common/redis/redis.module';
import { RealtimeModule } from './common/realtime/realtime.module';
import { LoggerModule } from './common/logger/logger.module';
import { SocketsModule } from './sockets/sockets.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, envFilePath: ['.env'] }),
    AppConfigModule,
    LoggerModule,
    DatabaseModule,
    RedisModule,
    RealtimeModule,
    // SEC-7A-20: storage Redis compartido; cuotas TTL/limit sin cambio.
    ThrottlerModule.forRootAsync({
      imports: [RedisModule],
      inject: [RedisService],
      useFactory: (redis: RedisService) => ({
        throttlers: [
          {
            // La app móvil hace muchas lecturas concurrentes (home + feed + notificaciones).
            ttl: parseInt(process.env.THROTTLE_TTL_MS ?? '60000', 10),
            limit: parseInt(process.env.THROTTLE_LIMIT ?? '300', 10),
          },
        ],
        storage: new RedisThrottlerStorage(redis),
      }),
    }),
    HealthModule,
    AuthModule,
    UsersModule,
    FriendsModule,
    ReportsModule,
    ChatModule,
    DrinksModule,
    QrModule,
    MissionsModule,
    FeedModule,
    BarsModule,
    PaymentsModule,
    AdminModule,
    PromotionsModule,
    NotificationsModule,
    UploadsModule,
    SpecialDrinksModule,
    BarMissionsModule,
    RooftopModule,
    ReservationsModule,
    GlobalEventsModule,
    VenueEventsModule,
    LeaderboardModule,
    MagazineModule,
    PlaceVisitsModule,
    CommercialLeadsModule,
    SocketsModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: AppThrottlerGuard },
    { provide: APP_GUARD, useClass: EmailVerifiedGuard },
    { provide: APP_FILTER, useClass: GlobalExceptionFilter },
    { provide: APP_INTERCEPTOR, useClass: RequestLoggingInterceptor },
  ],
})
export class AppModule {}

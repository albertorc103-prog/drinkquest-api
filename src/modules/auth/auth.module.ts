import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { NotificationsModule } from '../notifications/notifications.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { UsersModule } from '../users/users.module';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { EmailVerificationAccessService } from './email-verification-access.service';
import { EmailVerifiedGuard } from './guards/email-verified.guard';
import { PermissionsGuard } from './guards/permissions.guard';
import { JwtStrategy } from './strategies/jwt.strategy';

@Module({
  imports: [
    PassportModule.register({ defaultStrategy: 'jwt' }),
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.getOrThrow<string>('auth.accessSecret'),
        signOptions: {
          algorithm: 'HS256' as const,
          expiresIn: config.get<string>('auth.accessExpires', '15m') as `${number}m`,
        },
        verifyOptions: {
          algorithms: ['HS256'],
        },
      }),
    }),
    NotificationsModule,
    SubscriptionsModule,
    UsersModule,
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    JwtStrategy,
    PermissionsGuard,
    JwtAuthGuard,
    EmailVerificationAccessService,
    EmailVerifiedGuard,
  ],
  exports: [
    AuthService,
    JwtModule,
    PermissionsGuard,
    JwtAuthGuard,
    EmailVerificationAccessService,
    EmailVerifiedGuard,
  ],
})
export class AuthModule {}

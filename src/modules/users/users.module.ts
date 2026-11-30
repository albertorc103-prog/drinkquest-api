import { Module, forwardRef } from '@nestjs/common';
import { AccessRevocationService } from '../../common/auth/access-revocation.service';
import { RedisModule } from '../../common/redis/redis.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { UploadsModule } from '../uploads/uploads.module';
import { AccountDeletionService } from './account-deletion.service';
import { BarAccountDeletionService } from './bar-account-deletion.service';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

@Module({
  imports: [UploadsModule, RedisModule, NotificationsModule, forwardRef(() => SubscriptionsModule)],
  controllers: [UsersController],
  providers: [
    UsersService,
    AccountDeletionService,
    BarAccountDeletionService,
    AccessRevocationService,
  ],
  exports: [
    UsersService,
    AccountDeletionService,
    BarAccountDeletionService,
    AccessRevocationService,
  ],
})
export class UsersModule {}

import { Module } from '@nestjs/common';
import { HealthModule } from '../../common/health/health.module';
import { AuthModule } from '../auth/auth.module';
import { PaymentsModule } from '../payments/payments.module';
import { PromotionsModule } from '../promotions/promotions.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { UploadsModule } from '../uploads/uploads.module';
import { UsersModule } from '../users/users.module';
import { AdminAccountDeletionController } from './admin-account-deletion.controller';
import { AdminPromotionsController } from './admin-promotions.controller';
import { AdminSubscriptionsController } from './admin-subscriptions.controller';
import { AdminController } from './admin.controller';
import { AdminBarsMenuService } from './admin-bars-menu.service';
import { AdminService } from './admin.service';

@Module({
  imports: [
    AuthModule,
    SubscriptionsModule,
    PaymentsModule,
    PromotionsModule,
    UsersModule,
    UploadsModule,
    HealthModule,
  ],
  controllers: [
    AdminController,
    AdminSubscriptionsController,
    AdminPromotionsController,
    AdminAccountDeletionController,
  ],
  providers: [AdminService, AdminBarsMenuService],
})
export class AdminModule {}

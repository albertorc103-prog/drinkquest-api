import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { AdminCommercialLeadsController } from './admin-commercial-leads.controller';
import { CommercialLeadsController } from './commercial-leads.controller';
import { CommercialLeadsService } from './commercial-leads.service';

@Module({
  imports: [NotificationsModule],
  controllers: [CommercialLeadsController, AdminCommercialLeadsController],
  providers: [CommercialLeadsService],
  exports: [CommercialLeadsService],
})
export class CommercialLeadsModule {}

import { Module } from '@nestjs/common';
import { FcmE8PrivacyController } from './fcm-e8-privacy.controller';
import { FcmService } from './fcm.service';
import { MailService } from './mail.service';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';

const itPrivacyControllers =
  String(process.env.DRINKQUEST_IT_ENV || '') === '1' ? [FcmE8PrivacyController] : [];

@Module({
  controllers: [NotificationsController, ...itPrivacyControllers],
  providers: [NotificationsService, MailService, FcmService],
  exports: [NotificationsService, MailService, FcmService],
})
export class NotificationsModule {}

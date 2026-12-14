import { Module } from '@nestjs/common';
import { StorageDeletionService } from './storage-deletion.service';
import { StorageE7JobsController } from './storage-e7-jobs.controller';
import { StorageObjectLifecycleService } from './storage-object-lifecycle.service';
import { StorageService } from './storage.service';
import { UploadsController } from './uploads.controller';

const e7Controllers =
  String(process.env.DRINKQUEST_IT_ENV || '') === '1' ? [StorageE7JobsController] : [];

@Module({
  controllers: [UploadsController, ...e7Controllers],
  providers: [StorageService, StorageDeletionService, StorageObjectLifecycleService],
  exports: [StorageService, StorageDeletionService, StorageObjectLifecycleService],
})
export class UploadsModule {}

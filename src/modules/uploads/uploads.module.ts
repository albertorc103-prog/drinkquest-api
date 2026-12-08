import { Module } from '@nestjs/common';
import { StorageDeletionService } from './storage-deletion.service';
import { StorageObjectLifecycleService } from './storage-object-lifecycle.service';
import { StorageService } from './storage.service';
import { UploadsController } from './uploads.controller';

@Module({
  controllers: [UploadsController],
  providers: [StorageService, StorageDeletionService, StorageObjectLifecycleService],
  exports: [StorageService, StorageDeletionService, StorageObjectLifecycleService],
})
export class UploadsModule {}

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Logger,
  NotFoundException,
  Param,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequireVerifiedEmail } from '../auth/decorators/require-verified-email.decorator';
import { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { PrismaService } from '../../database/prisma.service';
import { StorageService } from './storage.service';
import { StorageDeletionService } from './storage-deletion.service';
import { StorageObjectLifecycleService } from './storage-object-lifecycle.service';
import { detectUploadContent, UPLOAD_SIZE_LIMITS } from './upload-mime.util';
import {
  assertUploadFolderAuthorized,
  isUploadFolder,
  UPLOAD_FOLDERS,
  UploadFolder,
} from './upload-folder-auth.util';

function assertUploadFolder(folder: string): UploadFolder {
  if (!isUploadFolder(folder)) {
    throw new BadRequestException(
      `folder must be one of the following values: ${UPLOAD_FOLDERS.join(', ')}`,
    );
  }
  return folder;
}

@ApiTags('uploads')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('uploads')
export class UploadsController {
  private readonly logger = new Logger(UploadsController.name);

  constructor(
    private readonly storage: StorageService,
    private readonly prisma: PrismaService,
    private readonly lifecycle: StorageObjectLifecycleService,
    private readonly storageDeletion: StorageDeletionService,
  ) {}

  @Post('direct')
  @RequireVerifiedEmail()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Sube imagen/audio vía API (multipart → MinIO/R2). Object key generado en servidor.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        folder: { type: 'string', enum: [...UPLOAD_FOLDERS] },
        file: { type: 'string', format: 'binary' },
      },
      required: ['folder', 'file'],
    },
  })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 8 * 1024 * 1024 },
    }),
  )
  async direct(
    @CurrentUser() user: JwtPayload,
    @UploadedFile() file: { buffer: Buffer; mimetype?: string; originalname?: string } | undefined,
    @Body('folder') folderRaw: string,
    @Body('objectKey') objectKeyClient?: string,
    @Body('key') keyClient?: string,
  ) {
    // Cliente no elige object key / path.
    if (objectKeyClient || keyClient) {
      throw new BadRequestException('objectKey no permitido; el servidor genera la clave.');
    }
    const folder = assertUploadFolder(folderRaw);

    // Autorización por rol/permisos ANTES de cualquier escritura en storage o BD.
    assertUploadFolderAuthorized(
      { role: user.role, permissions: user.permissions },
      folder,
    );

    if (!file?.buffer?.length) {
      throw new BadRequestException('Archivo requerido (campo file).');
    }
    const maxBytes = UPLOAD_SIZE_LIMITS[folder] ?? 5 * 1024 * 1024;
    if (file.buffer.length > maxBytes) {
      throw new BadRequestException(`Archivo excede el límite de ${maxBytes} bytes.`);
    }

    const detected = detectUploadContent(file.buffer, file.mimetype, folder);
    if (!detected.ok) {
      throw new BadRequestException(detected.reason);
    }

    const result = await this.storage.uploadObject(
      folder,
      file.buffer,
      detected.mime,
      user.sub,
    );

    try {
      const asset = await this.prisma.$transaction(async (tx) => {
        await this.lifecycle.ensureActiveOnUpload(tx, {
          objectKey: result.key,
          ownerUserId: user.sub,
          folder,
        });
        return tx.uploadAsset.create({
          data: {
            ownerUserId: user.sub,
            folder,
            objectKey: result.key,
            publicUrl: result.publicUrl,
            mimeType: detected.mime,
            sizeBytes: file.buffer.length,
          },
        });
      });

      this.logger.log(
        JSON.stringify({
          event: 'upload_direct_saved',
          uploadOwnerHash: user.sub.slice(0, 8),
          folder,
          key: result.key,
          size: file.buffer.length,
          mime: detected.mime,
          status: 'ok',
        }),
      );
      return { id: asset.id, key: result.key, publicUrl: result.publicUrl };
    } catch (err) {
      // Sin DeleteObject directo: encola lifecycle/outbox (PENDING_DELETE → worker).
      try {
        await this.prisma.$transaction(async (tx) => {
          await this.storageDeletion.enqueueKeys(
            tx,
            [result.key],
            user.sub,
            'upload_register_failed',
          );
        });
      } catch (enqueueErr) {
        this.logger.warn(
          JSON.stringify({
            event: 'upload_register_failed_enqueue_error',
            keySuffix: result.key.slice(-24),
            error:
              enqueueErr instanceof Error ? enqueueErr.message : 'unknown',
          }),
        );
      }
      throw err;
    }
  }

  @Delete(':uploadId')
  @RequireVerifiedEmail()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Elimina un upload propio vía lifecycle/outbox (sin DeleteObject directo inseguro).',
  })
  async deleteOwned(
    @CurrentUser() user: JwtPayload,
    @Param('uploadId') uploadId: string,
  ) {
    const asset = await this.prisma.uploadAsset.findUnique({
      where: { id: uploadId },
    });
    if (!asset) throw new NotFoundException('Upload no encontrado.');
    if (asset.ownerUserId !== user.sub) {
      throw new ForbiddenException('No puedes eliminar este archivo.');
    }

    // Protocolo seguro: PENDING_DELETE + outbox; worker hace DeleteObject tras scan.
    await this.prisma.$transaction(async (tx) => {
      await tx.uploadAsset.delete({ where: { id: uploadId } });
      await this.storageDeletion.enqueueKeys(
        tx,
        [asset.objectKey],
        user.sub,
        'user_upload_delete',
      );
    });

    this.logger.log(
      JSON.stringify({
        event: 'upload_delete_enqueued',
        uploadId,
        uploadOwnerHash: user.sub.slice(0, 8),
        status: 'ok',
      }),
    );
    return { ok: true, deletion: 'enqueued' };
  }
}

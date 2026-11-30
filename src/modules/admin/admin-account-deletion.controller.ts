import { Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { StorageDeletionJobStatus, SubscriptionCancellationJobStatus } from '@prisma/client';
import { ApiAuthForbiddenResponses } from '../../common/decorators/api-auth-forbidden.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PrismaService } from '../../database/prisma.service';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { AuthPermission } from '../auth/permissions/auth-permission.enum';
import { SubscriptionCancellationService } from '../subscriptions/subscription-cancellation.service';
import { StorageDeletionService } from '../uploads/storage-deletion.service';

/**
 * Visibilidad operativa y reintentos controlados de outboxes de eliminación de cuentas.
 * No cancela Stripe ni purga auditorías automáticamente.
 */
@ApiTags('admin')
@ApiBearerAuth()
@ApiAuthForbiddenResponses()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/account-deletion')
export class AdminAccountDeletionController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storageDeletion: StorageDeletionService,
    private readonly subscriptionCancellation: SubscriptionCancellationService,
  ) {}

  @Get('storage-jobs')
  @RequirePermissions(AuthPermission.MANAGE_USERS)
  @ApiOperation({ summary: 'Listar jobs de purga de storage (filtro opcional por status)' })
  listStorage(@Query('status') status?: StorageDeletionJobStatus) {
    return this.prisma.storageDeletionJob.findMany({
      where: status ? { status } : undefined,
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  @Get('subscription-jobs')
  @RequirePermissions(AuthPermission.MANAGE_SUBSCRIPTIONS)
  @ApiOperation({ summary: 'Listar jobs de cancelación de suscripción' })
  listSubscription(@Query('status') status?: SubscriptionCancellationJobStatus) {
    return this.prisma.subscriptionCancellationJob.findMany({
      where: status ? { status } : undefined,
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  @Get('audits')
  @RequirePermissions(AuthPermission.MANAGE_USERS)
  @ApiOperation({ summary: 'Listar auditorías de eliminación (sin PII de email)' })
  listAudits() {
    return this.prisma.accountDeletionAudit.findMany({
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  @Post('storage-jobs/:id/retry')
  @RequirePermissions(AuthPermission.MANAGE_USERS)
  @ApiOperation({ summary: 'Reencolar job FAILED/ABANDONED de storage' })
  retryStorage(@Param('id') id: string) {
    return this.storageDeletion.requeueJob(id);
  }

  @Post('subscription-jobs/:id/retry')
  @RequirePermissions(AuthPermission.MANAGE_SUBSCRIPTIONS)
  @ApiOperation({
    summary: 'Reencolar job de cancelación (FAILED/ABANDONED/BLOCKED). No cancela Stripe por sí solo.',
  })
  retrySubscription(@Param('id') id: string) {
    return this.subscriptionCancellation.requeueJob(id);
  }
}

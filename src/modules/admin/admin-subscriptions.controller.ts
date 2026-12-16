import { Body, Controller, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ApiAuthForbiddenResponses } from '../../common/decorators/api-auth-forbidden.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { AuthPermission } from '../auth/permissions/auth-permission.enum';
import { AdminGrantTrialExceptionDto } from '../payments/dto/admin-grant-trial-exception.dto';
import { BarTrialEligibilityService } from '../payments/bar-trial-eligibility.service';
import { AdminSubscriptionsService } from '../subscriptions/admin-subscriptions.service';
import { AdminActivateSubscriptionDto } from '../subscriptions/dto/admin-activate-subscription.dto';
import { AdminExtendTrialDto } from '../subscriptions/dto/admin-extend-trial.dto';
import { AdminSubscriptionActionDto } from '../subscriptions/dto/admin-subscription-action.dto';

@ApiTags('admin-subscriptions')
@ApiBearerAuth()
@ApiAuthForbiddenResponses()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions(AuthPermission.MANAGE_SUBSCRIPTIONS)
@Controller('admin/bars')
export class AdminSubscriptionsController {
  constructor(
    private readonly adminSubscriptions: AdminSubscriptionsService,
    private readonly trialEligibility: BarTrialEligibilityService,
  ) {}

  @Patch(':id/activate')
  @ApiOperation({ summary: 'Activa o reactiva la suscripción del local' })
  activate(
    @CurrentUser() admin: JwtPayload,
    @Param('id') barId: string,
    @Body() dto: AdminActivateSubscriptionDto,
  ) {
    return this.adminSubscriptions.activateSubscription(barId, admin.sub, dto);
  }

  @Patch(':id/suspend')
  @ApiOperation({ summary: 'Suspende la suscripción del local' })
  suspend(
    @CurrentUser() admin: JwtPayload,
    @Param('id') barId: string,
    @Body() dto: AdminSubscriptionActionDto,
  ) {
    return this.adminSubscriptions.suspendSubscription(barId, admin.sub, dto.reason);
  }

  @Patch(':id/trial/extend')
  @ApiOperation({ summary: 'Extiende el periodo de prueba' })
  extendTrial(
    @CurrentUser() admin: JwtPayload,
    @Param('id') barId: string,
    @Body() dto: AdminExtendTrialDto,
  ) {
    return this.adminSubscriptions.extendTrial(barId, admin.sub, dto.days, dto.reason);
  }

  @Post(':id/trial/exception')
  @ApiOperation({
    summary:
      'Autoriza una excepción de un solo uso para un segundo trial (TRIAL-04). No reinicia un trial activo.',
  })
  grantTrialException(
    @CurrentUser() admin: JwtPayload,
    @Param('id') barId: string,
    @Body() dto: AdminGrantTrialExceptionDto,
  ) {
    return this.trialEligibility.grantAdminException({
      barId,
      adminUserId: admin.sub,
      reason: dto.reason,
      validityDays: dto.validityDays,
    });
  }

  @Patch(':id/qr/enable')
  enableQr(
    @CurrentUser() admin: JwtPayload,
    @Param('id') barId: string,
    @Body() dto: AdminSubscriptionActionDto,
  ) {
    return this.adminSubscriptions.enableQr(barId, admin.sub, dto.reason);
  }

  @Patch(':id/qr/disable')
  disableQr(
    @CurrentUser() admin: JwtPayload,
    @Param('id') barId: string,
    @Body() dto: AdminSubscriptionActionDto,
  ) {
    return this.adminSubscriptions.disableQr(barId, admin.sub, dto.reason);
  }

  @Patch(':id/promotions/enable')
  enablePromotions(
    @CurrentUser() admin: JwtPayload,
    @Param('id') barId: string,
    @Body() dto: AdminSubscriptionActionDto,
  ) {
    return this.adminSubscriptions.enablePromotions(barId, admin.sub, dto.reason);
  }

  @Patch(':id/promotions/disable')
  disablePromotions(
    @CurrentUser() admin: JwtPayload,
    @Param('id') barId: string,
    @Body() dto: AdminSubscriptionActionDto,
  ) {
    return this.adminSubscriptions.disablePromotions(barId, admin.sub, dto.reason);
  }
}

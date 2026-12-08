import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ReportStatus } from '@prisma/client';
import { ApiAuthForbiddenResponses } from '../../common/decorators/api-auth-forbidden.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { AuthPermission } from '../auth/permissions/auth-permission.enum';
import { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { HealthService } from '../../common/health/health.service';
import { AdminService } from './admin.service';
import { AdminBarsMenuService } from './admin-bars-menu.service';
import { AdminSetBarMenuDto } from './dto/admin-set-bar-menu.dto';
import { ResolveReportDto } from './dto/resolve-report.dto';
import { SetUserRoleDto } from './dto/set-user-role.dto';

@ApiTags('admin')
@ApiBearerAuth()
@ApiAuthForbiddenResponses()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin')
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly adminBarsMenu: AdminBarsMenuService,
    private readonly health: HealthService,
  ) {}

  @Get('system/health')
  @RequirePermissions(AuthPermission.MANAGE_USERS)
  @ApiOperation({
    summary:
      'Diagnóstico operativo autorizado (sin secretos). Brevo verify cacheado; no usar como healthcheck público.',
  })
  systemHealth() {
    return this.health.getAdminHealth();
  }

  @Get('analytics/growth')
  @RequirePermissions(AuthPermission.VIEW_ANALYTICS)
  @ApiOperation({ summary: 'Serie de crecimiento agregada (7d, 30d, 6m, 12m)' })
  growth(@Query('range') range?: string) {
    return this.admin.growthAnalytics(range ?? '6m');
  }

  @Get('analytics')
  @RequirePermissions(AuthPermission.VIEW_ANALYTICS)
  @ApiOperation({ summary: 'Métricas globales (requiere view_analytics)' })
  analytics() {
    return this.admin.analytics();
  }

  @Get('users')
  @RequirePermissions(AuthPermission.MANAGE_USERS)
  @ApiOperation({ summary: 'Listar usuarios (requiere manage_users)' })
  users(@Query('page') page?: string) {
    return this.admin.listUsers(parseInt(page ?? '1', 10));
  }

  @Get('bars')
  @RequirePermissions(AuthPermission.MANAGE_BARS)
  @ApiOperation({ summary: 'Listar locales (requiere manage_bars)' })
  bars() {
    return this.admin.listBars();
  }

  @Get('bars/:id')
  @RequirePermissions(AuthPermission.MANAGE_BARS)
  @ApiOperation({ summary: 'Detalle de un local con suscripción y branding' })
  bar(@Param('id') id: string) {
    return this.admin.getBar(id);
  }

  @Get('bars/:id/menu')
  @RequirePermissions(AuthPermission.MANAGE_BARS)
  @ApiOperation({ summary: 'Catálogo completo con bebidas asignadas al local (QR)' })
  getBarMenu(@Param('id') id: string) {
    return this.adminBarsMenu.getBarMenu(id);
  }

  @Put('bars/:id/menu')
  @RequirePermissions(AuthPermission.MANAGE_BARS)
  @ApiOperation({ summary: 'Asigna bebidas del catálogo al local (Explorer: máx. 15)' })
  setBarMenu(@Param('id') id: string, @Body() body: AdminSetBarMenuDto) {
    return this.adminBarsMenu.setBarMenu(id, body.items);
  }

  @Get('reports')
  @RequirePermissions(AuthPermission.MODERATE_CONTENT)
  @ApiOperation({ summary: 'Listar reportes (requiere moderate_content)' })
  reports(@Query('status') status?: ReportStatus) {
    return this.admin.listReports(status);
  }

  @Patch('reports/:id')
  @RequirePermissions(AuthPermission.MODERATE_CONTENT)
  @ApiOperation({ summary: 'Resolver reporte (requiere moderate_content)' })
  resolve(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() body: ResolveReportDto,
  ) {
    return this.admin.resolveReport(id, body.status, body.adminNotes, user.sub);
  }

  @Patch('users/:id/role')
  @RequirePermissions(AuthPermission.MANAGE_USERS)
  @ApiOperation({
    summary:
      'Cambiar rol de usuario con control jerárquico (requiere manage_users; roles administrativos exclusivos de SUPER_ADMIN)',
  })
  setRole(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SetUserRoleDto,
  ) {
    return this.admin.setUserRole(user?.sub, id, body.role);
  }
}

import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiAuthForbiddenResponses } from '../../common/decorators/api-auth-forbidden.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { AuthPermission } from '../auth/permissions/auth-permission.enum';
import { CommercialLeadsService } from './commercial-leads.service';
import {
  AdminListCommercialLeadsQueryDto,
  AdminUpdateCommercialLeadDto,
} from './dto/admin-commercial-lead.dto';

@ApiTags('admin-commercial-leads')
@ApiBearerAuth()
@ApiAuthForbiddenResponses()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions(AuthPermission.MANAGE_BARS)
@Controller('admin/commercial-leads')
export class AdminCommercialLeadsController {
  constructor(private readonly leads: CommercialLeadsService) {}

  @Get()
  @ApiOperation({ summary: 'Listar solicitudes comerciales (paginado / filtros)' })
  list(@Query() query: AdminListCommercialLeadsQueryDto) {
    return this.leads.listAdmin(query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Detalle de una solicitud comercial' })
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.leads.getAdmin(id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Actualizar estado comercial de la solicitud' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AdminUpdateCommercialLeadDto,
  ) {
    return this.leads.updateAdmin(id, body);
  }
}

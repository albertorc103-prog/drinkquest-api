import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { MagazineSection } from '@prisma/client';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { AuthPermission } from '../auth/permissions/auth-permission.enum';
import { CreateMagazineEditorialDto } from './dto/create-magazine-editorial.dto';
import { UpdateMagazineEditorialDto } from './dto/update-magazine-editorial.dto';
import { CreateMagazineEditorialInput, MagazineService } from './magazine.service';

@ApiTags('magazine')
@Controller()
export class MagazineController {
  constructor(private readonly magazine: MagazineService) {}

  @Get('magazine/feed')
  @ApiOperation({ summary: 'Feed editorial Strong / Para Date' })
  feed(@Query('section') section?: string, @Query('page') page?: string) {
    const resolved = this.parseSection(section);
    return this.magazine.feed(resolved, parseInt(page ?? '1', 10));
  }

  @Get('admin/magazine')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @ApiBearerAuth()
  @RequirePermissions(AuthPermission.MODERATE_CONTENT)
  listAdmin(@Query('section') section?: string) {
    const resolved = section ? this.parseSection(section) : undefined;
    return this.magazine.listAdmin(resolved);
  }

  @Post('admin/magazine')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @ApiBearerAuth()
  @RequirePermissions(AuthPermission.MODERATE_CONTENT)
  create(@Body() body: CreateMagazineEditorialDto) {
    return this.magazine.create({
      ...body,
      section: this.parseSection(String(body.section)),
    });
  }

  @Patch('admin/magazine/:id')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @ApiBearerAuth()
  @RequirePermissions(AuthPermission.MODERATE_CONTENT)
  update(@Param('id') id: string, @Body() body: UpdateMagazineEditorialDto) {
    const { section, ...rest } = body;
    const patch: Partial<CreateMagazineEditorialInput> = { ...rest };
    if (section) {
      patch.section = this.parseSection(String(section));
    }
    return this.magazine.update(id, patch);
  }

  @Delete('admin/magazine/:id')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @ApiBearerAuth()
  @RequirePermissions(AuthPermission.MODERATE_CONTENT)
  remove(@Param('id') id: string) {
    return this.magazine.remove(id);
  }

  private parseSection(raw?: string): MagazineSection {
    const v = String(raw ?? '').trim().toUpperCase().replace('-', '_');
    if (v === 'STRONG' || v === 'FUERTE') return MagazineSection.STRONG;
    if (v === 'PARA_DATE' || v === 'DATE' || v === 'PARADATE') return MagazineSection.PARA_DATE;
    return MagazineSection.STRONG;
  }
}

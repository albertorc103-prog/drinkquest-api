import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RequireVerifiedEmail } from '../auth/decorators/require-verified-email.decorator';
import { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { BarDeletionAssistanceDto } from './dto/bar-deletion-assistance.dto';
import { SyncGamificationDto } from './dto/user-gamification.dto';
import { DeleteAccountDto } from './dto/delete-account.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { UsersService } from './users.service';

@ApiTags('users')
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  me(@CurrentUser() user: JwtPayload) {
    return this.users.getOwnProfileWithProgress(user.sub);
  }

  @Patch('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  update(@CurrentUser() user: JwtPayload, @Body() body: UpdateProfileDto) {
    return this.users.updateProfile(user.sub, body);
  }

  @Post('me/delete')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Throttle({ default: { limit: 5, ttl: 600_000 } })
  @ApiOperation({
    summary: 'Eliminar la cuenta propia USER o BAR (requiere contraseña; irreversible)',
    description:
      'USER: hard delete personal. BAR: cierre comercial + hard delete del titular solo si no hay suscripción Stripe pendiente de política. Si hay Stripe vinculado sin cancelación operativa → 409 BAR_DELETION_REQUIRES_ASSISTANCE. ADMIN rechazado. `{ deleted: true, purgeStatus }` compatible con Android.',
  })
  deleteAccount(@CurrentUser() user: JwtPayload, @Body() body: DeleteAccountDto) {
    // El userId sale exclusivamente del JWT (CurrentUser), nunca del body.
    return this.users.deleteOwnAccount(user.sub, body.password);
  }

  @Post('me/bar-deletion-assistance-request')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Throttle({ default: { limit: 5, ttl: 600_000 } })
  @ApiOperation({
    summary: 'Solicitar cierre asistido de cuenta BAR (no elimina)',
    description:
      'Registra una solicitud para revisión operativa cuando el hard-delete automático está bloqueado por compromiso Stripe. No cancela Stripe ni borra la cuenta.',
  })
  requestBarDeletionAssistance(
    @CurrentUser() user: JwtPayload,
    @Body() body: BarDeletionAssistanceDto,
  ) {
    return this.users.requestBarDeletionAssistance(user.sub, body.password, body.note);
  }

  @Post('me/daily-login')
  @RequireVerifiedEmail()
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  recordDailyLogin(@CurrentUser() user: JwtPayload) {
    return this.users.recordDailyLogin(user.sub);
  }

  @Patch('me/gamification')
  @RequireVerifiedEmail()
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  syncGamification(@CurrentUser() user: JwtPayload, @Body() body: SyncGamificationDto) {
    return this.users.syncGamification(user.sub, body);
  }

  @Get('search')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  search(@CurrentUser() user: JwtPayload, @Query('q') q: string) {
    return this.users.search(q ?? '', user.sub);
  }

  /** Perfil social consultable (amigos / público). Ruta estática antes de :id. */
  @Get('social/:id')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  socialProfile(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.users.getSocialProfile(id, user.sub);
  }

  @Get(':id')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  profile(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.users.getProfile(id, user.sub);
  }
}

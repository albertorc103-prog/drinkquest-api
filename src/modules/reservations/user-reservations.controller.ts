import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { RequireVerifiedEmail } from '../auth/decorators/require-verified-email.decorator';
import { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { CreateReservationDto } from './dto/reservation.dto';
import { ReservationsService } from './reservations.service';

@ApiTags('reservations')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.USER)
@Controller('reservations')
export class UserReservationsController {
  constructor(private readonly reservations: ReservationsService) {}

  @Get('bars')
  @ApiOperation({ summary: 'Bares Legend que aceptan reservas de mesa' })
  bookableBars() {
    return this.reservations.listBookableBars();
  }

  @Get('me')
  @ApiOperation({ summary: 'Mis reservas de mesa' })
  mine(@CurrentUser() user: JwtPayload) {
    return this.reservations.listForUser(user.sub);
  }

  @Post()
  @RequireVerifiedEmail()
  @ApiOperation({ summary: 'Crear reserva (nombre, personas, fecha; sin depósito)' })
  create(@CurrentUser() user: JwtPayload, @Body() dto: CreateReservationDto) {
    return this.reservations.create(user.sub, dto);
  }

  @Patch(':id/cancel')
  @RequireVerifiedEmail()
  @ApiOperation({ summary: 'Cancelar mi reserva' })
  cancel(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.reservations.cancelByUser(user.sub, id);
  }

  @Delete(':id')
  @RequireVerifiedEmail()
  @ApiOperation({ summary: 'Eliminar una reserva cuya fecha ya pasó' })
  remove(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.reservations.deletePastByUser(user.sub, id);
  }
}

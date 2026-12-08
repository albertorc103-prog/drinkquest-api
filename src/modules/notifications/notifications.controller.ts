import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import {
  RegisterDeviceTokenDto,
  UnregisterDeviceTokenDto,
} from './dto/device-token.dto';
import { UpdateNotificationPreferencesDto } from './dto/notification-preferences.dto';
import { MarkCategoryReadDto } from './dto/mark-category-read.dto';
import { NotificationsService } from './notifications.service';

@ApiTags('notifications')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  list(@CurrentUser() user: JwtPayload, @Query('page') page?: string) {
    return this.notifications.list(user.sub, parseInt(page ?? '1', 10));
  }

  @Get('unread-count')
  unreadCount(@CurrentUser() user: JwtPayload) {
    return this.notifications.unreadCount(user.sub);
  }

  @Get('unread-by-category')
  unreadByCategory(@CurrentUser() user: JwtPayload) {
    return this.notifications.unreadByCategory(user.sub);
  }

  @Get('preferences')
  getPreferences(@CurrentUser() user: JwtPayload) {
    return this.notifications.getPreferences(user.sub);
  }

  @Patch('preferences')
  updatePreferences(
    @CurrentUser() user: JwtPayload,
    @Body() body: UpdateNotificationPreferencesDto,
  ) {
    return this.notifications.updatePreferences(user.sub, body);
  }

  @Post('device-tokens')
  registerDeviceToken(
    @CurrentUser() user: JwtPayload,
    @Body() body: RegisterDeviceTokenDto,
  ) {
    // Android 2.0.6: body sin fid; la familia sale del access JWT (SEC-7A-19 / C.3.2).
    return this.notifications.registerDeviceToken(
      user.sub,
      body.token,
      body.platform ?? 'android',
      user.fid,
    );
  }

  @Delete('device-tokens')
  unregisterDeviceToken(
    @CurrentUser() user: JwtPayload,
    @Body() body: UnregisterDeviceTokenDto,
  ) {
    return this.notifications.unregisterDeviceToken(user.sub, body.token);
  }

  @Patch(':id/read')
  markRead(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.notifications.markRead(user.sub, id);
  }

  @Post('read-all')
  markAllRead(@CurrentUser() user: JwtPayload) {
    return this.notifications.markAllRead(user.sub);
  }

  @Post('read-category')
  markCategoryRead(
    @CurrentUser() user: JwtPayload,
    @Body() body: MarkCategoryReadDto,
  ) {
    const raw = String(body.category ?? '').toLowerCase();
    const category =
      raw === 'promotions' || raw === 'promos'
        ? 'promotions'
        : raw === 'rooftop'
          ? 'rooftop'
          : raw === 'cocktails' || raw === 'cocktail'
            ? 'cocktails'
            : null;
    if (!category) {
      return this.notifications.unreadByCategory(user.sub);
    }
    return this.notifications.markCategoryRead(user.sub, category);
  }
}

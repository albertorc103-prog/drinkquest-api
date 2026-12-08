import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RequireVerifiedEmail } from '../auth/decorators/require-verified-email.decorator';
import { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { UsersService } from '../users/users.service';
import { BlockUserDto } from './dto/block-user.dto';
import { SendFriendRequestDto } from './dto/send-friend-request.dto';
import { FriendsService } from './friends.service';

@ApiTags('friends')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('friends')
export class FriendsController {
  constructor(
    private readonly friends: FriendsService,
    private readonly users: UsersService,
  ) {}

  @Get()
  list(@CurrentUser() user: JwtPayload) {
    return this.friends.listFriends(user.sub);
  }

  @Get('requests')
  requests(@CurrentUser() user: JwtPayload) {
    return this.friends.pendingRequests(user.sub);
  }

  @Get('requests/sent')
  sentRequests(@CurrentUser() user: JwtPayload) {
    return this.friends.sentRequests(user.sub);
  }

  @Get('blocked')
  blocked(@CurrentUser() user: JwtPayload) {
    return this.friends.listBlocked(user.sub);
  }

  @Get('profile/:userId')
  socialProfile(@CurrentUser() user: JwtPayload, @Param('userId') userId: string) {
    return this.users.getSocialProfile(userId, user.sub);
  }

  @Post('requests')
  @RequireVerifiedEmail()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  send(@CurrentUser() user: JwtPayload, @Body() body: SendFriendRequestDto) {
    return this.friends.sendRequest(user.sub, body.receiverId, body.message);
  }

  @Post('requests/:id/accept')
  @RequireVerifiedEmail()
  accept(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.friends.respond(user.sub, id, true);
  }

  @Post('requests/:id/reject')
  @RequireVerifiedEmail()
  reject(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.friends.respond(user.sub, id, false);
  }

  @Post('requests/:id/cancel')
  @RequireVerifiedEmail()
  cancel(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.friends.cancelRequest(user.sub, id);
  }

  /** Operación protectora: permitida sin email verificado (SEC-7A-13 / D.3.1). */
  @Post('block')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  block(@CurrentUser() user: JwtPayload, @Body() body: BlockUserDto) {
    return this.friends.block(user.sub, body.targetId);
  }

  /** Operación protectora: permitida sin email verificado (SEC-7A-13 / D.3.1). */
  @Delete('block/:targetId')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  unblock(@CurrentUser() user: JwtPayload, @Param('targetId') targetId: string) {
    return this.friends.unblock(user.sub, targetId);
  }

  @Delete(':friendId')
  @RequireVerifiedEmail()
  remove(@CurrentUser() user: JwtPayload, @Param('friendId') friendId: string) {
    return this.friends.removeFriend(user.sub, friendId);
  }
}

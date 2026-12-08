import { Body, Controller, Delete, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RequireVerifiedEmail } from '../auth/decorators/require-verified-email.decorator';
import { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { CreateGroupChatDto } from './dto/create-group-chat.dto';
import { MarkChatMessageReadDto } from './dto/mark-chat-message-read.dto';
import { OpenChatRoomDto } from './dto/open-chat-room.dto';
import { SendChatMessageDto } from './dto/send-chat-message.dto';
import { ToggleChatReactionDto } from './dto/toggle-chat-reaction.dto';
import { ChatService } from './chat.service';

@ApiTags('chat')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('chat')
export class ChatController {
  constructor(private readonly chat: ChatService) {}

  @Get('summary')
  summary(@CurrentUser() user: JwtPayload) {
    return this.chat.getSummary(user.sub);
  }

  @Get('rooms')
  rooms(@CurrentUser() user: JwtPayload) {
    return this.chat.myRooms(user.sub);
  }

  @Post('rooms')
  @RequireVerifiedEmail()
  open(@CurrentUser() user: JwtPayload, @Body() body: OpenChatRoomDto) {
    return this.chat.getOrCreateRoom(user.sub, body.friendId);
  }

  @Post('groups')
  @RequireVerifiedEmail()
  createGroup(
    @CurrentUser() user: JwtPayload,
    @Body() body: CreateGroupChatDto,
  ) {
    return this.chat.createGroup(user.sub, body);
  }

  @Get('rooms/:roomId/messages')
  messages(
    @CurrentUser() user: JwtPayload,
    @Param('roomId') roomId: string,
    @Query('cursor') cursor?: string,
  ) {
    return this.chat.messages(roomId, user.sub, cursor);
  }

  @Post('rooms/:roomId/messages')
  @RequireVerifiedEmail()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async send(
    @CurrentUser() user: JwtPayload,
    @Param('roomId') roomId: string,
    @Body() body: SendChatMessageDto,
  ) {
    return this.chat.sendMessage(
      roomId,
      user.sub,
      body.body,
      body.imageUrl,
      body.audioUrl,
      body.audioDurationMs,
      body.replyToId,
    );
  }

  @Post('messages/:messageId/reactions')
  @RequireVerifiedEmail()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  toggleReaction(
    @CurrentUser() user: JwtPayload,
    @Param('messageId') messageId: string,
    @Body() body: ToggleChatReactionDto,
  ) {
    return this.chat.toggleReaction(messageId, user.sub, body.emoji);
  }

  @Post('rooms/:roomId/read')
  readRoom(@CurrentUser() user: JwtPayload, @Param('roomId') roomId: string) {
    return this.chat.markRoomRead(roomId, user.sub);
  }

  /** Operación protectora (ocultar sala): OPEN sin email verificado (SEC-7A-13 / D.3.1). */
  @Delete('rooms/:roomId')
  hideRoom(@CurrentUser() user: JwtPayload, @Param('roomId') roomId: string) {
    return this.chat.hideRoom(roomId, user.sub);
  }

  @Post('messages/:messageId/read')
  read(
    @CurrentUser() user: JwtPayload,
    @Param('messageId') messageId: string,
    @Body() body: MarkChatMessageReadDto,
  ) {
    return this.chat.markRead(messageId, user.sub, body.roomId);
  }
}

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import { ToBoolean } from '../../common/transforms/to-boolean.util';
import { ALLOWED_REACTION_EMOJI_LIST } from '../../modules/chat/chat-reaction-emojis.constant';

export class JoinRoomDto {
  @ApiProperty()
  @IsUUID('4')
  roomId!: string;
}

export class TypingDto {
  @ApiProperty()
  @IsUUID('4')
  roomId!: string;

  @ApiProperty()
  @ToBoolean()
  @IsBoolean()
  typing!: boolean;
}

export class SendMessageWsDto {
  @ApiProperty()
  @IsUUID('4')
  roomId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  text?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  @Matches(/^(https:\/\/).+/i)
  imageUrl?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  replyToId?: string;
}

export class ToggleReactionWsDto {
  @ApiProperty()
  @IsUUID('4')
  messageId!: string;

  @ApiProperty({ enum: [...ALLOWED_REACTION_EMOJI_LIST] })
  @IsString()
  @IsIn([...ALLOWED_REACTION_EMOJI_LIST])
  emoji!: string;
}

export class ReadMessageWsDto {
  @ApiProperty()
  @IsUUID('4')
  messageId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  roomId?: string;
}

export class ReadRoomDto {
  @ApiProperty()
  @IsUUID('4')
  roomId!: string;
}
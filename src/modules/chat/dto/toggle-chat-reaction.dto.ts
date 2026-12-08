import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsString } from 'class-validator';
import { ALLOWED_REACTION_EMOJI_LIST } from '../chat-reaction-emojis.constant';

export class ToggleChatReactionDto {
  @ApiProperty({ enum: [...ALLOWED_REACTION_EMOJI_LIST] })
  @IsString()
  @IsIn([...ALLOWED_REACTION_EMOJI_LIST])
  emoji!: string;
}
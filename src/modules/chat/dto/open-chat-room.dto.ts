import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

export class OpenChatRoomDto {
  @ApiProperty()
  @IsUUID('4')
  friendId!: string;
}
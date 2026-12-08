import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsUUID } from 'class-validator';
import { ToBoolean } from '../../../common/transforms/to-boolean.util';

export class SetBarMenuDto {
  @ApiProperty()
  @IsUUID('4')
  drinkId!: string;

  @ApiProperty()
  @ToBoolean()
  @IsBoolean()
  active!: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @ToBoolean()
  @IsBoolean()
  featured?: boolean;
}
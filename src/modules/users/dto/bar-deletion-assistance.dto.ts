import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class BarDeletionAssistanceDto {
  @ApiProperty({ description: 'Contraseña actual del titular BAR.' })
  @IsString()
  @MinLength(1)
  password!: string;

  @ApiPropertyOptional({ maxLength: 1000 })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

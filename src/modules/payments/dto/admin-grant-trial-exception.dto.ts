import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';

export class AdminGrantTrialExceptionDto {
  @ApiProperty({ description: 'Motivo auditable de la excepción (mín. 8 caracteres)' })
  @IsString()
  @MinLength(8)
  @MaxLength(500)
  reason!: string;

  @ApiPropertyOptional({
    description: 'Vigencia de la autorización en días (1–90). Default 30. No extiende un trial activo.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(90)
  validityDays?: number;
}

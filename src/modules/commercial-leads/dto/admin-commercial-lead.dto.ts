import { ApiPropertyOptional } from '@nestjs/swagger';
import { CommercialLeadPlanInterest, CommercialLeadStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsBoolean, IsEnum, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export class AdminListCommercialLeadsQueryDto {
  @ApiPropertyOptional({ enum: CommercialLeadStatus })
  @IsOptional()
  @IsEnum(CommercialLeadStatus)
  status?: CommercialLeadStatus;

  @ApiPropertyOptional({ enum: CommercialLeadPlanInterest })
  @IsOptional()
  @IsEnum(CommercialLeadPlanInterest)
  planInterest?: CommercialLeadPlanInterest;

  @ApiPropertyOptional({ description: 'Búsqueda en establecimiento, contacto o email.' })
  @IsOptional()
  @IsString()
  q?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}

export class AdminUpdateCommercialLeadDto {
  @ApiPropertyOptional({ enum: CommercialLeadStatus })
  @IsOptional()
  @IsEnum(CommercialLeadStatus)
  status?: CommercialLeadStatus;

  @ApiPropertyOptional({
    description: 'Si true, actualiza lastContactedAt a ahora (p. ej. al pasar a CONTACTED).',
  })
  @IsOptional()
  @IsBoolean()
  touchLastContacted?: boolean;
}

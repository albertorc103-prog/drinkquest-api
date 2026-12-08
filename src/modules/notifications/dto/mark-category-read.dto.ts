import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString } from 'class-validator';

const NOTIFICATION_READ_CATEGORIES = [
  'promotions',
  'promos',
  'rooftop',
  'cocktails',
  'cocktail',
] as const;

export class MarkCategoryReadDto {
  @ApiPropertyOptional({ enum: [...NOTIFICATION_READ_CATEGORIES] })
  @IsOptional()
  @IsString()
  @IsIn([...NOTIFICATION_READ_CATEGORIES])
  category?: string;
}
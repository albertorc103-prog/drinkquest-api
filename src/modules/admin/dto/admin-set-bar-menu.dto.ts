import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsOptional, IsUUID, ValidateNested } from 'class-validator';
import { ToBoolean } from '../../../common/transforms/to-boolean.util';

export class AdminSetBarMenuItemDto {
  @IsUUID()
  drinkId!: string;

  @IsOptional()
  @ToBoolean()
  @IsBoolean()
  active?: boolean;

  @IsOptional()
  @ToBoolean()
  @IsBoolean()
  featured?: boolean;
}

export class AdminSetBarMenuDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AdminSetBarMenuItemDto)
  items!: AdminSetBarMenuItemDto[];
}

import { ApiProperty } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsEnum } from 'class-validator';

const NON_STRING_SENTINEL = Symbol('non_string_role');

export class SetUserRoleDto {
  @ApiProperty({
    enum: Role,
    description: 'Nuevo rol asignado al usuario objetivo.',
    example: Role.ADMIN,
  })
  @Transform(({ value }) => (typeof value === 'string' ? value : NON_STRING_SENTINEL))
  @IsEnum(Role, {
    message: 'role debe ser uno de: USER, BAR, ADMIN, SUPER_ADMIN',
  })
  role!: Role;
}

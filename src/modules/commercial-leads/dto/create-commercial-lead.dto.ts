import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  Equals,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  COMMERCIAL_LEAD_LIMITS,
  COMMERCIAL_LEAD_PLAN_INPUT,
} from '../commercial-lead.constants';

export class CreateCommercialLeadDto {
  @ApiProperty({ maxLength: COMMERCIAL_LEAD_LIMITS.establishmentName })
  @IsString()
  @MinLength(1)
  @MaxLength(COMMERCIAL_LEAD_LIMITS.establishmentName)
  establishmentName!: string;

  @ApiProperty({ maxLength: COMMERCIAL_LEAD_LIMITS.contactName })
  @IsString()
  @MinLength(1)
  @MaxLength(COMMERCIAL_LEAD_LIMITS.contactName)
  contactName!: string;

  @ApiProperty({ maxLength: COMMERCIAL_LEAD_LIMITS.email })
  @IsString()
  @MinLength(3)
  @MaxLength(COMMERCIAL_LEAD_LIMITS.email)
  email!: string;

  @ApiProperty({ maxLength: COMMERCIAL_LEAD_LIMITS.phone })
  @IsString()
  @MinLength(7)
  @MaxLength(COMMERCIAL_LEAD_LIMITS.phone)
  phone!: string;

  @ApiProperty({
    description: 'Ciudad y estado (campo único del formulario web).',
    maxLength: COMMERCIAL_LEAD_LIMITS.cityState,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(COMMERCIAL_LEAD_LIMITS.cityState)
  cityState!: string;

  @ApiProperty({ enum: COMMERCIAL_LEAD_PLAN_INPUT })
  @IsString()
  @IsIn([...COMMERCIAL_LEAD_PLAN_INPUT])
  planInterest!: string;

  @ApiPropertyOptional({ maxLength: COMMERCIAL_LEAD_LIMITS.establishmentType })
  @IsOptional()
  @IsString()
  @MaxLength(COMMERCIAL_LEAD_LIMITS.establishmentType)
  establishmentType?: string;

  @ApiPropertyOptional({ maxLength: COMMERCIAL_LEAD_LIMITS.socialLinks })
  @IsOptional()
  @IsString()
  @MaxLength(COMMERCIAL_LEAD_LIMITS.socialLinks)
  socialLinks?: string;

  @ApiPropertyOptional({
    description: 'Mensaje adicional / comentarios.',
    maxLength: COMMERCIAL_LEAD_LIMITS.comments,
  })
  @IsOptional()
  @IsString()
  @MaxLength(COMMERCIAL_LEAD_LIMITS.comments)
  message?: string;

  @ApiProperty({ description: 'Debe ser true.' })
  @IsBoolean()
  @Equals(true, { message: 'Debes aceptar el aviso de privacidad.' })
  privacyAccepted!: boolean;

  @ApiPropertyOptional({
    description: 'Versión del aviso aceptado. Si se omite, usa la versión configurada en el servidor.',
    maxLength: COMMERCIAL_LEAD_LIMITS.privacyPolicyVersion,
  })
  @IsOptional()
  @IsString()
  @MaxLength(COMMERCIAL_LEAD_LIMITS.privacyPolicyVersion)
  privacyPolicyVersion?: string;

  /**
   * Honeypot anti-bot. Los clientes legítimos deben enviarlo vacío u omitirlo.
   * Si viene con contenido, la API responde éxito sin persistir.
   */
  @ApiPropertyOptional({ description: 'Campo trampa anti-spam (dejar vacío).' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  website?: string;
}

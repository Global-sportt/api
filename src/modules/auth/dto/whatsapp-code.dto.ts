import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, Matches } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { normalizeColombianMobile } from '@/common/phone/phone-number';
import type { ClientType } from '@/common/types/client';

const MOBILE_PATTERN = /^573\d{9}$/;
const MOBILE_MESSAGE =
  'phone debe ser un celular colombiano de 10 dígitos (por ejemplo 3001234567).';

/** Deja el celular en el formato canónico `57` + 10 dígitos. */
function toCanonicalMobile({ value }: { value: unknown }): unknown {
  if (typeof value !== 'string') return value;
  return normalizeColombianMobile(value) ?? value.trim();
}

/**
 * Envío del código. Es el único dato de la solicitud: el servidor no recibe
 * correo, contraseña ni identificador de cuenta.
 */
export class WhatsAppCodeRequestDto {
  @ApiProperty({
    example: '3001234567',
    description:
      'Celular que recibe el código por WhatsApp (10 dígitos; se acepta +57).',
  })
  @Transform(toCanonicalMobile)
  @IsString({ message: MOBILE_MESSAGE })
  @Matches(MOBILE_PATTERN, { message: MOBILE_MESSAGE })
  phone!: string;
}

export class WhatsAppCodeResponseDto {
  @ApiProperty()
  message!: string;

  @ApiPropertyOptional({
    description:
      'Solo en desarrollo con AUTH_DEV_EXPOSE_TOKENS=true. Nunca en producción.',
    type: Object,
  })
  dev?: { code: string };
}

export class WhatsAppCodeVerifyDto {
  @ApiProperty({ example: '3001234567' })
  @Transform(toCanonicalMobile)
  @IsString({ message: MOBILE_MESSAGE })
  @Matches(MOBILE_PATTERN, { message: MOBILE_MESSAGE })
  phone!: string;

  @ApiProperty({
    example: '123456',
    description: 'Código de 6 dígitos; vence a los 15 minutos y sirve una vez.',
  })
  @IsString({ message: 'code debe tener 6 dígitos.' })
  @Matches(/^\d{6}$/, { message: 'code debe tener 6 dígitos.' })
  code!: string;

  @ApiPropertyOptional({ enum: ['web', 'mobile'], default: 'web' })
  @IsOptional()
  @IsIn(['web', 'mobile'])
  client?: ClientType;
}

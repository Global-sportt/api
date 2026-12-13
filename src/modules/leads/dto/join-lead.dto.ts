import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  Equals,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { normalizeEmail } from '@/common/utils/crypto.util';
import {
  JOIN_LEAD_CONSENT_VERSION_PATTERN,
  JOIN_LEAD_CONTROL_CHARS_PATTERN,
  JOIN_LEAD_LIMITS,
  JOIN_LEAD_PHONE_PATTERN,
  JOIN_LEAD_SOURCE_PATTERN,
  JOIN_LEAD_SPORTS,
  type JoinLeadSport,
} from '../join-lead.constants';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/**
 * Cuerpo exacto que envía `submitJoinLead` del sitio público
 * (`cliente-cu-integracion/src/public/joinLead.ts`). El `whitelist` de la API
 * rechaza campos extra, así que este DTO es el contrato completo: estos campos
 * y ninguno más.
 */
export class JoinLeadDto {
  @ApiProperty({ example: 'Canchas El Estadio', minLength: 2, maxLength: 120 })
  @Transform(trim)
  @IsString()
  @MinLength(JOIN_LEAD_LIMITS.businessName.min)
  @MaxLength(JOIN_LEAD_LIMITS.businessName.max)
  @Matches(JOIN_LEAD_CONTROL_CHARS_PATTERN, {
    message: 'El nombre del negocio contiene caracteres no permitidos.',
  })
  businessName!: string;

  @ApiProperty({ example: 'Medellín', minLength: 2, maxLength: 80 })
  @Transform(trim)
  @IsString()
  @MinLength(JOIN_LEAD_LIMITS.city.min)
  @MaxLength(JOIN_LEAD_LIMITS.city.max)
  @Matches(JOIN_LEAD_CONTROL_CHARS_PATTERN, {
    message: 'La ciudad contiene caracteres no permitidos.',
  })
  city!: string;

  @ApiProperty({
    example: ['futbol', 'padel'],
    enum: JOIN_LEAD_SPORTS,
    isArray: true,
    minItems: 1,
    maxItems: JOIN_LEAD_LIMITS.sports,
  })
  @IsArray()
  @ArrayMinSize(1, { message: 'Elige al menos un deporte.' })
  @ArrayMaxSize(JOIN_LEAD_LIMITS.sports)
  @IsIn(JOIN_LEAD_SPORTS, { each: true, message: 'Deporte no reconocido.' })
  sports!: JoinLeadSport[];

  @ApiProperty({ example: 'Ana Pérez', minLength: 2, maxLength: 120 })
  @Transform(trim)
  @IsString()
  @MinLength(JOIN_LEAD_LIMITS.contactName.min)
  @MaxLength(JOIN_LEAD_LIMITS.contactName.max)
  @Matches(JOIN_LEAD_CONTROL_CHARS_PATTERN, {
    message: 'El nombre de contacto contiene caracteres no permitidos.',
  })
  contactName!: string;

  @ApiProperty({ example: 'ana@sede.co', maxLength: 254 })
  @Transform(({ value }) =>
    typeof value === 'string' ? normalizeEmail(value) : value,
  )
  @IsEmail({}, { message: 'El correo de contacto no es válido.' })
  @MaxLength(JOIN_LEAD_LIMITS.contactEmail)
  contactEmail!: string;

  @ApiProperty({ example: '+57 300 111 2233', minLength: 7, maxLength: 40 })
  @Transform(trim)
  @IsString()
  @MinLength(JOIN_LEAD_LIMITS.contactPhone.min)
  @MaxLength(JOIN_LEAD_LIMITS.contactPhone.max)
  @Matches(JOIN_LEAD_PHONE_PATTERN, {
    message: 'El teléfono solo admite dígitos, espacios y + ( ) - .',
  })
  contactPhone!: string;

  @ApiProperty({
    example: true,
    description:
      'Autorización del tratamiento de datos. Debe ser `true`: sin consentimiento no se notifica la solicitud.',
  })
  @IsBoolean()
  @Equals(true, {
    message: 'Se necesita la autorización para tratar los datos.',
  })
  consent!: boolean;

  @ApiProperty({
    example: '0.1',
    description:
      'Versión del aviso de tratamiento aceptado. La API la compara con LEADS_CONSENT_VERSION.',
  })
  @Transform(trim)
  @IsString()
  @MaxLength(JOIN_LEAD_LIMITS.consentVersion)
  @Matches(JOIN_LEAD_CONSENT_VERSION_PATTERN, {
    message: 'La versión del consentimiento no es válida.',
  })
  consentVersion!: string;

  @ApiProperty({
    example: 'web:/unete',
    description: 'Origen del formulario, con la forma `web:/unete`.',
  })
  @Transform(trim)
  @IsString()
  @MaxLength(JOIN_LEAD_LIMITS.source)
  @Matches(JOIN_LEAD_SOURCE_PATTERN, {
    message: 'El origen de la solicitud no es válido.',
  })
  source!: string;
}

/**
 * Respuesta pública. Es deliberadamente genérica: no devuelve el contenido de
 * la solicitud, ni el destinatario de negocio, ni identificadores internos.
 */
export class JoinLeadAcceptedDto {
  @ApiProperty({
    example:
      'Recibimos tu solicitud de sede. Te escribiremos al contacto que dejaste.',
  })
  message!: string;
}

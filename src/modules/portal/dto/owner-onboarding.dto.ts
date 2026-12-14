import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsDefined,
  IsEmail,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { normalizeEmail } from '@/common/utils/crypto.util';
import { NATIONAL_ID_PATTERN } from '@/modules/users/profile.constants';
import { PortalEstablishmentDto } from './portal-establishment.dto';

export const OWNER_DISPLAY_NAME_MAX_LENGTH = 120;

/** Dueño que se crea junto con su primera sede. */
export class OnboardingOwnerDto {
  @ApiProperty({ example: 'dueno@example.com' })
  @Transform(({ value }) =>
    typeof value === 'string' ? normalizeEmail(value) : value,
  )
  @IsEmail({}, { message: 'El correo no es válido.' })
  @MaxLength(254)
  email!: string;

  @ApiProperty({
    example: '1012345678',
    description: 'Cédula de ciudadanía (6 a 10 dígitos, solo números).',
  })
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().replace(/\D/g, '') : value,
  )
  @IsString()
  @Matches(NATIONAL_ID_PATTERN, {
    message: 'nationalId debe tener entre 6 y 10 dígitos.',
  })
  nationalId!: string;

  @ApiProperty({
    example: 'Camila Ríos',
    maxLength: OWNER_DISPLAY_NAME_MAX_LENGTH,
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(OWNER_DISPLAY_NAME_MAX_LENGTH)
  displayName!: string;

  @ApiProperty({
    example: 'una-frase-larga-y-fácil-de-recordar',
    minLength: 12,
    maxLength: 128,
    writeOnly: true,
  })
  @IsString()
  @MinLength(12, { message: 'La contraseña debe tener al menos 12 caracteres.' })
  @MaxLength(128, { message: 'La contraseña no puede superar 128 caracteres.' })
  password!: string;
}

/**
 * Alta conjunta dueño + primera sede.
 *
 * La sede usa el contrato de portal (`PortalEstablishmentDto`): el owner es
 * siempre el usuario que se acaba de crear, nunca un `ownerUserId` externo.
 */
export class OwnerOnboardingDto {
  @ApiProperty({ type: OnboardingOwnerDto })
  @IsDefined({ message: 'El bloque user es obligatorio.' })
  @ValidateNested()
  @Type(() => OnboardingOwnerDto)
  user!: OnboardingOwnerDto;

  @ApiProperty({ type: PortalEstablishmentDto })
  @IsDefined({ message: 'El bloque establishment es obligatorio.' })
  @ValidateNested()
  @Type(() => PortalEstablishmentDto)
  establishment!: PortalEstablishmentDto;
}

/** Nombre previo del bloque de sede; conservado para los consumidores internos. */
export { PortalEstablishmentDto as OnboardingEstablishmentDto };

import { Transform } from 'class-transformer';
import {
  IsDateString,
  Equals,
  IsEmail,
  IsEnum,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { ProfileSex } from '@prisma/client';
import { normalizeEmail } from '@/common/utils/crypto.util';
import {
  NATIONAL_ID_PATTERN,
  PROFILE_FIELD_LIMITS,
  PROFILE_SEX_VALUES,
} from '@/modules/users/profile.constants';
import { IsResidenceCity } from '../residence-catalog';

export class RegisterDto {
  @ApiProperty({ example: 'dueno@example.com' })
  @Transform(({ value }) =>
    typeof value === 'string' ? normalizeEmail(value) : value,
  )
  @IsEmail({}, { message: 'El correo no es válido.' })
  @MaxLength(254)
  email!: string;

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

  @ApiProperty({ example: 'Camila', maxLength: 80 })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(PROFILE_FIELD_LIMITS.firstName)
  firstName!: string;

  @ApiProperty({ example: 'Ríos', maxLength: 80 })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(PROFILE_FIELD_LIMITS.lastName)
  lastName!: string;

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

  @ApiProperty({ example: 'Calle 45 #12-34' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(PROFILE_FIELD_LIMITS.residenceAddress)
  residenceAddress!: string;

  @ApiProperty({ example: 'CO', enum: ['CO'] })
  @Equals('CO', { message: 'El país de residencia debe ser Colombia (CO).' })
  residenceCountry!: string;

  @ApiProperty({ example: '11001', description: 'Código DIVIPOLA de GET /auth/residence-cities.' })
  @IsResidenceCity()
  residenceCityCode!: string;

  @ApiProperty({ example: 'Bogotá' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(PROFILE_FIELD_LIMITS.residenceCity)
  residenceCity!: string;

  @ApiProperty({
    example: '1995-08-20',
    description: 'Fecha de nacimiento (YYYY-MM-DD).',
  })
  @IsDateString({ strict: true })
  birthDate!: string;

  @ApiProperty({
    enum: PROFILE_SEX_VALUES,
    example: 'femenino',
  })
  @IsEnum(ProfileSex)
  sex!: ProfileSex;
}
import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsEmail,
  IsOptional,
  IsString,
  IsTimeZone,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';
import {
  MEDIA_URL_MAX_LENGTH,
  MEDIA_URL_PATTERN,
} from '@/common/media/media-url';

/** Mismo patrón que la restricción `establishments_brand_color_check`. */
export const BRAND_COLOR_PATTERN = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/**
 * Partial update of the tenant establishment profile.
 *
 * Every field is optional, but the service rejects an empty body. `null`
 * clears the nullable fields (contact data and policies); the core fields
 * (`name`, `timezone`, `currency`) cannot be nulled.
 */
export class UpdateEstablishmentDto {
  @ApiPropertyOptional({
    example: 'Cancha Norte',
    minLength: 1,
    maxLength: 120,
  })
  @IsOptional()
  @IsString()
  @Length(1, 120)
  name?: string;

  @ApiPropertyOptional({
    example: 'America/Bogota',
    description: 'Zona IANA válida.',
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @IsTimeZone()
  timezone?: string;

  @ApiPropertyOptional({
    example: 'COP',
    description: 'Código ISO de 3 letras en mayúsculas.',
    minLength: 3,
    maxLength: 3,
  })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Z]{3}$/, {
    message: 'currency debe ser un código ISO de 3 letras en mayúsculas.',
  })
  currency?: string;

  @ApiPropertyOptional({
    example: 'Calle 123 #45-67, Bogotá',
    maxLength: 300,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  address?: string | null;

  @ApiPropertyOptional({
    example: 'Bogotá',
    maxLength: 120,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  city?: string | null;

  @ApiPropertyOptional({
    example: '+57 601 555 0101',
    maxLength: 40,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  contactPhone?: string | null;

  @ApiPropertyOptional({
    example: 'contacto@cancha-norte.example',
    nullable: true,
  })
  @IsOptional()
  @IsEmail()
  contactEmail?: string | null;

  @ApiPropertyOptional({
    example: 'Cancelación sin costo hasta 24 horas antes.',
    maxLength: 4000,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  cancellationPolicy?: string | null;

  @ApiPropertyOptional({
    example: 'Uso exclusivo para actividades deportivas.',
    maxLength: 4000,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  usagePolicy?: string | null;

  @ApiPropertyOptional({
    example: 'Prohibido ingresar con alimentos.',
    maxLength: 4000,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  rules?: string | null;

  @ApiPropertyOptional({
    example: 'https://cdn.example.com/establishments/<id>/profile/<uuid>.jpg',
    maxLength: MEDIA_URL_MAX_LENGTH,
    nullable: true,
    description:
      'Foto principal de la sede. Debe ser la URL pública devuelta por POST /establishments/:id/uploads/images.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(MEDIA_URL_MAX_LENGTH)
  @Matches(MEDIA_URL_PATTERN, {
    message:
      'imageUrl debe ser una URL https o un asset empaquetado que empieza por /.',
  })
  imageUrl?: string | null;

  @ApiPropertyOptional({
    example: 'Canchas de fútbol 5 y pádel en el norte de Bogotá.',
    maxLength: 2000,
    nullable: true,
    description: 'Descripción pública de la sede.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiPropertyOptional({
    example: 'https://cdn.example.com/establishments/<id>/profile/logo.png',
    maxLength: MEDIA_URL_MAX_LENGTH,
    nullable: true,
    description:
      'Logo del branding público. Misma regla que imageUrl: dominio de imágenes configurado o asset empaquetado.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(MEDIA_URL_MAX_LENGTH)
  @Matches(MEDIA_URL_PATTERN, {
    message:
      'logoUrl debe ser una URL https o un asset empaquetado que empieza por /.',
  })
  logoUrl?: string | null;

  @ApiPropertyOptional({
    example: 'https://cdn.example.com/establishments/<id>/profile/banner.png',
    maxLength: MEDIA_URL_MAX_LENGTH,
    nullable: true,
    description:
      'Banner del branding público. Misma regla que imageUrl y logoUrl.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(MEDIA_URL_MAX_LENGTH)
  @Matches(MEDIA_URL_PATTERN, {
    message:
      'bannerUrl debe ser una URL https o un asset empaquetado que empieza por /.',
  })
  bannerUrl?: string | null;

  @ApiPropertyOptional({
    example: '#082b55',
    nullable: true,
    description: 'Color primario del branding en hexadecimal (#rgb o #rrggbb).',
  })
  @IsOptional()
  @IsString()
  @Matches(BRAND_COLOR_PATTERN, {
    message: 'primaryColor debe ser un color hexadecimal #rgb o #rrggbb.',
  })
  primaryColor?: string | null;

  @ApiPropertyOptional({
    example: '#087cc1',
    nullable: true,
    description: 'Color secundario del branding en hexadecimal (#rgb o #rrggbb).',
  })
  @IsOptional()
  @IsString()
  @Matches(BRAND_COLOR_PATTERN, {
    message: 'secondaryColor debe ser un color hexadecimal #rgb o #rrggbb.',
  })
  secondaryColor?: string | null;

  @ApiPropertyOptional({
    example: true,
    description:
      'Notificar al Dueño cuando se crea una reserva. El Administrador (staff) se notifica siempre.',
  })
  @IsOptional()
  @IsBoolean()
  notifyOwnerOnBooking?: boolean;

  @ApiPropertyOptional({
    example:
      'Hola, completa el pago de {{codigo}} en {{cancha}} ({{sede}}), {{fecha}}. Total: {{monto}}.',
    maxLength: 500,
    nullable: true,
    description:
      'Plantilla del recordatorio push de cobro. Variables: {{codigo}}, {{cancha}}, {{sede}}, {{fecha}}, {{monto}}.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  paymentReminderMessageTemplate?: string | null;
}

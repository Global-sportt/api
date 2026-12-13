import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { EstablishmentStatus } from '@prisma/client';

/** Documented response of the tenant establishment endpoints. */
export class EstablishmentResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Cancha Norte' })
  name!: string;

  @ApiProperty({ example: 'cancha-norte' })
  slug!: string;

  @ApiProperty({ example: 'America/Bogota' })
  timezone!: string;

  @ApiProperty({ example: 'COP' })
  currency!: string;

  @ApiProperty({ enum: EstablishmentStatus })
  status!: EstablishmentStatus;

  @ApiPropertyOptional({ nullable: true, maxLength: 300 })
  address!: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 120 })
  city!: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 40 })
  contactPhone!: string | null;

  @ApiPropertyOptional({ nullable: true })
  contactEmail!: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 4000 })
  cancellationPolicy!: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 4000 })
  usagePolicy!: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 4000 })
  rules!: string | null;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 120,
    description:
      'Llave de transferencias. Solo se devuelve con establishment:read; nunca en el perfil público.',
  })
  transferKey!: string | null;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 500,
    description:
      'Plantilla del recordatorio push de cobro. Variables: {{codigo}}, {{cancha}}, {{sede}}, {{fecha}}, {{monto}}.',
  })
  paymentReminderMessageTemplate!: string | null;

  @ApiProperty({
    example: false,
    description:
      'Si es true, las reservas también notifican al Dueño. El Administrador (staff) se notifica siempre.',
  })
  notifyOwnerOnBooking!: boolean;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 500,
    description: 'Foto principal de la sede.',
  })
  imageUrl!: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;
}

/** Documented response of `GET /public/establishments/:slug`. */
export class PublicEstablishmentResponseDto {
  @ApiProperty({ example: 'Cancha Norte' })
  name!: string;

  @ApiProperty({ example: 'cancha-norte' })
  slug!: string;

  @ApiProperty({ example: 'America/Bogota' })
  timezone!: string;

  @ApiProperty({ example: 'COP' })
  currency!: string;

  @ApiPropertyOptional({ nullable: true, maxLength: 300 })
  address!: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 120 })
  city!: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 40 })
  contactPhone!: string | null;

  @ApiPropertyOptional({ nullable: true })
  contactEmail!: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 4000 })
  cancellationPolicy!: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 4000 })
  usagePolicy!: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 4000 })
  rules!: string | null;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 500,
    description: 'Foto principal de la sede.',
  })
  imageUrl!: string | null;
}

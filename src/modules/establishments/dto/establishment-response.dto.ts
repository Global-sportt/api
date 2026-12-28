import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { EstablishmentStatus, GeocodingStatus } from '@prisma/client';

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

  @ApiPropertyOptional({ nullable: true, description: 'Latitud del local.' })
  latitude!: number | null;

  @ApiPropertyOptional({ nullable: true, description: 'Longitud del local.' })
  longitude!: number | null;

  @ApiProperty({ enum: GeocodingStatus })
  geocodingStatus!: GeocodingStatus;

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

  @ApiPropertyOptional({ nullable: true, maxLength: 2000 })
  description!: string | null;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 500,
    description: 'Logo del branding público.',
  })
  logoUrl!: string | null;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 500,
    description: 'Banner del branding público.',
  })
  bannerUrl!: string | null;

  @ApiPropertyOptional({ nullable: true, example: '#082b55' })
  primaryColor!: string | null;

  @ApiPropertyOptional({ nullable: true, example: '#087cc1' })
  secondaryColor!: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;
}

/** Horario de atención de una cancha (minutos desde medianoche). */
export class PublicOperatingHourDto {
  @ApiProperty({ minimum: 0, maximum: 6, example: 1 })
  dayOfWeek!: number;

  @ApiProperty({ example: 360 })
  opensAtMinutes!: number;

  @ApiProperty({ example: 1320 })
  closesAtMinutes!: number;
}

/** Cancha activa dentro de la ficha pública. */
export class PublicVenueSpaceDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Cancha principal' })
  name!: string;

  @ApiPropertyOptional({ nullable: true, example: 'futbol' })
  sport!: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 500 })
  photoUrl!: string | null;

  @ApiProperty({ type: [PublicOperatingHourDto] })
  operatingHours!: PublicOperatingHourDto[];
}

/** Item de `GET /public/establishments`. */
export class PublicVenueSummaryDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'cancha-norte' })
  slug!: string;

  @ApiProperty({ example: 'Cancha Norte' })
  name!: string;

  @ApiPropertyOptional({ nullable: true, maxLength: 120 })
  city!: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 300 })
  address!: string | null;

  @ApiProperty({ type: [String], example: ['futbol'] })
  sports!: string[];

  @ApiPropertyOptional({
    nullable: true,
    type: 'number',
    description:
      'Distancia en kilómetros desde el punto del cliente. Null si no se enviaron coordenadas o la sede no tiene una ubicación vigente.',
  })
  distanceKm!: number | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 500 })
  logoUrl!: string | null;

  @ApiPropertyOptional({ nullable: true, example: '#082b55' })
  primaryColor!: string | null;

  @ApiPropertyOptional({ nullable: true, example: '#087cc1' })
  secondaryColor!: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 500 })
  bannerUrl!: string | null;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 500,
    description: 'Foto principal de la sede, editable en el perfil del tenant.',
  })
  imageUrl!: string | null;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 500,
    description:
      'Portada del listado: primera foto de cancha, o la foto de la sede, o el logo.',
  })
  photoUrl!: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: 'number',
    example: 4.5,
    description:
      'Promedio de estrellas con un decimal; `null` si la sede no tiene reseñas.',
  })
  ratingAverage!: number | null;

  @ApiProperty({
    type: 'integer',
    example: 2,
    description: 'Número de reseñas que forman el promedio.',
  })
  ratingCount!: number;
}

/** Página del catálogo público. */
export class PublicVenuePageDto {
  @ApiProperty({ type: [PublicVenueSummaryDto] })
  items!: PublicVenueSummaryDto[];

  @ApiProperty({ example: 1 })
  page!: number;

  @ApiProperty({ example: 12 })
  pageSize!: number;

  @ApiProperty({ example: 42 })
  total!: number;

  @ApiProperty({ example: 4 })
  totalPages!: number;
}

/** Ficha pública de una sede activa. */
export class PublicVenueDetailDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'cancha-norte' })
  slug!: string;

  @ApiProperty({ example: 'Cancha Norte' })
  name!: string;

  @ApiPropertyOptional({ nullable: true, maxLength: 2000 })
  description!: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 120 })
  city!: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 300 })
  address!: string | null;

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
    description:
      'Foto principal de la sede (misma URL que `imageUrl` del perfil del tenant).',
  })
  imageUrl!: string | null;

  @ApiProperty({ example: 'America/Bogota' })
  timezone!: string;

  @ApiProperty({ example: 'COP' })
  currency!: string;

  @ApiPropertyOptional({
    nullable: true,
    type: 'number',
    description: 'Solo si la geocodificación está vigente para la dirección actual.',
  })
  latitude!: number | null;

  @ApiPropertyOptional({ nullable: true, type: 'number' })
  longitude!: number | null;

  @ApiPropertyOptional({
    nullable: true,
    type: 'number',
    description:
      'Distancia en kilómetros desde el punto del cliente; null sin coordenadas.',
  })
  distanceKm!: number | null;

  @ApiProperty({ type: [String], example: ['futbol'] })
  sports!: string[];

  @ApiProperty({ type: [String], description: 'Fotos de las canchas activas.' })
  photos!: string[];

  @ApiPropertyOptional({ nullable: true, maxLength: 500 })
  logoUrl!: string | null;

  @ApiPropertyOptional({ nullable: true, example: '#082b55' })
  primaryColor!: string | null;

  @ApiPropertyOptional({ nullable: true, example: '#087cc1' })
  secondaryColor!: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 500 })
  bannerUrl!: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: 'number',
    example: 4.5,
    description:
      'Promedio de estrellas con un decimal; `null` si la sede no tiene reseñas.',
  })
  ratingAverage!: number | null;

  @ApiProperty({
    type: 'integer',
    example: 2,
    description: 'Número de reseñas que forman el promedio.',
  })
  ratingCount!: number;

  @ApiProperty({ type: [PublicVenueSpaceDto] })
  spaces!: PublicVenueSpaceDto[];
}

/** Opción de filtro del catálogo público. */
export class PublicCatalogFilterOptionDto {
  @ApiProperty({ example: 'bogota' })
  slug!: string;

  @ApiProperty({ example: 'Bogotá' })
  name!: string;

  @ApiProperty({ example: 12 })
  count!: number;
}

/** Respuesta de `GET /public/establishments/filters`. */
export class PublicCatalogFiltersResponseDto {
  @ApiProperty({ type: [PublicCatalogFilterOptionDto] })
  cities!: PublicCatalogFilterOptionDto[];

  @ApiProperty({ type: [PublicCatalogFilterOptionDto] })
  sports!: PublicCatalogFilterOptionDto[];
}

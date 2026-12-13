import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/**
 * Sede de un evento público. Es lo mínimo para pintar la tarjeta y enlazar el
 * perfil (`/sedes/:slug`); nunca lleva contacto, plan ni datos del contrato.
 */
export class PublicEventEstablishmentDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Cancha Norte' })
  name!: string;

  @ApiProperty({ example: 'cancha-norte' })
  slug!: string;

  @ApiPropertyOptional({ nullable: true, maxLength: 120 })
  city!: string | null;
}

/**
 * Evento del catálogo público (una competencia publicada de una sede activa).
 *
 * `remainingSlots` es `null` mientras el modelo no tenga cupos declarados: la
 * API nunca calcula un cupo a partir de las inscripciones, porque no conoce el
 * aforo del torneo. `registrationOpen` es `true` solo si la competencia está
 * publicada y su fecha de cierre no ha pasado (o no tiene fecha de cierre).
 */
export class PublicEventDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Copa de Fútbol 2027' })
  name!: string;

  @ApiProperty({
    example: 'Fútbol',
    description:
      'Nombre visible del deporte. El filtro `sport` acepta tanto este nombre como su código (`futbol`).',
  })
  sport!: string;

  @ApiProperty({ type: PublicEventEstablishmentDto })
  establishment!: PublicEventEstablishmentDto;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    format: 'date-time',
    description: 'Inicio en ISO 8601; `null` si la sede aún no lo fijó.',
  })
  startsAt!: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    format: 'date-time',
    description: 'Fin en ISO 8601; `null` si la sede aún no lo fijó.',
  })
  endsAt!: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    description:
      'Cupos libres. `null` cuando la competencia no declara cupos: no se deducen de las inscripciones.',
  })
  remainingSlots!: number | null;

  @ApiProperty({
    example: true,
    description:
      'Inscripción abierta: publicada y dentro del plazo (o sin fecha de cierre).',
  })
  registrationOpen!: boolean;
}

/** Página de `GET /public/events`. */
export class PublicEventPageDto {
  @ApiProperty({ type: [PublicEventDto] })
  items!: PublicEventDto[];

  @ApiProperty({ example: 1 })
  page!: number;

  @ApiProperty({ example: 12 })
  pageSize!: number;

  @ApiProperty({ example: 42 })
  total!: number;

  @ApiProperty({ example: 4 })
  totalPages!: number;
}

/**
 * Filtros del catálogo público. `city` y `sport` son opcionales y tolerantes:
 * se comparan sin acentos ni mayúsculas, así que aceptan `Bogotá`, `bogota` y
 * `futbol` tanto como el nombre visible del deporte. `page` empieza en 1 y
 * `pageSize` se acota en el servicio.
 */
export class ListPublicEventsQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  city?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  sport?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(48)
  pageSize?: number;
}

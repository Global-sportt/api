import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { MatchStatus } from '@prisma/client';
import { IsISO8601, IsOptional, IsUUID } from 'class-validator';

export class CreateScheduleBlockDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'Sede participante donde se juega el partido. Tiene que ser una sede de la competencia y el actor debe gestionarla.',
  })
  @IsUUID()
  establishmentId!: string;

  @ApiProperty({
    format: 'uuid',
    description: 'Cancha de la sede; la reserva se crea en esa misma cancha.',
  })
  @IsUUID()
  spaceId!: string;

  @ApiProperty({ format: 'date-time' })
  @IsISO8601()
  startsAt!: string;

  @ApiProperty({
    format: 'date-time',
    description:
      'Fin del bloque. El rango es semiabierto: un bloque 10:00–11:00 no choca con otro 11:00–12:00.',
  })
  @IsISO8601()
  endsAt!: string;
}

export class UpdateScheduleBlockDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  spaceId?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601()
  startsAt?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601()
  endsAt?: string;
}

export class ListCalendarQueryDto {
  @ApiPropertyOptional({
    format: 'date-time',
    description: 'Solo bloques que terminan en o después de esta marca.',
  })
  @IsOptional()
  @IsISO8601()
  from?: string;

  @ApiPropertyOptional({
    format: 'date-time',
    description: 'Solo bloques que empiezan en o antes de esta marca.',
  })
  @IsOptional()
  @IsISO8601()
  to?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  spaceId?: string;
}

export class ScheduleVenueDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Sede Norte' })
  name!: string;

  @ApiProperty({ example: 'sede-norte' })
  slug!: string;
}

export class ScheduleSpaceDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Cancha 1' })
  name!: string;
}

export class ScheduleMatchDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ enum: MatchStatus })
  status!: MatchStatus;

  @ApiProperty({ example: 'Los Cóndores' })
  homeName!: string;

  @ApiProperty({ example: 'Atlético Sur' })
  awayName!: string;
}

export class ScheduleBlockDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  competitionId!: string;

  @ApiProperty({ type: ScheduleMatchDto })
  match!: ScheduleMatchDto;

  @ApiProperty({ type: ScheduleVenueDto })
  establishment!: ScheduleVenueDto;

  @ApiProperty({ type: ScheduleSpaceDto })
  space!: ScheduleSpaceDto;

  @ApiProperty({ format: 'date-time' })
  startsAt!: string;

  @ApiProperty({ format: 'date-time' })
  endsAt!: string;

  @ApiProperty({
    format: 'uuid',
    description:
      'Reserva que ocupa la cancha. Es la fila de `bookings` protegida por la restricción de no solapamiento.',
  })
  bookingId!: string;

  @ApiProperty({ example: 90 })
  durationMinutes!: number;
}

/** Detalle que viaja en `details` del 409 `SCHEDULE_CONFLICT`. */
export class ScheduleConflictDto {
  @ApiProperty({ format: 'uuid' })
  spaceId!: string;

  @ApiProperty({ format: 'date-time' })
  startsAt!: string;

  @ApiProperty({ format: 'date-time' })
  endsAt!: string;

  @ApiProperty({
    enum: ['booking', 'match'],
    description:
      '`match` cuando la franja la ocupa el bloque de otro partido; `booking` para una reserva normal.',
  })
  occupiedBy!: 'booking' | 'match';

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  occupyingBookingId!: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  occupyingMatchId!: string | null;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  occupyingStartsAt!: string | null;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  occupyingEndsAt!: string | null;

  @ApiPropertyOptional({ example: 'BK9F2A1C4D5E6F7A8B9C0', nullable: true })
  occupyingPublicCode!: string | null;
}

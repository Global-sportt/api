import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { CompetitionModality } from '@prisma/client';
import { IsOptional, IsString, IsUUID, Length } from 'class-validator';

export class StandingsQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Filtra por grupo.' })
  @IsOptional()
  @IsUUID()
  groupId?: string;

  @ApiPropertyOptional({
    example: 'grupos',
    description: 'Filtra por fase cuando no se envía groupId.',
  })
  @IsOptional()
  @IsString()
  @Length(1, 40)
  phase?: string;
}

/**
 * Fila de tabla. Fútbol usa puntos/goles/tarjetas; pádel y tenis usan
 * partidos/sets/games. Los campos del otro deporte viajan en `null` para que
 * el cliente pueda renderizar una sola tabla.
 */
export class StandingRowDto {
  @ApiProperty({ example: 1 })
  position!: number;

  @ApiProperty({ format: 'uuid' })
  registrationId!: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  teamId!: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  userId!: string | null;

  @ApiProperty({ example: 'Los Cóndores' })
  competitorName!: string;

  @ApiProperty({ example: 3 })
  played!: number;

  @ApiProperty({ example: 2 })
  won!: number;

  @ApiProperty({ example: 1 })
  drawn!: number;

  @ApiProperty({ example: 0 })
  lost!: number;

  @ApiPropertyOptional({ nullable: true, example: 7 })
  points!: number | null;

  @ApiPropertyOptional({ nullable: true, example: 8 })
  goalsFor!: number | null;

  @ApiPropertyOptional({ nullable: true, example: 4 })
  goalsAgainst!: number | null;

  @ApiPropertyOptional({ nullable: true, example: 4 })
  goalDifference!: number | null;

  @ApiPropertyOptional({ nullable: true, example: 3 })
  yellowCards!: number | null;

  @ApiPropertyOptional({ nullable: true, example: 0 })
  redCards!: number | null;

  @ApiPropertyOptional({ nullable: true, example: 6 })
  setsFor!: number | null;

  @ApiPropertyOptional({ nullable: true, example: 2 })
  setsAgainst!: number | null;

  @ApiPropertyOptional({ nullable: true, example: 4 })
  setDifference!: number | null;

  @ApiPropertyOptional({ nullable: true, example: 48 })
  gamesFor!: number | null;

  @ApiPropertyOptional({ nullable: true, example: 30 })
  gamesAgainst!: number | null;

  @ApiPropertyOptional({ nullable: true, example: 18 })
  gameDifference!: number | null;
}

export class StandingsDto {
  @ApiProperty({ format: 'uuid' })
  competitionId!: string;

  @ApiProperty({ example: 'futbol' })
  sportCode!: string;

  @ApiProperty({ example: 'Fútbol' })
  sportName!: string;

  @ApiProperty({ enum: CompetitionModality })
  modality!: CompetitionModality;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  groupId!: string | null;

  @ApiPropertyOptional({ nullable: true, example: 'grupos' })
  phase!: string | null;

  @ApiProperty({ format: 'date-time' })
  generatedAt!: string;

  @ApiProperty({ type: [StandingRowDto] })
  rows!: StandingRowDto[];
}

import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import {
  CompetitionModality,
  CompetitionStatus,
  CompetitionVisibility,
  RegistrationStatus,
} from '@prisma/client';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { SportDto } from './sport.dto';

export class CreateCompetitionDto {
  @ApiProperty({ example: 'Copa de Fútbol 2027', minLength: 3, maxLength: 120 })
  @IsString()
  @Length(3, 120)
  name!: string;

  @ApiProperty({ format: 'uuid', description: 'Deporte del catálogo.' })
  @IsUUID()
  sportId!: string;

  @ApiProperty({
    enum: CompetitionModality,
    description:
      '`teams` exige equipos; `individual` es para pádel/tenis individual.',
  })
  @IsEnum(CompetitionModality)
  modality!: CompetitionModality;

  @ApiPropertyOptional({
    enum: CompetitionStatus,
    default: CompetitionStatus.draft,
    description:
      '`published` abre la inscripción; `draft` la deja preparada sin aceptar equipos.',
  })
  @IsOptional()
  @IsEnum(CompetitionStatus)
  status?: CompetitionStatus;

  @ApiPropertyOptional({
    enum: CompetitionVisibility,
    default: CompetitionVisibility.public,
    description:
      '`private` deja la competencia fuera del catálogo público aunque esté publicada.',
  })
  @IsOptional()
  @IsEnum(CompetitionVisibility)
  visibility?: CompetitionVisibility;

  @ApiPropertyOptional({
    type: [String],
    description:
      'Sedes participantes, sin contar la sede de la ruta (siempre participa). El actor debe gestionar cada una: permiso eventos:manage y capacidad eventos.gestionar.',
    maxItems: 20,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID(undefined, { each: true })
  venueEstablishmentIds?: string[];

  @ApiPropertyOptional({
    example: 50000,
    minimum: 0,
    description:
      'Costo de inscripción en la unidad mínima cobrable de la moneda. COP se expresa en pesos enteros.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000_000)
  registrationFeeMinor?: number;

  @ApiPropertyOptional({ example: 'COP', minLength: 3, maxLength: 3 })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Z]{3}$/, {
    message: 'currency debe ser un código ISO de tres letras mayúsculas.',
  })
  currency?: string;

  @ApiPropertyOptional({
    type: [String],
    example: ['puntos', 'diferencia_goles', 'goles_favor', 'tarjetas'],
    maxItems: 5,
    description: 'Criterios de desempate en el orden en que se aplican.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsString({ each: true })
  @Length(1, 80, { each: true })
  tiebreakCriteria?: string[];

  @ApiPropertyOptional({ example: 90, minimum: 5, maximum: 240 })
  @IsOptional()
  @IsInt()
  @Min(5)
  @Max(240)
  matchDurationMinutes?: number;

  @ApiPropertyOptional({
    type: [String],
    example: ['grupos', 'semifinal', 'final'],
    maxItems: 10,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @Length(1, 40, { each: true })
  phases?: string[];

  @ApiPropertyOptional({ example: 'Trofeo y 500.000 COP', maxLength: 200 })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  prize?: string;

  @ApiPropertyOptional({
    example: 'Cada equipo presenta 5 jugadores y documento de identidad.',
    maxLength: 4000,
  })
  @IsOptional()
  @IsString()
  @Length(1, 4000)
  rules?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601()
  registrationClosesAt?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601()
  startsAt?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601()
  endsAt?: string;
}

export class UpdateCompetitionDto extends PartialType(CreateCompetitionDto) {}

export class CompetitionVenueDto {
  @ApiProperty({ format: 'uuid' })
  establishmentId!: string;

  @ApiProperty({ example: 'Sede Norte' })
  name!: string;

  @ApiProperty({ example: 'sede-norte' })
  slug!: string;

  @ApiProperty({
    description: 'Sede dueña de la competencia (`competitions.establishment_id`).',
  })
  isPrimary!: boolean;
}

export class CompetitionDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  establishmentId!: string;

  @ApiProperty({ type: SportDto })
  sport!: SportDto;

  @ApiProperty({ example: 'Copa de Fútbol 2027' })
  name!: string;

  @ApiProperty({ enum: CompetitionModality })
  modality!: CompetitionModality;

  @ApiProperty({ enum: CompetitionStatus })
  status!: CompetitionStatus;

  @ApiProperty({ enum: CompetitionVisibility })
  visibility!: CompetitionVisibility;

  @ApiProperty({
    type: () => [CompetitionVenueDto],
    description:
      'Sedes participantes. La primera marcada `isPrimary` es la dueña de la competencia.',
  })
  venues!: CompetitionVenueDto[];

  @ApiProperty({ example: '50000', description: 'Unidades mínimas, como string.' })
  registrationFeeMinor!: string;

  @ApiProperty({ example: 'COP' })
  currency!: string;

  @ApiProperty({ type: [String] })
  tiebreakCriteria!: string[];

  @ApiPropertyOptional({ nullable: true, example: 90 })
  matchDurationMinutes!: number | null;

  @ApiProperty({ type: [String] })
  phases!: string[];

  @ApiPropertyOptional({ nullable: true })
  prize!: string | null;

  @ApiPropertyOptional({ nullable: true })
  rules!: string | null;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  registrationClosesAt!: string | null;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  startsAt!: string | null;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  endsAt!: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: string;

  @ApiPropertyOptional({
    enum: RegistrationStatus,
    nullable: true,
    description:
      'Estado de la inscripción del usuario en sesión (individual o de su equipo). Solo se rellena en las rutas públicas; en la administración de la sede es null.',
  })
  myRegistrationStatus!: RegistrationStatus | null;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description: 'Equipo del usuario en sesión cuando la inscripción es de equipo.',
  })
  myTeamId!: string | null;
}

export class CompetitionSummaryDto extends CompetitionDto {
  @ApiProperty({ example: 8 })
  teamsCount!: number;

  @ApiProperty({ example: 8 })
  registrationsCount!: number;

  @ApiProperty({ example: 12 })
  matchesCount!: number;
}

export class CompetitionGroupDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  competitionId!: string;

  @ApiProperty({ example: 'Grupo A' })
  name!: string;

  @ApiProperty({ example: 'grupos' })
  phase!: string;

  @ApiProperty({ example: 4 })
  teamsCount!: number;

  @ApiProperty({ example: 4 })
  registrationsCount!: number;

  @ApiProperty({ example: 6 })
  matchesCount!: number;

  @ApiProperty({ example: 3 })
  playedMatchesCount!: number;

  @ApiProperty({
    enum: ['pending', 'in_progress', 'completed'],
    description:
      'Estado de la fase en este grupo, derivado de sus partidos: sin partidos, con algún resultado o todos jugados.',
  })
  phaseStatus!: 'pending' | 'in_progress' | 'completed';

  @ApiProperty({
    type: () => [GroupParticipantDto],
    description: 'Equipos y jugadores individuales asignados al grupo.',
  })
  participants!: GroupParticipantDto[];

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;
}

export class GroupParticipantDto {
  @ApiProperty({ enum: ['team', 'player'] })
  type!: 'team' | 'player';

  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Los Cóndores' })
  name!: string;
}

export class ListCompetitionsQueryDto {
  @ApiPropertyOptional({ enum: CompetitionStatus })
  @IsOptional()
  @IsEnum(CompetitionStatus)
  status?: CompetitionStatus;

  @ApiPropertyOptional({ example: 'futbol', maxLength: 40 })
  @IsOptional()
  @IsString()
  @Length(1, 40)
  sportCode?: string;
}

export class PlayerCompetitionsQueryDto {
  @ApiProperty({
    format: 'uuid',
    description: 'Sede cuyas competencias publicadas se consultan.',
  })
  @IsUUID()
  establishmentId!: string;

  @ApiPropertyOptional({ example: 'padel', maxLength: 40 })
  @IsOptional()
  @IsString()
  @Length(1, 40)
  sportCode?: string;
}

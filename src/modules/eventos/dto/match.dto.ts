import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { MatchStatus } from '@prisma/client';
import {
  IsEnum,
  IsInt,
  IsISO8601,
  IsOptional,
  IsUUID,
  Max,
  Min,
} from 'class-validator';

export class CreateMatchDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  homeRegistrationId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  awayRegistrationId!: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Grupo del partido.' })
  @IsOptional()
  @IsUUID()
  groupId?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601()
  scheduledAt?: string;
}

export class RegisterMatchResultDto {
  @ApiProperty({
    example: 2,
    minimum: 0,
    maximum: 99,
    description:
      'Fútbol: goles del local. Pádel/tenis: sets ganados por el local.',
  })
  @IsInt()
  @Min(0)
  @Max(99)
  homeScore!: number;

  @ApiProperty({
    example: 1,
    minimum: 0,
    maximum: 99,
    description:
      'Fútbol: goles del visitante. Pádel/tenis: sets ganados por el visitante.',
  })
  @IsInt()
  @Min(0)
  @Max(99)
  awayScore!: number;

  @ApiPropertyOptional({
    example: 6,
    minimum: 0,
    maximum: 99,
    description: 'Pádel/tenis: games del local. Se ignora en fútbol.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(99)
  homeGames?: number;

  @ApiPropertyOptional({
    example: 4,
    minimum: 0,
    maximum: 99,
    description: 'Pádel/tenis: games del visitante. Se ignora en fútbol.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(99)
  awayGames?: number;

  @ApiPropertyOptional({ example: 1, minimum: 0, maximum: 20, default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(20)
  homeYellowCards?: number;

  @ApiPropertyOptional({ example: 0, minimum: 0, maximum: 20, default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(20)
  homeRedCards?: number;

  @ApiPropertyOptional({ example: 2, minimum: 0, maximum: 20, default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(20)
  awayYellowCards?: number;

  @ApiPropertyOptional({ example: 1, minimum: 0, maximum: 20, default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(20)
  awayRedCards?: number;
}

export class MatchResultDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 2 })
  homeScore!: number;

  @ApiProperty({ example: 1 })
  awayScore!: number;

  @ApiPropertyOptional({ nullable: true })
  homeSets!: number | null;

  @ApiPropertyOptional({ nullable: true })
  awaySets!: number | null;

  @ApiPropertyOptional({ nullable: true })
  homeGames!: number | null;

  @ApiPropertyOptional({ nullable: true })
  awayGames!: number | null;

  @ApiProperty({ example: 1 })
  homeYellowCards!: number;

  @ApiProperty({ example: 0 })
  homeRedCards!: number;

  @ApiProperty({ example: 2 })
  awayYellowCards!: number;

  @ApiProperty({ example: 1 })
  awayRedCards!: number;

  @ApiProperty({ format: 'date-time' })
  registeredAt!: string;
}

export class MatchDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  competitionId!: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  groupId!: string | null;

  @ApiProperty({ format: 'uuid' })
  homeRegistrationId!: string;

  @ApiProperty({ format: 'uuid' })
  awayRegistrationId!: string;

  @ApiProperty({ enum: MatchStatus })
  status!: MatchStatus;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  scheduledAt!: string | null;

  @ApiPropertyOptional({ type: () => MatchResultDto, nullable: true })
  result!: MatchResultDto | null;
}

export class ListMatchesQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  groupId?: string;

  @ApiPropertyOptional({ enum: MatchStatus })
  @IsOptional()
  @IsEnum(MatchStatus)
  status?: MatchStatus;
}

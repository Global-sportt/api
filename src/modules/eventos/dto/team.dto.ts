import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { JoinRequestStatus, TeamVisibility } from '@prisma/client';
import {
  IsEnum,
  IsOptional,
  IsString,
  Length,
} from 'class-validator';

export class CreateTeamDto {
  @ApiProperty({ example: 'Los Cóndores', minLength: 2, maxLength: 80 })
  @IsString()
  @Length(2, 80)
  name!: string;

  @ApiPropertyOptional({
    enum: TeamVisibility,
    default: TeamVisibility.public,
    description:
      'Un equipo público acepta integrantes sin aprobación; uno privado exige solicitud.',
  })
  @IsOptional()
  @IsEnum(TeamVisibility)
  visibility?: TeamVisibility;
}

export class ResolveJoinRequestDto {
  @ApiProperty({
    enum: JoinRequestStatus,
    description: 'Solo `approved` o `rejected`; `pending` no es una resolución.',
  })
  @IsEnum(JoinRequestStatus)
  status!: JoinRequestStatus;
}

export class ListJoinRequestsQueryDto {
  @ApiPropertyOptional({
    enum: JoinRequestStatus,
    default: JoinRequestStatus.pending,
  })
  @IsOptional()
  @IsEnum(JoinRequestStatus)
  status?: JoinRequestStatus;
}

export class TeamDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  competitionId!: string;

  @ApiProperty({ example: 'Los Cóndores' })
  name!: string;

  @ApiProperty({ enum: TeamVisibility })
  visibility!: TeamVisibility;

  @ApiProperty({ format: 'uuid' })
  leaderId!: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  groupId!: string | null;

  @ApiProperty({ example: 5 })
  memberCount!: number;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;
}

export class TeamMemberDto {
  @ApiProperty({ format: 'uuid' })
  userId!: string;

  @ApiProperty({ example: 'leader' })
  role!: string;

  @ApiPropertyOptional({ nullable: true })
  displayName!: string | null;

  @ApiProperty({ format: 'date-time' })
  joinedAt!: string;
}

export class TeamRegistrationResponseDto {
  @ApiProperty({ type: TeamDto })
  team!: TeamDto;

  @ApiProperty({
    description:
      'Inscripción del equipo. Nace `pending_payment` si la competencia tiene costo y `confirmed` si es gratuita.',
  })
  registration!: {
    id: string;
    competitionId: string;
    teamId: string | null;
    status: string;
    amountMinor: string;
    currency: string;
    paidAt: string | null;
  };
}

export class JoinTeamResponseDto {
  @ApiProperty({ format: 'uuid' })
  teamId!: string;

  @ApiProperty({
    enum: ['joined', 'requested'],
    description:
      '`joined` para equipo público; `requested` cuando el equipo es privado.',
  })
  status!: 'joined' | 'requested';

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  requestId!: string | null;
}

export class JoinRequestDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  teamId!: string;

  @ApiProperty({ format: 'uuid' })
  userId!: string;

  @ApiProperty({ enum: JoinRequestStatus })
  status!: JoinRequestStatus;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  resolvedAt!: string | null;
}

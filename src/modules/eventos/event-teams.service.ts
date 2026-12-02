import { Injectable } from '@nestjs/common';
import {
  JoinRequestStatus,
  Prisma,
  TeamMemberRole,
  TeamVisibility,
} from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/prisma/prisma.service';
import {
  CreateTeamDto,
  JoinRequestDto,
  JoinTeamResponseDto,
  ResolveJoinRequestDto,
  TeamDto,
} from './dto/team.dto';
import { RegistrationDto } from './dto/registration.dto';
import { EventRegistrationsService } from './event-registrations.service';

const TEAM_INCLUDE = {
  _count: { select: { members: true } },
} satisfies Prisma.TeamInclude;

type TeamRecord = Prisma.TeamGetPayload<{ include: typeof TEAM_INCLUDE }>;

export interface TeamWithRegistration {
  team: TeamDto;
  registration: RegistrationDto;
}

/**
 * Equipos de una competencia y solicitudes de ingreso.
 *
 * - Crear un equipo inscribe al equipo en la misma transacción y deja al
 *   creador como líder.
 * - Un equipo `public` agrega integrantes sin aprobación; uno `private` crea
 *   una solicitud pendiente que solo el líder resuelve.
 * - La inscripción del equipo es la que lleva el costo; el líder la paga.
 */
@Injectable()
export class EventTeamsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registrations: EventRegistrationsService,
  ) {}

  async create(
    actorId: string,
    competitionId: string,
    dto: CreateTeamDto,
  ): Promise<TeamWithRegistration> {
    const competition = await this.registrations.loadCompetition(competitionId);
    this.registrations.assertRegistrationOpen(competition);

    if (competition.modality !== 'teams') {
      throw new AppError(
        409,
        'TEAM_COMPETITION_REQUIRED',
        'La competencia es individual: inscríbete directamente.',
      );
    }

    const existing = await this.prisma.team.findFirst({
      where: { competitionId, name: dto.name },
      select: { id: true },
    });
    if (existing) throw teamNameTaken();

    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const created = await tx.team.create({
          data: {
            competitionId,
            name: dto.name,
            leaderId: actorId,
            visibility: dto.visibility ?? TeamVisibility.public,
          },
          select: { id: true },
        });

        await tx.teamMember.create({
          data: {
            teamId: created.id,
            userId: actorId,
            role: TeamMemberRole.leader,
          },
        });

        const registration = await this.registrations.createForTeam(
          tx,
          competition,
          created.id,
        );
        const team = await tx.team.findUniqueOrThrow({
          where: { id: created.id },
          include: TEAM_INCLUDE,
        });

        return { team, registration };
      });

      return {
        team: this.toTeam(result.team),
        registration: result.registration,
      };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw teamNameTaken();
      }
      throw error;
    }
  }

  async join(actorId: string, teamId: string): Promise<JoinTeamResponseDto> {
    const team = await this.prisma.team.findUnique({
      where: { id: teamId },
      select: {
        id: true,
        visibility: true,
        competition: {
          select: { status: true, registrationClosesAt: true },
        },
      },
    });

    if (!team) throw teamNotFound();
    this.registrations.assertRegistrationOpen(team.competition);

    const member = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId, userId: actorId } },
      select: { userId: true },
    });
    if (member) {
      throw new AppError(
        409,
        'ALREADY_TEAM_MEMBER',
        'Ya perteneces a este equipo.',
      );
    }

    if (team.visibility === TeamVisibility.public) {
      await this.prisma.teamMember.create({
        data: { teamId, userId: actorId, role: TeamMemberRole.member },
      });

      return { teamId, status: 'joined', requestId: null };
    }

    // Reintentar una solicitud rechazada la vuelve a dejar pendiente; una
    // solicitud ya pendiente devuelve la misma fila (idempotente).
    const request = await this.prisma.teamJoinRequest.upsert({
      where: { teamId_userId: { teamId, userId: actorId } },
      create: { teamId, userId: actorId, status: JoinRequestStatus.pending },
      update: {
        status: JoinRequestStatus.pending,
        resolvedAt: null,
        resolvedByUserId: null,
      },
    });

    return { teamId, status: 'requested', requestId: request.id };
  }

  async listJoinRequests(
    actorId: string,
    teamId: string,
    status: JoinRequestStatus = JoinRequestStatus.pending,
  ): Promise<JoinRequestDto[]> {
    await this.requireLeader(actorId, teamId);

    const requests = await this.prisma.teamJoinRequest.findMany({
      where: { teamId, status },
      orderBy: { createdAt: 'asc' },
    });

    return requests.map((request) => this.toJoinRequest(request));
  }

  async resolveJoinRequest(
    actorId: string,
    teamId: string,
    requestId: string,
    dto: ResolveJoinRequestDto,
  ): Promise<JoinRequestDto> {
    await this.requireLeader(actorId, teamId);

    if (dto.status === JoinRequestStatus.pending) {
      throw new AppError(
        400,
        'INVALID_JOIN_RESOLUTION',
        'La resolución debe ser aprobada o rechazada.',
      );
    }

    const request = await this.prisma.teamJoinRequest.findFirst({
      where: { id: requestId, teamId },
      select: { id: true, userId: true, status: true },
    });
    if (!request) {
      throw new AppError(
        404,
        'JOIN_REQUEST_NOT_FOUND',
        'La solicitud no existe en el equipo.',
      );
    }
    if (request.status !== JoinRequestStatus.pending) {
      throw new AppError(
        409,
        'JOIN_REQUEST_ALREADY_RESOLVED',
        'La solicitud ya fue resuelta.',
      );
    }

    const resolved = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.teamJoinRequest.update({
        where: { id: request.id },
        data: {
          status: dto.status,
          resolvedAt: new Date(),
          resolvedByUserId: actorId,
        },
      });

      if (dto.status === JoinRequestStatus.approved) {
        await tx.teamMember.upsert({
          where: {
            teamId_userId: { teamId, userId: request.userId },
          },
          create: {
            teamId,
            userId: request.userId,
            role: TeamMemberRole.member,
          },
          update: {},
        });
      }

      return updated;
    });

    return this.toJoinRequest(resolved);
  }

  async listByCompetition(
    competitionId: string,
  ): Promise<TeamDto[]> {
    const competition = await this.prisma.competition.findUnique({
      where: { id: competitionId },
      select: { status: true },
    });
    if (!competition || competition.status === 'draft' ||
        competition.status === 'cancelled') {
      throw new AppError(
        404,
        'COMPETITION_NOT_FOUND',
        'La competencia no está disponible.',
      );
    }

    const teams = await this.prisma.team.findMany({
      where: { competitionId },
      include: TEAM_INCLUDE,
      orderBy: { name: 'asc' },
    });

    return teams.map((team) => this.toTeam(team));
  }

  private async requireLeader(actorId: string, teamId: string): Promise<void> {
    const team = await this.prisma.team.findUnique({
      where: { id: teamId },
      select: { leaderId: true },
    });
    if (!team) throw teamNotFound();

    if (team.leaderId !== actorId) {
      throw new AppError(
        403,
        'TEAM_LEADER_REQUIRED',
        'Solo el líder del equipo puede gestionar las solicitudes.',
      );
    }
  }

  private toTeam(team: TeamRecord): TeamDto {
    return {
      id: team.id,
      competitionId: team.competitionId,
      name: team.name,
      visibility: team.visibility,
      leaderId: team.leaderId,
      groupId: team.groupId,
      memberCount: team._count.members,
      createdAt: team.createdAt.toISOString(),
    };
  }

  private toJoinRequest(request: {
    id: string;
    teamId: string;
    userId: string;
    status: JoinRequestStatus;
    createdAt: Date;
    resolvedAt: Date | null;
  }): JoinRequestDto {
    return {
      id: request.id,
      teamId: request.teamId,
      userId: request.userId,
      status: request.status,
      createdAt: request.createdAt.toISOString(),
      resolvedAt: request.resolvedAt?.toISOString() ?? null,
    };
  }
}

function teamNotFound(): AppError {
  return new AppError(404, 'TEAM_NOT_FOUND', 'El equipo no existe.');
}

function teamNameTaken(): AppError {
  return new AppError(
    409,
    'TEAM_NAME_TAKEN',
    'Ya existe un equipo con ese nombre en la competencia.',
  );
}

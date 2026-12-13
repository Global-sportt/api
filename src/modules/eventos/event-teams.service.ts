import { Injectable } from '@nestjs/common';
import {
  CompetitionVisibility,
  JoinRequestStatus,
  Prisma,
  RegistrationStatus,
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
import { EventNotificationsService } from './event-notifications.service';
import { EventRegistrationsService } from './event-registrations.service';

const TEAM_INCLUDE = {
  _count: { select: { members: true } },
} satisfies Prisma.TeamInclude;

/** Datos del equipo que necesita `join`: inscripción, competencia y visibilidad. */
const JOINABLE_TEAM_SELECT = {
  id: true,
  name: true,
  leaderId: true,
  competitionId: true,
  visibility: true,
  competition: {
    select: {
      status: true,
      registrationClosesAt: true,
      establishmentId: true,
    },
  },
  registrations: {
    select: {
      id: true,
      status: true,
      amountMinor: true,
      paidAt: true,
    },
    take: 1,
  },
} satisfies Prisma.TeamSelect;

type TeamRecord = Prisma.TeamGetPayload<{ include: typeof TEAM_INCLUDE }>;
type JoinableTeam = Prisma.TeamGetPayload<{ select: typeof JOINABLE_TEAM_SELECT }>;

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
    private readonly notifications: EventNotificationsService,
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
    const team = await this.loadJoinableTeam(teamId);
    this.registrations.assertRegistrationOpen(team.competition);
    this.assertTeamRegistrationPaid(team.registrations[0]);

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

    const existing = await this.prisma.teamJoinRequest.findUnique({
      where: { teamId_userId: { teamId, userId: actorId } },
      select: { id: true, status: true },
    });

    // Una solicitud ya pendiente es idempotente y no vuelve a avisar al líder.
    if (existing?.status === JoinRequestStatus.pending) {
      return { teamId, status: 'requested', requestId: existing.id };
    }

    const requestId = await this.requestApproval(actorId, team);

    return { teamId, status: 'requested', requestId };
  }

  /**
   * Reintentar una solicitud rechazada la vuelve a dejar pendiente y genera un
   * aviso nuevo para el líder.
   */
  private async requestApproval(
    actorId: string,
    team: JoinableTeam,
  ): Promise<string> {
    const request = await this.prisma.$transaction(async (tx) => {
      const created = await tx.teamJoinRequest.upsert({
        where: { teamId_userId: { teamId: team.id, userId: actorId } },
        create: {
          teamId: team.id,
          userId: actorId,
          status: JoinRequestStatus.pending,
        },
        update: {
          status: JoinRequestStatus.pending,
          resolvedAt: null,
          resolvedByUserId: null,
        },
      });

      await this.notifications.createTeamJoinRequest(tx, {
        leaderId: team.leaderId,
        establishmentId: team.competition.establishmentId,
        competitionId: team.competitionId,
        teamId: team.id,
        teamName: team.name,
      });

      return created;
    });

    return request.id;
  }

  private async loadJoinableTeam(teamId: string): Promise<JoinableTeam> {
    const team = await this.prisma.team.findUnique({
      where: { id: teamId },
      select: JOINABLE_TEAM_SELECT,
    });

    if (!team) throw teamNotFound();

    return team;
  }

  /**
   * El pago de inscripción es por equipo: el líder paga la inscripción y,
   * hasta que esté confirmada, el equipo no puede sumar integrantes. No hay
   * pago por jugador.
   */
  private assertTeamRegistrationPaid(
    registration:
      | {
          status: RegistrationStatus;
          amountMinor: bigint;
          paidAt: Date | null;
        }
      | undefined,
  ): void {
    if (!registration) {
      throw new AppError(
        409,
        'TEAM_NOT_REGISTERED',
        'El equipo aún no tiene una inscripción en la competencia.',
      );
    }

    const paid =
      registration.status === RegistrationStatus.confirmed &&
      (registration.amountMinor === 0n || registration.paidAt !== null);

    if (!paid) {
      throw new AppError(
        402,
        'TEAM_REGISTRATION_UNPAID',
        'La inscripción del equipo no está pagada; el líder debe pagarla antes de sumar integrantes.',
      );
    }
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
      // La escritura se condiciona a `pending`: si dos resoluciones leyeron la
      // misma solicitud, solo una avanza y la otra recibe el 409.
      const claimed = await tx.teamJoinRequest.updateMany({
        where: { id: request.id, teamId, status: JoinRequestStatus.pending },
        data: {
          status: dto.status,
          resolvedAt: new Date(),
          resolvedByUserId: actorId,
        },
      });

      if (claimed.count === 0) {
        throw new AppError(
          409,
          'JOIN_REQUEST_ALREADY_RESOLVED',
          'La solicitud ya fue resuelta.',
        );
      }

      if (dto.status === JoinRequestStatus.approved) {
        // La inscripción puede haberse cancelado después de la solicitud: el
        // integrante solo entra si sigue vigente y pagada.
        this.assertTeamRegistrationPaid(
          (await this.loadTeamRegistration(tx, teamId)) ?? undefined,
        );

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

      return tx.teamJoinRequest.findUniqueOrThrow({ where: { id: request.id } });
    });

    return this.toJoinRequest(resolved);
  }

  /** Inscripción del equipo leída dentro de la transacción de la resolución. */
  private loadTeamRegistration(
    tx: Prisma.TransactionClient,
    teamId: string,
  ): Promise<{
    status: RegistrationStatus;
    amountMinor: bigint;
    paidAt: Date | null;
  } | null> {
    return tx.registration.findFirst({
      where: { teamId },
      select: { status: true, amountMinor: true, paidAt: true },
    });
  }

  async listByCompetition(
    competitionId: string,
  ): Promise<TeamDto[]> {
    const competition = await this.prisma.competition.findFirst({
      where: {
        id: competitionId,
        status: { notIn: ['draft', 'cancelled'] },
        visibility: CompetitionVisibility.public,
      },
      select: { id: true },
    });

    if (!competition) {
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

import { Injectable } from '@nestjs/common';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/prisma/prisma.service';
import {
  AssignGroupDto,
  CreateCompetitionGroupDto,
  UpdateCompetitionGroupDto,
} from './dto/competition-group.dto';
import { CompetitionGroupDto } from './dto/competition.dto';
import { EventVenueAccessService } from './event-venue-access.service';
import { competitionScope } from './event-venue-scope';
import {
  GROUP_INCLUDE,
  competitionNotFound,
  groupNotFound,
  toGroupDto,
  translateUnique,
  uniqueIds,
} from './event-competition.shared';

/**
 * Grupos de una competencia: alta, edición, borrado y asignación de equipos o
 * inscripciones.
 *
 * Toda consulta filtra por el `establishmentId` de la ruta. Una competencia de
 * otra sede responde 404, nunca 403, para no revelar su existencia.
 */
@Injectable()
export class EventCompetitionGroupsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly venues: EventVenueAccessService,
  ) {}

  async createGroup(
    actorId: string,
    establishmentId: string,
    competitionId: string,
    dto: CreateCompetitionGroupDto,
  ): Promise<CompetitionGroupDto> {
    await this.requireCompetition(actorId, establishmentId, competitionId);
    const phase = dto.phase ?? 'grupos';

    try {
      const group = await this.prisma.competitionGroup.create({
        data: { competitionId, name: dto.name, phase },
        include: GROUP_INCLUDE,
      });

      return toGroupDto(group);
    } catch (error) {
      throw translateUnique(error, {
        code: 'GROUP_ALREADY_EXISTS',
        message: 'Ya existe un grupo con ese nombre en la fase.',
      });
    }
  }

  async listGroups(
    actorId: string,
    establishmentId: string,
    competitionId: string,
    phase?: string,
  ): Promise<CompetitionGroupDto[]> {
    await this.requireCompetition(actorId, establishmentId, competitionId);

    const groups = await this.prisma.competitionGroup.findMany({
      where: { competitionId, ...(phase ? { phase } : {}) },
      include: GROUP_INCLUDE,
      orderBy: [{ phase: 'asc' }, { name: 'asc' }],
    });

    return groups.map((group) => toGroupDto(group));
  }

  async updateGroup(
    actorId: string,
    establishmentId: string,
    competitionId: string,
    groupId: string,
    dto: UpdateCompetitionGroupDto,
  ): Promise<CompetitionGroupDto> {
    await this.requireCompetition(actorId, establishmentId, competitionId);

    const group = await this.prisma.competitionGroup.findFirst({
      where: { id: groupId, competitionId },
      select: { id: true },
    });
    if (!group) throw groupNotFound();

    if (dto.name === undefined && dto.phase === undefined) {
      throw new AppError(
        400,
        'EMPTY_GROUP_UPDATE',
        'Envía al menos el nombre o la fase del grupo.',
      );
    }

    try {
      const updated = await this.prisma.competitionGroup.update({
        where: { id: groupId },
        data: {
          ...(dto.name !== undefined ? { name: dto.name } : {}),
          ...(dto.phase !== undefined ? { phase: dto.phase } : {}),
        },
        include: GROUP_INCLUDE,
      });

      return toGroupDto(updated);
    } catch (error) {
      throw translateUnique(error, {
        code: 'GROUP_ALREADY_EXISTS',
        message: 'Ya existe un grupo con ese nombre en la fase.',
      });
    }
  }

  async deleteGroup(
    actorId: string,
    establishmentId: string,
    competitionId: string,
    groupId: string,
  ): Promise<void> {
    await this.requireCompetition(actorId, establishmentId, competitionId);

    const group = await this.prisma.competitionGroup.findFirst({
      where: { id: groupId, competitionId },
      select: {
        id: true,
        _count: {
          select: { teams: true, registrations: true, matches: true },
        },
      },
    });
    if (!group) throw groupNotFound();

    if (
      group._count.teams > 0 ||
      group._count.registrations > 0 ||
      group._count.matches > 0
    ) {
      throw new AppError(
        409,
        'GROUP_NOT_EMPTY',
        'El grupo tiene equipos, inscripciones o partidos; reasígnalos antes de borrarlo.',
      );
    }

    await this.prisma.competitionGroup.delete({ where: { id: groupId } });
  }

  async assignGroup(
    actorId: string,
    establishmentId: string,
    competitionId: string,
    groupId: string,
    dto: AssignGroupDto,
  ): Promise<CompetitionGroupDto> {
    await this.requireCompetition(actorId, establishmentId, competitionId);

    const group = await this.prisma.competitionGroup.findFirst({
      where: { id: groupId, competitionId },
      select: { id: true, phase: true },
    });
    if (!group) throw groupNotFound();

    const teamIds = uniqueIds(dto.teamIds);
    const registrationIds = uniqueIds(dto.registrationIds);
    if (teamIds.length === 0 && registrationIds.length === 0) {
      throw new AppError(
        400,
        'EMPTY_ASSIGNMENT',
        'Envía al menos un equipo o una inscripción para asignar al grupo.',
      );
    }

    const siblingGroups = await this.prisma.competitionGroup.findMany({
      where: { competitionId, phase: group.phase, id: { not: groupId } },
      select: { id: true },
    });
    const siblingIds = new Set(siblingGroups.map((sibling) => sibling.id));

    if (teamIds.length > 0) {
      await this.assignTeams(competitionId, groupId, group.phase, teamIds, siblingIds);
    }

    if (registrationIds.length > 0) {
      await this.assignRegistrations(
        competitionId,
        groupId,
        group.phase,
        registrationIds,
        siblingIds,
      );
    }

    const updated = await this.prisma.competitionGroup.findUniqueOrThrow({
      where: { id: groupId },
      include: GROUP_INCLUDE,
    });

    return toGroupDto(updated);
  }

  /** Mueve los equipos y su inscripción al grupo, sin romper su fase. */
  private async assignTeams(
    competitionId: string,
    groupId: string,
    phase: string,
    teamIds: string[],
    siblingIds: Set<string>,
  ): Promise<void> {
    const teams = await this.prisma.team.findMany({
      where: { id: { in: teamIds }, competitionId },
      select: { id: true, groupId: true, name: true },
    });
    if (teams.length !== teamIds.length) {
      throw new AppError(
        404,
        'TEAM_NOT_FOUND',
        'Uno o más equipos no existen en la competencia.',
      );
    }

    const alreadyInPhase = teams.find(
      (team) => team.groupId !== null && siblingIds.has(team.groupId),
    );
    if (alreadyInPhase) {
      throw new AppError(
        409,
        'TEAM_ALREADY_IN_PHASE',
        `El equipo ${alreadyInPhase.name} ya está en otro grupo de la fase ${phase}.`,
      );
    }

    await this.prisma.$transaction([
      this.prisma.team.updateMany({
        where: { id: { in: teamIds }, competitionId },
        data: { groupId },
      }),
      this.prisma.registration.updateMany({
        where: { teamId: { in: teamIds }, competitionId },
        data: { groupId },
      }),
    ]);
  }

  /** Mueve inscripciones individuales al grupo, sin romper su fase. */
  private async assignRegistrations(
    competitionId: string,
    groupId: string,
    phase: string,
    registrationIds: string[],
    siblingIds: Set<string>,
  ): Promise<void> {
    const registrations = await this.prisma.registration.findMany({
      where: { id: { in: registrationIds }, competitionId },
      select: { id: true, groupId: true },
    });
    if (registrations.length !== registrationIds.length) {
      throw new AppError(
        404,
        'REGISTRATION_NOT_FOUND',
        'Una o más inscripciones no existen en la competencia.',
      );
    }

    const alreadyInPhase = registrations.find(
      (registration) =>
        registration.groupId !== null && siblingIds.has(registration.groupId),
    );
    if (alreadyInPhase) {
      throw new AppError(
        409,
        'REGISTRATION_ALREADY_IN_PHASE',
        `La inscripción ya está en otro grupo de la fase ${phase}.`,
      );
    }

    await this.prisma.registration.updateMany({
      where: { id: { in: registrationIds }, competitionId },
      data: { groupId },
    });
  }

  /**
   * Exige gestionar la sede (permiso de grupo `eventos:manage` y capacidad
   * `eventos.gestionar`) y que la competencia exista en esa sede.
   */
  private async requireCompetition(
    actorId: string,
    establishmentId: string,
    competitionId: string,
  ): Promise<void> {
    await this.venues.assertManages(actorId, establishmentId);
    const competition = await this.prisma.competition.findFirst({
      where: { id: competitionId, ...competitionScope(establishmentId) },
      select: { id: true },
    });
    if (!competition) throw competitionNotFound();
  }
}

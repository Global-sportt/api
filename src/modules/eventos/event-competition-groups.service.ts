import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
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
  assertGroupField,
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
    assertGroupField(dto.name, 'name');
    assertGroupField(dto.phase, 'phase');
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
    assertGroupField(dto.name, 'name');
    assertGroupField(dto.phase, 'phase');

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

    // Conteo y borrado en la MISMA transacción y con la fila del grupo
    // bloqueada: una asignación que entre entre el conteo y el borrado espera
    // al bloqueo. Cuando el borrado gana, la asignación que esperaba ya no
    // encuentra el grupo (404); cuando gana la asignación, el conteo la ve y
    // responde 409 en vez de borrar el grupo con participantes dentro.
    await this.prisma.$transaction(async (tx) => {
      await lockGroup(tx, competitionId, groupId);

      const group = await tx.competitionGroup.findFirst({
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

      await tx.competitionGroup.delete({ where: { id: groupId } });
    });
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

    // Todo en UNA transacción: se bloquean el grupo destino y los
    // participantes, se valida contra las filas ya bloqueadas y se lee la
    // respuesta dentro de la misma. Así dos asignaciones simultáneas del mismo
    // participante a dos grupos de la fase se serializan (una sola gana, la
    // otra ve la pertenencia recién escrita y recibe 409), un borrado
    // concurrente no puede colarse entre el conteo y el DELETE, y un fallo deja
    // intacta cualquier pertenencia anterior.
    const updated = await this.prisma.$transaction(async (tx) => {
      await lockGroup(tx, competitionId, groupId);

      const group = await tx.competitionGroup.findFirst({
        where: { id: groupId, competitionId },
        select: { id: true, phase: true },
      });
      if (!group) throw groupNotFound();

      const siblingGroups = await tx.competitionGroup.findMany({
        where: { competitionId, phase: group.phase, id: { not: groupId } },
        select: { id: true },
      });
      const siblingIds = new Set(siblingGroups.map((sibling) => sibling.id));

      await lockParticipants(tx, 'teams', competitionId, teamIds);
      await lockParticipants(tx, 'registrations', competitionId, registrationIds);

      await this.assertTeamsAssignable(
        tx,
        competitionId,
        group.phase,
        teamIds,
        siblingIds,
      );
      await this.assertRegistrationsAssignable(
        tx,
        competitionId,
        group.phase,
        registrationIds,
        siblingIds,
      );
      await assignToGroup(tx, { competitionId, groupId }, teamIds, registrationIds);

      return tx.competitionGroup.findUniqueOrThrow({
        where: { id: groupId },
        include: GROUP_INCLUDE,
      });
    });

    return toGroupDto(updated);
  }

  /** Valida los equipos de la asignación sin escribir nada. */
  private async assertTeamsAssignable(
    tx: Prisma.TransactionClient,
    competitionId: string,
    phase: string,
    teamIds: string[],
    siblingIds: Set<string>,
  ): Promise<void> {
    if (teamIds.length === 0) return;

    const teams = await tx.team.findMany({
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
  }

  /** Valida las inscripciones de la asignación sin escribir nada. */
  private async assertRegistrationsAssignable(
    tx: Prisma.TransactionClient,
    competitionId: string,
    phase: string,
    registrationIds: string[],
    siblingIds: Set<string>,
  ): Promise<void> {
    if (registrationIds.length === 0) return;

    const registrations = await tx.registration.findMany({
      where: { id: { in: registrationIds }, competitionId },
      select: { id: true, groupId: true, teamId: true },
    });
    if (registrations.length !== registrationIds.length) {
      throw new AppError(
        404,
        'REGISTRATION_NOT_FOUND',
        'Una o más inscripciones no existen en la competencia.',
      );
    }

    // Una inscripción de equipo se mueve con su equipo, no por su cuenta: la
    // lista explícita es solo para inscripciones individuales.
    if (registrations.some((registration) => registration.teamId !== null)) {
      throw new AppError(
        409,
        'REGISTRATION_IS_TEAM',
        'Una de las inscripciones pertenece a un equipo; asigna el equipo en vez de la inscripción.',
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

/**
 * Bloquea la fila del grupo (`SELECT … FOR UPDATE`) hasta el final de la
 * transacción. Es el punto de serialización entre asignar y borrar: el
 * `DELETE` de un grupo necesita ese mismo bloqueo, y toda referencia nueva al
 * grupo (`UPDATE registrations/teams SET group_id`) necesita `FOR KEY SHARE`
 * sobre la fila, que no convive con `FOR UPDATE` en otra transacción.
 */
async function lockGroup(
  tx: Prisma.TransactionClient,
  competitionId: string,
  groupId: string,
): Promise<void> {
  await tx.$queryRaw`
    SELECT id
    FROM "competition_groups"
    WHERE id = ${groupId}::uuid
      AND competition_id = ${competitionId}::uuid
    FOR UPDATE
  `;
}

/**
 * Bloquea las filas de participantes en el orden del identificador para que dos
 * asignaciones que comparten participantes no puedan quedar en interbloqueo:
 * la segunda espera a que la primera confirme y después relee la pertenencia ya
 * escrita (READ COMMITTED vuelve a evaluar la fila al soltar el bloqueo).
 */
async function lockParticipants(
  tx: Prisma.TransactionClient,
  table: 'teams' | 'registrations',
  competitionId: string,
  ids: string[],
): Promise<void> {
  if (ids.length === 0) return;

  const idList = Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`));
  await tx.$queryRaw`
    SELECT id
    FROM ${Prisma.raw(`"${table}"`)}
    WHERE competition_id = ${competitionId}::uuid
      AND id IN (${idList})
    ORDER BY id
    FOR UPDATE
  `;
}

/**
 * Mueve al grupo los equipos (con su inscripción) y las inscripciones
 * individuales, dentro de la transacción que ya validó ambos conjuntos.
 */
async function assignToGroup(
  tx: Prisma.TransactionClient,
  target: { competitionId: string; groupId: string },
  teamIds: string[],
  registrationIds: string[],
): Promise<void> {
  if (teamIds.length > 0) {
    await tx.team.updateMany({
      where: { id: { in: teamIds }, competitionId: target.competitionId },
      data: { groupId: target.groupId },
    });
    await tx.registration.updateMany({
      where: { teamId: { in: teamIds }, competitionId: target.competitionId },
      data: { groupId: target.groupId },
    });
  }

  if (registrationIds.length > 0) {
    await tx.registration.updateMany({
      where: { id: { in: registrationIds }, competitionId: target.competitionId },
      data: { groupId: target.groupId },
    });
  }
}

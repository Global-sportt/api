import { Injectable } from '@nestjs/common';
import {
  CompetitionVisibility,
  EstablishmentStatus,
  Prisma,
} from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/prisma/prisma.service';
import {
  CompetitionDto,
  CompetitionGroupDto,
  CompetitionSummaryDto,
  CreateCompetitionDto,
  GroupParticipantDto,
  ListCompetitionsQueryDto,
  PlayerCompetitionsQueryDto,
  UpdateCompetitionDto,
} from './dto/competition.dto';
import {
  AssignGroupDto,
  CreateCompetitionGroupDto,
  UpdateCompetitionGroupDto,
} from './dto/competition-group.dto';
import { EventVenueAccessService } from './event-venue-access.service';
import { competitionScope } from './event-venue-scope';

const COMPETITION_INCLUDE = {
  sport: true,
  venues: {
    select: {
      establishmentId: true,
      isPrimary: true,
      establishment: { select: { name: true, slug: true } },
    },
  },
} satisfies Prisma.CompetitionInclude;
const GROUP_INCLUDE = {
  teams: { select: { id: true, name: true } },
  registrations: {
    select: {
      id: true,
      teamId: true,
      team: { select: { name: true } },
      user: {
        select: {
          email: true,
          profile: { select: { displayName: true } },
        },
      },
    },
  },
  matches: { select: { status: true } },
} satisfies Prisma.CompetitionGroupInclude;

type CompetitionRecord = Prisma.CompetitionGetPayload<{
  include: typeof COMPETITION_INCLUDE;
}>;
type GroupRecord = Prisma.CompetitionGroupGetPayload<{
  include: typeof GROUP_INCLUDE;
}>;

/**
 * Competencias de una sede: configuración, grupos y asignaciones.
 *
 * Toda consulta filtra por el `establishmentId` de la ruta. Una competencia de
 * otra sede responde 404, nunca 403, para no revelar su existencia.
 */
@Injectable()
export class EventCompetitionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly venues: EventVenueAccessService,
  ) {}

  async create(
    actorId: string,
    establishmentId: string,
    dto: CreateCompetitionDto,
  ): Promise<CompetitionDto> {
    await this.requireSport(dto.sportId);
    this.assertDates(dto.startsAt, dto.endsAt, dto.registrationClosesAt);
    await this.venues.assertManages(actorId, establishmentId);
    const venueIds = await this.resolveVenues(actorId, establishmentId, dto.venueEstablishmentIds);

    try {
      const competition = await this.prisma.competition.create({
        data: {
          establishmentId,
          sportId: dto.sportId,
          name: dto.name,
          modality: dto.modality,
          status: dto.status,
          visibility: dto.visibility,
          registrationFeeMinor: BigInt(dto.registrationFeeMinor ?? 0),
          currency: dto.currency ?? 'COP',
          tiebreakCriteria: dto.tiebreakCriteria ?? [],
          matchDurationMinutes: dto.matchDurationMinutes,
          phases: dto.phases ?? [],
          prize: dto.prize,
          rules: dto.rules,
          registrationClosesAt: toDate(dto.registrationClosesAt),
          startsAt: toDate(dto.startsAt),
          endsAt: toDate(dto.endsAt),
          venues: {
            create: venueIds.map((venueId, index) => ({
              establishmentId: venueId,
              isPrimary: index === 0,
            })),
          },
        },
        include: COMPETITION_INCLUDE,
      });

      return this.toCompetition(competition);
    } catch (error) {
      throw translateUnique(error, {
        code: 'COMPETITION_NAME_TAKEN',
        message: 'Ya existe una competencia con ese nombre en la sede.',
      });
    }
  }

  async list(
    actorId: string,
    establishmentId: string,
    query: ListCompetitionsQueryDto,
  ): Promise<CompetitionDto[]> {
    await this.venues.assertManages(actorId, establishmentId);
    const competitions = await this.prisma.competition.findMany({
      where: {
        ...competitionScope(establishmentId),
        ...(query.status ? { status: query.status } : {}),
        ...(query.sportCode ? { sport: { code: query.sportCode } } : {}),
      },
      include: COMPETITION_INCLUDE,
      orderBy: { createdAt: 'desc' },
    });

    return competitions.map((competition) => this.toCompetition(competition));
  }

  async get(
    actorId: string,
    establishmentId: string,
    competitionId: string,
  ): Promise<CompetitionSummaryDto> {
    await this.venues.assertManages(actorId, establishmentId);
    const competition = await this.prisma.competition.findFirst({
      where: { id: competitionId, ...competitionScope(establishmentId) },
      include: {
        ...COMPETITION_INCLUDE,
        _count: {
          select: { teams: true, registrations: true, matches: true },
        },
      },
    });

    if (!competition) throw competitionNotFound();

    return {
      ...this.toCompetition(competition),
      teamsCount: competition._count.teams,
      registrationsCount: competition._count.registrations,
      matchesCount: competition._count.matches,
    };
  }

  /**
   * Competencias visibles para un jugador: publicadas, en juego o terminadas.
   * Un borrador no se expone por la ruta pública. Rellena el estado de la
   * inscripción del actor (individual o de su equipo) cuando existe.
   */
  async listPublished(
    query: PlayerCompetitionsQueryDto,
    userId?: string,
  ): Promise<CompetitionDto[]> {
    const competitions = await this.prisma.competition.findMany({
      where: {
        establishmentId: query.establishmentId,
        status: { in: ['published', 'in_progress', 'finished'] },
        visibility: CompetitionVisibility.public,
        ...(query.sportCode ? { sport: { code: query.sportCode } } : {}),
      },
      include: COMPETITION_INCLUDE,
      orderBy: [
        { startsAt: { sort: 'asc', nulls: 'last' } },
        { createdAt: 'asc' },
      ],
    });

    const registrations = await this.registrationsForActor(
      competitions.map((competition) => competition.id),
      userId,
    );

    return competitions.map((competition) =>
      this.toCompetition(competition, registrations.get(competition.id)),
    );
  }

  async getPublished(
    competitionId: string,
    userId?: string,
  ): Promise<CompetitionDto> {
    const competition = await this.prisma.competition.findFirst({
      where: {
        id: competitionId,
        status: { in: ['published', 'in_progress', 'finished'] },
        visibility: CompetitionVisibility.public,
      },
      include: COMPETITION_INCLUDE,
    });

    if (!competition) {
      throw new AppError(
        404,
        'COMPETITION_NOT_FOUND',
        'La competencia no está disponible.',
      );
    }

    const registrations = await this.registrationsForActor(
      [competition.id],
      userId,
    );

    return this.toCompetition(competition, registrations.get(competition.id));
  }

  private async registrationsForActor(
    competitionIds: string[],
    userId?: string,
  ): Promise<Map<string, { status: string; teamId: string | null }>> {
    if (!userId || competitionIds.length === 0) return new Map();

    const registrations = await this.prisma.registration.findMany({
      where: {
        competitionId: { in: competitionIds },
        OR: [{ userId }, { team: { members: { some: { userId } } } }],
      },
      select: { competitionId: true, status: true, teamId: true },
      orderBy: { createdAt: 'asc' },
    });

    const byCompetition = new Map<string, { status: string; teamId: string | null }>();
    for (const registration of registrations) {
      if (!byCompetition.has(registration.competitionId)) {
        byCompetition.set(registration.competitionId, {
          status: registration.status,
          teamId: registration.teamId,
        });
      }
    }

    return byCompetition;
  }

  async update(
    actorId: string,
    establishmentId: string,
    competitionId: string,
    dto: UpdateCompetitionDto,
  ): Promise<CompetitionDto> {
    const current = await this.prisma.competition.findFirst({
      where: { id: competitionId, ...competitionScope(establishmentId) },
      select: {
        establishmentId: true,
        startsAt: true,
        endsAt: true,
        registrationClosesAt: true,
        venues: { select: { establishmentId: true, isPrimary: true } },
      },
    });

    if (!current) throw competitionNotFound();
    await this.venues.assertManages(actorId, current.establishmentId);
    if (dto.sportId) await this.requireSport(dto.sportId);

    this.assertDates(
      dto.startsAt === undefined ? current.startsAt?.toISOString() : dto.startsAt,
      dto.endsAt === undefined ? current.endsAt?.toISOString() : dto.endsAt,
      dto.registrationClosesAt === undefined
        ? current.registrationClosesAt?.toISOString()
        : dto.registrationClosesAt,
    );

    const data: Prisma.CompetitionUpdateInput = {};
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.sportId !== undefined) data.sport = { connect: { id: dto.sportId } };
    if (dto.modality !== undefined) data.modality = dto.modality;
    if (dto.status !== undefined) data.status = dto.status;
    if (dto.visibility !== undefined) data.visibility = dto.visibility;
    if (dto.registrationFeeMinor !== undefined) {
      data.registrationFeeMinor = BigInt(dto.registrationFeeMinor);
    }
    if (dto.currency !== undefined) data.currency = dto.currency;
    if (dto.tiebreakCriteria !== undefined) {
      data.tiebreakCriteria = dto.tiebreakCriteria;
    }
    if (dto.matchDurationMinutes !== undefined) {
      data.matchDurationMinutes = dto.matchDurationMinutes;
    }
    if (dto.phases !== undefined) data.phases = dto.phases;
    if (dto.prize !== undefined) data.prize = dto.prize;
    if (dto.rules !== undefined) data.rules = dto.rules;
    if (dto.registrationClosesAt !== undefined) {
      data.registrationClosesAt = toDate(dto.registrationClosesAt);
    }
    if (dto.startsAt !== undefined) data.startsAt = toDate(dto.startsAt);
    if (dto.endsAt !== undefined) data.endsAt = toDate(dto.endsAt);

    if (dto.venueEstablishmentIds !== undefined) {
      data.venues = await this.buildVenueUpdate(
        actorId,
        current.establishmentId,
        current.venues,
        dto.venueEstablishmentIds,
      );
    }

    try {
      const competition = await this.prisma.competition.update({
        where: { id: competitionId },
        data,
        include: COMPETITION_INCLUDE,
      });

      return this.toCompetition(competition);
    } catch (error) {
      throw translateUnique(error, {
        code: 'COMPETITION_NAME_TAKEN',
        message: 'Ya existe una competencia con ese nombre en la sede.',
      });
    }
  }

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

      return this.toGroup(group);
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

    return groups.map((group) => this.toGroup(group));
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

      return this.toGroup(updated);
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
          `El equipo ${alreadyInPhase.name} ya está en otro grupo de la fase ${group.phase}.`,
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

    if (registrationIds.length > 0) {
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
          registration.groupId !== null &&
          siblingIds.has(registration.groupId),
      );
      if (alreadyInPhase) {
        throw new AppError(
          409,
          'REGISTRATION_ALREADY_IN_PHASE',
          `La inscripción ya está en otro grupo de la fase ${group.phase}.`,
        );
      }

      await this.prisma.registration.updateMany({
        where: { id: { in: registrationIds }, competitionId },
        data: { groupId },
      });
    }

    const updated = await this.prisma.competitionGroup.findUniqueOrThrow({
      where: { id: groupId },
      include: GROUP_INCLUDE,
    });

    return this.toGroup(updated);
  }

  private async requireSport(sportId: string): Promise<void> {
    const sport = await this.prisma.sport.findUnique({
      where: { id: sportId },
      select: { id: true },
    });
    if (!sport) {
      throw new AppError(
        404,
        'SPORT_NOT_FOUND',
        'El deporte no existe en el catálogo.',
      );
    }
  }

  /**
   * Sedes de una competencia multisede. La sede dueña de la ruta siempre
   * participa y ocupa el lugar primario; cada sede extra tiene que existir,
   * estar activa y ser gestionada por el actor (permiso `eventos:manage` y
   * capacidad `eventos.gestionar` de esa sede, no de la ruta).
   */
  private async resolveVenues(
    actorId: string,
    establishmentId: string,
    requested?: string[],
  ): Promise<string[]> {
    const extras = uniqueIds(requested).filter((id) => id !== establishmentId);
    if (extras.length === 0) return [establishmentId];

    const activeVenues = await this.prisma.establishment.findMany({
      where: { id: { in: extras }, status: EstablishmentStatus.active },
      select: { id: true },
    });
    const activeIds = new Set(activeVenues.map((venue) => venue.id));
    const missing = extras.filter((id) => !activeIds.has(id));

    if (missing.length > 0) {
      throw new AppError(
        404,
        'VENUE_NOT_FOUND',
        'Una o más sedes no existen o no están activas.',
      );
    }

    for (const venueId of extras) {
      await this.venues.assertManages(actorId, venueId);
    }

    return [establishmentId, ...extras];
  }

  /**
   * Sincroniza las sedes participantes de una competencia existente. La
   * primaria no se puede quitar; una sede con bloques de calendario tampoco,
   * porque borrarla dejaría partidos sin sede.
   */
  private async buildVenueUpdate(
    actorId: string,
    primaryId: string,
    current: Array<{ establishmentId: string; isPrimary: boolean }>,
    requested: string[],
  ): Promise<Prisma.CompetitionVenueUpdateManyWithoutCompetitionNestedInput> {
    const nextIds = await this.resolveVenues(actorId, primaryId, requested);
    const currentIds = new Set(current.map((venue) => venue.establishmentId));
    const nextIdSet = new Set(nextIds);

    const removed = [...currentIds].filter((id) => !nextIdSet.has(id));
    const added = nextIds.filter((id) => !currentIds.has(id));

    if (removed.length > 0) {
      for (const venueId of removed) {
        await this.venues.assertManages(actorId, venueId);
      }

      const scheduled = await this.prisma.matchSchedule.count({
        where: { establishmentId: { in: removed } },
      });
      if (scheduled > 0) {
        throw new AppError(
          409,
          'VENUE_HAS_SCHEDULE',
          'La sede tiene partidos programados; reubícalos antes de quitarla de la competencia.',
        );
      }
    }

    return {
      ...(removed.length > 0
        ? {
            deleteMany: {
              establishmentId: { in: removed },
              isPrimary: false,
            },
          }
        : {}),
      ...(added.length > 0
        ? {
            create: added.map((establishmentId) => ({ establishmentId })),
          }
        : {}),
    };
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

  private assertDates(
    startsAt?: string | null,
    endsAt?: string | null,
    registrationClosesAt?: string | null,
  ): void {
    const start = toDate(startsAt);
    const end = toDate(endsAt);
    const closes = toDate(registrationClosesAt);

    if (start && end && end.getTime() <= start.getTime()) {
      throw new AppError(
        400,
        'INVALID_COMPETITION_DATES',
        'La fecha de fin debe ser posterior a la fecha de inicio.',
      );
    }

    if (closes && start && closes.getTime() > start.getTime()) {
      throw new AppError(
        400,
        'INVALID_REGISTRATION_DEADLINE',
        'El cierre de inscripción no puede ser posterior al inicio de la competencia.',
      );
    }
  }

  private toCompetition(
    competition: CompetitionRecord,
    myRegistration?: { status: string; teamId: string | null },
  ): CompetitionDto {
    return {
      id: competition.id,
      establishmentId: competition.establishmentId,
      sport: {
        id: competition.sport.id,
        code: competition.sport.code,
        name: competition.sport.name,
      },
      name: competition.name,
      modality: competition.modality,
      status: competition.status,
      visibility: competition.visibility,
      venues: [...competition.venues]
        .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary))
        .map((venue) => ({
          establishmentId: venue.establishmentId,
          name: venue.establishment.name,
          slug: venue.establishment.slug,
          isPrimary: venue.isPrimary,
        })),
      registrationFeeMinor: competition.registrationFeeMinor.toString(),
      currency: competition.currency,
      tiebreakCriteria: competition.tiebreakCriteria,
      matchDurationMinutes: competition.matchDurationMinutes,
      phases: competition.phases,
      prize: competition.prize,
      rules: competition.rules,
      registrationClosesAt: competition.registrationClosesAt?.toISOString() ?? null,
      startsAt: competition.startsAt?.toISOString() ?? null,
      endsAt: competition.endsAt?.toISOString() ?? null,
      createdAt: competition.createdAt.toISOString(),
      updatedAt: competition.updatedAt.toISOString(),
      myRegistrationStatus:
        (myRegistration?.status as CompetitionDto['myRegistrationStatus']) ??
        null,
      myTeamId: myRegistration?.teamId ?? null,
    };
  }

  private toGroup(group: GroupRecord): CompetitionGroupDto {
    const playedMatchesCount = group.matches.filter(
      (match) => match.status === 'played',
    ).length;
    const settledMatchesCount = group.matches.filter(
      (match) => match.status === 'played' || match.status === 'cancelled',
    ).length;

    const phaseStatus: CompetitionGroupDto['phaseStatus'] =
      group.matches.length === 0
        ? 'pending'
        : settledMatchesCount === group.matches.length
          ? 'completed'
          : playedMatchesCount > 0
            ? 'in_progress'
            : 'pending';

    const participants: GroupParticipantDto[] = [
      ...group.teams.map((team) => ({
        type: 'team' as const,
        id: team.id,
        name: team.name,
      })),
      ...group.registrations
        .filter((registration) => registration.teamId === null)
        .map((registration) => ({
          type: 'player' as const,
          id: registration.id,
          name:
            registration.user?.profile?.displayName ??
            registration.user?.email ??
            'Jugador',
        })),
    ].sort((a, b) => a.name.localeCompare(b.name, 'es'));

    return {
      id: group.id,
      competitionId: group.competitionId,
      name: group.name,
      phase: group.phase,
      teamsCount: group.teams.length,
      registrationsCount: group.registrations.length,
      matchesCount: group.matches.length,
      playedMatchesCount,
      phaseStatus,
      participants,
      createdAt: group.createdAt.toISOString(),
    };
  }
}

function toDate(value?: string | null): Date | null {
  if (!value) return null;
  return new Date(value);
}

function uniqueIds(values?: string[]): string[] {
  return [...new Set(values ?? [])];
}

function competitionNotFound(): AppError {
  return new AppError(
    404,
    'COMPETITION_NOT_FOUND',
    'La competencia no existe en la sede.',
  );
}

function groupNotFound(): AppError {
  return new AppError(
    404,
    'GROUP_NOT_FOUND',
    'El grupo no existe en la competencia.',
  );
}

function translateUnique(
  error: unknown,
  input: { code: string; message: string },
): unknown {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  ) {
    return new AppError(409, input.code, input.message);
  }

  return error;
}

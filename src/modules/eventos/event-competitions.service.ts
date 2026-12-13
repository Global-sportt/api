import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/prisma/prisma.service';
import {
  CompetitionDto,
  CompetitionSummaryDto,
  CreateCompetitionDto,
  ListCompetitionsQueryDto,
  UpdateCompetitionDto,
} from './dto/competition.dto';
import { EventCompetitionVenuesService } from './event-competition-venues.service';
import { EventVenueAccessService } from './event-venue-access.service';
import { lockCompetition } from './event-locks';
import { competitionScope } from './event-venue-scope';
import {
  COMPETITION_INCLUDE,
  competitionNotFound,
  competitionUpdateData,
  toCompetitionDto,
  toDate,
  translateUnique,
} from './event-competition.shared';

/**
 * Competencias de una sede: configuración y sedes participantes.
 *
 * Toda consulta filtra por el `establishmentId` de la ruta. Una competencia de
 * otra sede responde 404, nunca 403, para no revelar su existencia.
 */
@Injectable()
export class EventCompetitionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly venues: EventVenueAccessService,
    private readonly competitionVenues: EventCompetitionVenuesService,
  ) {}

  async create(
    actorId: string,
    establishmentId: string,
    dto: CreateCompetitionDto,
  ): Promise<CompetitionDto> {
    await this.requireSport(dto.sportId);
    this.assertDates(dto.startsAt, dto.endsAt, dto.registrationClosesAt);
    await this.venues.assertManages(actorId, establishmentId);
    const venueIds = await this.competitionVenues.resolveVenues(
      actorId,
      establishmentId,
      dto.venueEstablishmentIds,
    );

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

      return toCompetitionDto(competition);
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

    return competitions.map((competition) => toCompetitionDto(competition));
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
      ...toCompetitionDto(competition),
      teamsCount: competition._count.teams,
      registrationsCount: competition._count.registrations,
      matchesCount: competition._count.matches,
    };
  }

  async update(
    actorId: string,
    establishmentId: string,
    competitionId: string,
    dto: UpdateCompetitionDto,
  ): Promise<CompetitionDto> {
    const current = await this.loadCurrent(establishmentId, competitionId);

    if (!current) throw competitionNotFound();
    await this.venues.assertManages(actorId, current.establishmentId);
    if (dto.sportId) await this.requireSport(dto.sportId);

    if (dto.venueEstablishmentIds !== undefined) {
      return this.updateWithVenues(actorId, establishmentId, competitionId, dto);
    }

    this.assertCurrentDates(dto, current);

    try {
      const competition = await this.prisma.competition.update({
        where: { id: competitionId },
        data: competitionUpdateData(dto),
        include: COMPETITION_INCLUDE,
      });

      return toCompetitionDto(competition);
    } catch (error) {
      throw translateUnique(error, {
        code: 'COMPETITION_NAME_TAKEN',
        message: 'Ya existe una competencia con ese nombre en la sede.',
      });
    }
  }

  /**
   * Edición con sedes participantes: se ejecuta bajo el candado de la
   * competencia, que también toma el alta de bloques del calendario. Así la
   * participación y el conteo de bloques se leen y se escriben en la misma
   * sección crítica y no queda un bloque en una sede recién quitada.
   */
  private async updateWithVenues(
    actorId: string,
    establishmentId: string,
    competitionId: string,
    dto: UpdateCompetitionDto,
  ): Promise<CompetitionDto> {
    try {
      const competition = await this.prisma.$transaction(async (tx) => {
        await lockCompetition(tx, competitionId);

        const current = await this.loadCurrent(establishmentId, competitionId, tx);
        if (!current) throw competitionNotFound();
        this.assertCurrentDates(dto, current);

        await this.competitionVenues.syncVenues(
          tx,
          actorId,
          current.establishmentId,
          competitionId,
          current.venues,
          dto.venueEstablishmentIds ?? [],
        );

        return tx.competition.update({
          where: { id: competitionId },
          data: competitionUpdateData(dto),
          include: COMPETITION_INCLUDE,
        });
      });

      return toCompetitionDto(competition);
    } catch (error) {
      throw translateUnique(error, {
        code: 'COMPETITION_NAME_TAKEN',
        message: 'Ya existe una competencia con ese nombre en la sede.',
      });
    }
  }

  private loadCurrent(
    establishmentId: string,
    competitionId: string,
    db: Pick<Prisma.TransactionClient, 'competition'> = this.prisma,
  ): Promise<{
    establishmentId: string;
    startsAt: Date | null;
    endsAt: Date | null;
    registrationClosesAt: Date | null;
    venues: Array<{ establishmentId: string; isPrimary: boolean }>;
  } | null> {
    return db.competition.findFirst({
      where: { id: competitionId, ...competitionScope(establishmentId) },
      select: {
        establishmentId: true,
        startsAt: true,
        endsAt: true,
        registrationClosesAt: true,
        venues: { select: { establishmentId: true, isPrimary: true } },
      },
    });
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

  private assertCurrentDates(
    dto: UpdateCompetitionDto,
    current: {
      startsAt: Date | null;
      endsAt: Date | null;
      registrationClosesAt: Date | null;
    },
  ): void {
    this.assertDates(
      dto.startsAt === undefined ? current.startsAt?.toISOString() : dto.startsAt,
      dto.endsAt === undefined ? current.endsAt?.toISOString() : dto.endsAt,
      dto.registrationClosesAt === undefined
        ? current.registrationClosesAt?.toISOString()
        : dto.registrationClosesAt,
    );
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
}


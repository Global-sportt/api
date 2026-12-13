import { Injectable } from '@nestjs/common';
import { MatchStatus, Prisma } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/prisma/prisma.service';
import {
  CreateMatchDto,
  ListMatchesQueryDto,
  MatchDto,
  MatchResultDto,
  RegisterMatchResultDto,
} from './dto/match.dto';
import { competitionScope } from './event-venue-scope';
import { EventVenueAccessService } from './event-venue-access.service';
import { lockRegistrations } from './event-locks';

const MATCH_INCLUDE = {
  result: true,
} satisfies Prisma.MatchInclude;

type MatchRecord = Prisma.MatchGetPayload<{ include: typeof MATCH_INCLUDE }>;
type ResultRecord = NonNullable<MatchRecord['result']>;

/**
 * Partidos y resultados de una competencia.
 *
 * Fútbol: `homeScore`/`awayScore` son goles y las tarjetas alimentan el
 * desempate. Pádel/tenis: `homeScore`/`awayScore` son sets y `homeGames`/
 * `awayGames` son games. Solo se programan partidos entre inscripciones
 * `confirmed`.
 */
@Injectable()
export class EventMatchesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly venues: EventVenueAccessService,
  ) {}

  async create(
    actorId: string,
    establishmentId: string,
    competitionId: string,
    dto: CreateMatchDto,
  ): Promise<MatchDto> {
    const competition = await this.loadCompetition(actorId, establishmentId, competitionId);

    this.assertDifferentRegistrations(dto);
    await this.assertGroupBelongsToCompetition(dto.groupId, competitionId);

    const match = await this.prisma.$transaction(async (tx) => {
      // El estado y el grupo de las inscripciones se leen con la fila
      // bloqueada: una cancelación concurrente no puede confirmarse entre la
      // lectura y el `INSERT` del partido.
      await lockRegistrations(tx, [dto.homeRegistrationId, dto.awayRegistrationId]);

      const registrations = await this.loadMatchRegistrations(tx, dto, competitionId);
      this.assertMatchableRegistrations(
        registrations,
        competition.modality === 'teams',
      );
      this.assertRegistrationsInGroup(registrations, dto.groupId);

      return tx.match.create({
        data: {
          competitionId,
          groupId: dto.groupId,
          homeRegistrationId: dto.homeRegistrationId,
          awayRegistrationId: dto.awayRegistrationId,
          scheduledAt: dto.scheduledAt ? new Date(dto.scheduledAt) : null,
        },
        include: MATCH_INCLUDE,
      });
    });

    return this.toMatch(match);
  }

  async list(
    actorId: string,
    establishmentId: string,
    competitionId: string,
    query: ListMatchesQueryDto,
  ): Promise<MatchDto[]> {
    await this.requireCompetition(actorId, establishmentId, competitionId);

    const matches = await this.prisma.match.findMany({
      where: {
        competitionId,
        ...(query.groupId ? { groupId: query.groupId } : {}),
        ...(query.status ? { status: query.status } : {}),
      },
      include: MATCH_INCLUDE,
      orderBy: [
        { scheduledAt: { sort: 'asc', nulls: 'last' } },
        { createdAt: 'asc' },
      ],
    });

    return matches.map((match) => this.toMatch(match));
  }

  async registerResult(
    establishmentId: string,
    competitionId: string,
    matchId: string,
    actorId: string,
    dto: RegisterMatchResultDto,
  ): Promise<MatchDto> {
    await this.venues.assertManages(actorId, establishmentId);
    const match = await this.prisma.match.findFirst({
      where: {
        id: matchId,
        competitionId,
        competition: { establishmentId },
      },
      select: { id: true, status: true, competition: { select: { sport: { select: { code: true } } } } },
    });

    if (!match) {
      throw new AppError(
        404,
        'MATCH_NOT_FOUND',
        'El partido no existe en la competencia.',
      );
    }

    if (match.status === MatchStatus.cancelled) {
      throw new AppError(
        409,
        'MATCH_CANCELLED',
        'El partido está cancelado y no admite resultados.',
      );
    }

    const isFootball = match.competition.sport.code === 'futbol';

    if (isFootball && (dto.homeGames !== undefined || dto.awayGames !== undefined)) {
      throw new AppError(
        400,
        'UNEXPECTED_GAMES',
        'En fútbol el marcador son goles; no envíes games.',
      );
    }

    if (!isFootball && (dto.homeScore > 5 || dto.awayScore > 5)) {
      throw new AppError(
        400,
        'INVALID_SETS',
        'En pádel/tenis el marcador son sets (máximo 5).',
      );
    }

    const resultData = matchResultData(isFootball, dto);

    const [, updated] = await this.prisma.$transaction([
      this.prisma.matchResult.upsert({
        where: { matchId },
        create: {
          matchId,
          ...resultData,
          registeredByUserId: actorId,
        },
        update: {
          ...resultData,
          registeredByUserId: actorId,
          registeredAt: new Date(),
        },
      }),
      this.prisma.match.update({
        where: { id: matchId },
        data: { status: MatchStatus.played },
        include: MATCH_INCLUDE,
      }),
    ]);

    return this.toMatch(updated);
  }

  private assertDifferentRegistrations(dto: CreateMatchDto): void {
    if (dto.homeRegistrationId === dto.awayRegistrationId) {
      throw new AppError(
        400,
        'SAME_REGISTRATION',
        'Un partido no puede enfrentar a la misma inscripción consigo misma.',
      );
    }
  }

  private async assertGroupBelongsToCompetition(
    groupId: string | undefined,
    competitionId: string,
  ): Promise<void> {
    if (!groupId) return;

    const group = await this.prisma.competitionGroup.findFirst({
      where: { id: groupId, competitionId },
      select: { id: true },
    });
    if (!group) {
      throw new AppError(
        404,
        'GROUP_NOT_FOUND',
        'El grupo no existe en la competencia.',
      );
    }
  }

  private loadMatchRegistrations(
    tx: Prisma.TransactionClient,
    dto: CreateMatchDto,
    competitionId: string,
  ): Promise<
    Array<{
      id: string;
      status: string;
      teamId: string | null;
      userId: string | null;
      groupId: string | null;
    }>
  > {
    return tx.registration.findMany({
      where: {
        id: {
          in: [dto.homeRegistrationId, dto.awayRegistrationId],
        },
        competitionId,
      },
      select: {
        id: true,
        status: true,
        teamId: true,
        userId: true,
        groupId: true,
      },
    });
  }

  private assertMatchableRegistrations(
    registrations: Array<{
      status: string;
      teamId: string | null;
      userId: string | null;
    }>,
    usesTeams: boolean,
  ): void {
    if (registrations.length !== 2) {
      throw new AppError(
        404,
        'REGISTRATION_NOT_FOUND',
        'Una o ambas inscripciones no existen en la competencia.',
      );
    }

    if (
      registrations.some((registration) => registration.status !== 'confirmed')
    ) {
      throw new AppError(
        409,
        'REGISTRATION_NOT_CONFIRMED',
        'Solo compiten inscripciones confirmadas (con pago cuando aplica).',
      );
    }

    if (
      registrations.some((registration) =>
        usesTeams ? registration.teamId === null : registration.userId === null,
      )
    ) {
      throw new AppError(
        409,
        'REGISTRATION_MODALITY_MISMATCH',
        'La modalidad de la competencia no coincide con la inscripción.',
      );
    }
  }

  /**
   * Las dos inscripciones del partido tienen que estar en el grupo que se
   * indica. Un partido con `groupId` de A y participantes de B no lo encuentra
   * ninguna de las dos tablas al registrar el resultado.
   */
  private assertRegistrationsInGroup(
    registrations: Array<{ groupId: string | null }>,
    groupId: string | undefined,
  ): void {
    if (!groupId) return;

    if (registrations.some((registration) => registration.groupId !== groupId)) {
      throw new AppError(
        409,
        'REGISTRATION_NOT_IN_GROUP',
        'Las dos inscripciones del partido deben pertenecer al grupo indicado.',
      );
    }
  }

  private async loadCompetition(
    actorId: string,
    establishmentId: string,
    competitionId: string,
  ): Promise<{ id: string; modality: string }> {
    await this.venues.assertManages(actorId, establishmentId);
    const competition = await this.prisma.competition.findFirst({
      where: { id: competitionId, ...competitionScope(establishmentId) },
      select: { id: true, modality: true },
    });
    if (!competition) {
      throw new AppError(
        404,
        'COMPETITION_NOT_FOUND',
        'La competencia no existe en la sede.',
      );
    }

    return competition;
  }

  private async requireCompetition(
    actorId: string,
    establishmentId: string,
    competitionId: string,
  ): Promise<void> {
    await this.loadCompetition(actorId, establishmentId, competitionId);
  }

  private toMatch(match: MatchRecord): MatchDto {
    return {
      id: match.id,
      competitionId: match.competitionId,
      groupId: match.groupId,
      homeRegistrationId: match.homeRegistrationId,
      awayRegistrationId: match.awayRegistrationId,
      status: match.status,
      scheduledAt: match.scheduledAt?.toISOString() ?? null,
      result: match.result ? this.toResult(match.result) : null,
    };
  }

  private toResult(result: ResultRecord): MatchResultDto {
    return {
      id: result.id,
      homeScore: result.homeScore,
      awayScore: result.awayScore,
      homeSets: result.homeSets,
      awaySets: result.awaySets,
      homeGames: result.homeGames,
      awayGames: result.awayGames,
      homeYellowCards: result.homeYellowCards,
      homeRedCards: result.homeRedCards,
      awayYellowCards: result.awayYellowCards,
      awayRedCards: result.awayRedCards,
      registeredAt: result.registeredAt.toISOString(),
    };
  }
}

/**
 * Marcador que se guarda según el deporte: en fútbol son goles y tarjetas; en
 * pádel/tenis, sets y games (las tarjetas no aplican).
 */
function matchResultData(
  isFootball: boolean,
  dto: RegisterMatchResultDto,
): Omit<Prisma.MatchResultUncheckedCreateInput, 'matchId' | 'registeredByUserId'> {
  if (isFootball) {
    return {
      homeScore: dto.homeScore,
      awayScore: dto.awayScore,
      homeSets: null,
      awaySets: null,
      homeGames: null,
      awayGames: null,
      homeYellowCards: dto.homeYellowCards ?? 0,
      homeRedCards: dto.homeRedCards ?? 0,
      awayYellowCards: dto.awayYellowCards ?? 0,
      awayRedCards: dto.awayRedCards ?? 0,
    };
  }

  return {
    homeScore: dto.homeScore,
    awayScore: dto.awayScore,
    homeSets: dto.homeScore,
    awaySets: dto.awayScore,
    homeGames: dto.homeGames ?? 0,
    awayGames: dto.awayGames ?? 0,
    homeYellowCards: 0,
    homeRedCards: 0,
    awayYellowCards: 0,
    awayRedCards: 0,
  };
}

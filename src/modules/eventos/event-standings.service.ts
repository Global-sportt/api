import { Injectable } from '@nestjs/common';
import { CompetitionVisibility, Prisma } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/prisma/prisma.service';
import {
  StandingsDto,
  StandingsQueryDto,
  StandingRowDto,
} from './dto/standings.dto';
import { EventVenueAccessService } from './event-venue-access.service';

const FOOTBALL_CODE = 'futbol';
const VISIBLE_STATUSES = ['published', 'in_progress', 'finished'] as const;

/** Datos de una fila: la inscripción y su nombre para la tabla. */
const ROW_SELECT = {
  id: true,
  teamId: true,
  userId: true,
  team: { select: { name: true } },
  user: {
    select: {
      email: true,
      profile: { select: { displayName: true } },
    },
  },
} satisfies Prisma.RegistrationSelect;

interface StandingAccumulator {
  registrationId: string;
  teamId: string | null;
  userId: string | null;
  competitorName: string;
  played: number;
  won: number;
  drawn: number;
  lost: number;
  points: number;
  goalsFor: number;
  goalsAgainst: number;
  yellowCards: number;
  redCards: number;
  setsFor: number;
  setsAgainst: number;
  gamesFor: number;
  gamesAgainst: number;
}

/** Filtro de grupo compartido por las consultas de inscripciones y partidos. */
type GroupFilter = {
  groupId?: string;
  group?: { phase: string };
};

interface StandingCompetition {
  id: string;
  modality: 'teams' | 'individual';
  sport: { code: string; name: string };
}

/**
 * Tabla de posiciones calculada en vivo desde los resultados.
 *
 * Orden mínimo (el mismo para fútbol y para pádel/tenis):
 * puntos ↓ → goles/tantos a favor ↓ → goles/tantos en contra ↑ →
 * total de tarjetas ↑ (amarillas + rojas, peso 1 por defecto) → nombre.
 * En pádel/tenis los "goles" son los sets ganados; games queda como detalle.
 * La competencia puede publicar criterios adicionales, pero esta cadena es la
 * base que exige el reglamento.
 */
@Injectable()
export class EventStandingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly venues: EventVenueAccessService,
  ) {}

  async get(
    actorId: string,
    establishmentId: string,
    competitionId: string,
    query: StandingsQueryDto,
  ): Promise<StandingsDto> {
    await this.venues.assertManages(actorId, establishmentId);
    const competition = await this.prisma.competition.findFirst({
      where: { id: competitionId, establishmentId },
      select: {
        id: true,
        modality: true,
        sport: { select: { code: true, name: true } },
      },
    });
    if (!competition) {
      throw new AppError(
        404,
        'COMPETITION_NOT_FOUND',
        'La competencia no existe en la sede.',
      );
    }

    return this.build(competition, query);
  }

  /**
   * Tabla visible para jugadores: solo competencias publicadas, en juego o
   * terminadas. Un borrador o una competencia cancelada responde 404.
   */
  async getPublic(
    competitionId: string,
    query: StandingsQueryDto,
  ): Promise<StandingsDto> {
    const competition = await this.prisma.competition.findFirst({
      where: {
        id: competitionId,
        status: { in: [...VISIBLE_STATUSES] },
        visibility: CompetitionVisibility.public,
      },
      select: {
        id: true,
        modality: true,
        sport: { select: { code: true, name: true } },
      },
    });
    if (!competition) {
      throw new AppError(
        404,
        'COMPETITION_NOT_FOUND',
        'La competencia no está disponible.',
      );
    }

    return this.build(competition, query);
  }

  private async build(
    competition: StandingCompetition,
    query: StandingsQueryDto,
  ): Promise<StandingsDto> {
    assertUnambiguousFilter(query);

    const isFootball = competition.sport.code === FOOTBALL_CODE;
    const groupFilter = groupFilterFor(query);

    const rows = await this.loadRows(competition.id, groupFilter);
    await this.applyResults(competition.id, groupFilter, rows, isFootball);

    return toStandingsDto(competition, query, rows, isFootball);
  }

  /** Una fila por inscripción confirmada, incluso si aún no jugó. */
  private async loadRows(
    competitionId: string,
    groupFilter: GroupFilter,
  ): Promise<Map<string, StandingAccumulator>> {
    const registrations = await this.prisma.registration.findMany({
      where: {
        competitionId,
        status: 'confirmed',
        ...groupFilter,
      },
      select: ROW_SELECT,
    });

    const rows = new Map<string, StandingAccumulator>();
    for (const registration of registrations) {
      rows.set(registration.id, emptyRow(registration));
    }

    return rows;
  }

  /** Vuelca los partidos jugados sobre las filas de las dos inscripciones. */
  private async applyResults(
    competitionId: string,
    groupFilter: GroupFilter,
    rows: Map<string, StandingAccumulator>,
    isFootball: boolean,
  ): Promise<void> {
    const matches = await this.prisma.match.findMany({
      where: {
        competitionId,
        status: 'played',
        ...groupFilter,
      },
      select: {
        homeRegistrationId: true,
        awayRegistrationId: true,
        result: {
          select: {
            homeScore: true,
            awayScore: true,
            homeSets: true,
            awaySets: true,
            homeGames: true,
            awayGames: true,
            homeYellowCards: true,
            homeRedCards: true,
            awayYellowCards: true,
            awayRedCards: true,
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    await this.includeMatchParticipants(competitionId, matches, rows);

    for (const match of matches) {
      const home = rows.get(match.homeRegistrationId);
      const away = rows.get(match.awayRegistrationId);
      if (!home || !away || !match.result) continue;

      if (isFootball) {
        applyFootball(home, away, match.result);
      } else {
        applyRacket(home, away, match.result);
      }
    }
  }

  /**
   * Un equipo que avanzó de fase conserva sus partidos en el grupo anterior
   * aunque su `groupId` ya apunte al grupo de la fase nueva. Sus filas entran
   * desde los partidos del grupo filtrado, así la clasificación histórica no
   * pierde participantes ni resultados.
   */
  private async includeMatchParticipants(
    competitionId: string,
    matches: Array<{ homeRegistrationId: string; awayRegistrationId: string }>,
    rows: Map<string, StandingAccumulator>,
  ): Promise<void> {
    const missing = [
      ...new Set(
        matches.flatMap((match) => [
          match.homeRegistrationId,
          match.awayRegistrationId,
        ]),
      ),
    ].filter((registrationId) => !rows.has(registrationId));

    if (missing.length === 0) return;

    const registrations = await this.prisma.registration.findMany({
      where: { id: { in: missing }, competitionId, status: 'confirmed' },
      select: ROW_SELECT,
    });

    for (const registration of registrations) {
      if (!rows.has(registration.id)) {
        rows.set(registration.id, emptyRow(registration));
      }
    }
  }
}

function assertUnambiguousFilter(query: StandingsQueryDto): void {
  if (query.groupId && query.phase) {
    throw new AppError(
      400,
      'AMBIGUOUS_STANDINGS_FILTER',
      'Filtra por groupId o por phase, no por ambos.',
    );
  }
}

function groupFilterFor(query: StandingsQueryDto): GroupFilter {
  if (query.groupId) return { groupId: query.groupId };
  if (query.phase) return { group: { phase: query.phase } };
  return {};
}

function emptyRow(registration: {
  id: string;
  teamId: string | null;
  userId: string | null;
  team: { name: string } | null;
  user: { email: string; profile: { displayName: string | null } | null } | null;
}): StandingAccumulator {
  return {
    registrationId: registration.id,
    teamId: registration.teamId,
    userId: registration.userId,
    competitorName:
      registration.team?.name ??
      registration.user?.profile?.displayName ??
      registration.user?.email ??
      'Participante',
    played: 0,
    won: 0,
    drawn: 0,
    lost: 0,
    points: 0,
    goalsFor: 0,
    goalsAgainst: 0,
    yellowCards: 0,
    redCards: 0,
    setsFor: 0,
    setsAgainst: 0,
    gamesFor: 0,
    gamesAgainst: 0,
  };
}

function toStandingsDto(
  competition: StandingCompetition,
  query: StandingsQueryDto,
  rows: Map<string, StandingAccumulator>,
  isFootball: boolean,
): StandingsDto {
  const sorted = [...rows.values()].sort(standingsComparator);

  return {
    competitionId: competition.id,
    sportCode: competition.sport.code,
    sportName: competition.sport.name,
    modality: competition.modality,
    groupId: query.groupId ?? null,
    phase: query.groupId ? null : (query.phase ?? null),
    generatedAt: new Date().toISOString(),
    rows: sorted.map((row, index) => toRow(row, index + 1, isFootball)),
  };
}

type ResultSlice = {
  homeScore: number;
  awayScore: number;
  homeSets: number | null;
  awaySets: number | null;
  homeGames: number | null;
  awayGames: number | null;
  homeYellowCards: number;
  homeRedCards: number;
  awayYellowCards: number;
  awayRedCards: number;
};

function applyFootball(
  home: StandingAccumulator,
  away: StandingAccumulator,
  result: ResultSlice,
): void {
  home.played += 1;
  away.played += 1;
  home.goalsFor += result.homeScore;
  home.goalsAgainst += result.awayScore;
  away.goalsFor += result.awayScore;
  away.goalsAgainst += result.homeScore;
  home.yellowCards += result.homeYellowCards;
  home.redCards += result.homeRedCards;
  away.yellowCards += result.awayYellowCards;
  away.redCards += result.awayRedCards;

  if (result.homeScore > result.awayScore) {
    home.won += 1;
    home.points += 3;
    away.lost += 1;
  } else if (result.homeScore < result.awayScore) {
    away.won += 1;
    away.points += 3;
    home.lost += 1;
  } else {
    home.drawn += 1;
    away.drawn += 1;
    home.points += 1;
    away.points += 1;
  }
}

function applyRacket(
  home: StandingAccumulator,
  away: StandingAccumulator,
  result: ResultSlice,
): void {
  const homeSets = result.homeSets ?? result.homeScore;
  const awaySets = result.awaySets ?? result.awayScore;
  const homeGames = result.homeGames ?? 0;
  const awayGames = result.awayGames ?? 0;

  home.played += 1;
  away.played += 1;
  home.setsFor += homeSets;
  home.setsAgainst += awaySets;
  away.setsFor += awaySets;
  away.setsAgainst += homeSets;
  home.gamesFor += homeGames;
  home.gamesAgainst += awayGames;
  away.gamesFor += awayGames;
  away.gamesAgainst += homeGames;

  // Para la tabla, "goles" son los sets: es el marcador del partido.
  home.goalsFor += homeSets;
  home.goalsAgainst += awaySets;
  away.goalsFor += awaySets;
  away.goalsAgainst += homeSets;

  if (homeSets > awaySets || (homeSets === awaySets && homeGames > awayGames)) {
    home.won += 1;
    home.points += 3;
    away.lost += 1;
  } else if (
    awaySets > homeSets ||
    (homeSets === awaySets && awayGames > homeGames)
  ) {
    away.won += 1;
    away.points += 3;
    home.lost += 1;
  } else {
    home.drawn += 1;
    away.drawn += 1;
    home.points += 1;
    away.points += 1;
  }
}

function totalCards(row: StandingAccumulator): number {
  return row.yellowCards + row.redCards;
}

function standingsComparator(
  a: StandingAccumulator,
  b: StandingAccumulator,
): number {
  return (
    b.points - a.points ||
    b.goalsFor - a.goalsFor ||
    a.goalsAgainst - b.goalsAgainst ||
    totalCards(a) - totalCards(b) ||
    a.competitorName.localeCompare(b.competitorName, 'es')
  );
}

function toRow(
  row: StandingAccumulator,
  position: number,
  isFootball: boolean,
): StandingRowDto {
  return {
    position,
    registrationId: row.registrationId,
    teamId: row.teamId,
    userId: row.userId,
    competitorName: row.competitorName,
    played: row.played,
    won: row.won,
    drawn: row.drawn,
    lost: row.lost,
    points: row.points,
    goalsFor: row.goalsFor,
    goalsAgainst: row.goalsAgainst,
    goalDifference: row.goalsFor - row.goalsAgainst,
    yellowCards: isFootball ? row.yellowCards : 0,
    redCards: isFootball ? row.redCards : 0,
    setsFor: isFootball ? null : row.setsFor,
    setsAgainst: isFootball ? null : row.setsAgainst,
    setDifference: isFootball ? null : row.setsFor - row.setsAgainst,
    gamesFor: isFootball ? null : row.gamesFor,
    gamesAgainst: isFootball ? null : row.gamesAgainst,
    gameDifference: isFootball ? null : row.gamesFor - row.gamesAgainst,
  };
}

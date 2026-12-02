import { Injectable } from '@nestjs/common';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/prisma/prisma.service';
import {
  StandingsDto,
  StandingsQueryDto,
  StandingRowDto,
} from './dto/standings.dto';

const FOOTBALL_CODE = 'futbol';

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

/**
 * Tabla de posiciones calculada en vivo desde los resultados.
 *
 * No hay tabla materializada: cada consulta agrega los partidos `played` con
 * resultado. Fútbol ordena por puntos, diferencia y goles; pádel/tenis por
 * partidos ganados, diferencia de sets y de games. El desempate final es el
 * nombre para que la respuesta sea determinista.
 */
@Injectable()
export class EventStandingsService {
  constructor(private readonly prisma: PrismaService) {}

  async get(
    establishmentId: string,
    competitionId: string,
    query: StandingsQueryDto,
  ): Promise<StandingsDto> {
    if (query.groupId && query.phase) {
      throw new AppError(
        400,
        'AMBIGUOUS_STANDINGS_FILTER',
        'Filtra por groupId o por phase, no por ambos.',
      );
    }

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

    const isFootball = competition.sport.code === FOOTBALL_CODE;

    const groupFilter = query.groupId
      ? { groupId: query.groupId }
      : query.phase
        ? { group: { phase: query.phase } }
        : {};

    const registrations = await this.prisma.registration.findMany({
      where: {
        competitionId,
        status: 'confirmed',
        ...groupFilter,
      },
      select: {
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
      },
    });

    const rows = new Map<string, StandingAccumulator>();
    for (const registration of registrations) {
      rows.set(registration.id, {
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
      });
    }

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

    const sorted = [...rows.values()].sort(
      isFootball ? footballComparator : racketComparator,
    );

    return {
      competitionId: competition.id,
      sportCode: competition.sport.code,
      sportName: competition.sport.name,
      modality: competition.modality,
      groupId: query.groupId ?? null,
      phase: query.groupId ? null : (query.phase ?? null),
      generatedAt: new Date().toISOString(),
      rows: sorted.map((row, index) =>
        isFootball
          ? toFootballRow(row, index + 1)
          : toRacketRow(row, index + 1),
      ),
    };
  }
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

  if (homeSets > awaySets || (homeSets === awaySets && homeGames > awayGames)) {
    home.won += 1;
    away.lost += 1;
  } else if (
    awaySets > homeSets ||
    (homeSets === awaySets && awayGames > homeGames)
  ) {
    away.won += 1;
    home.lost += 1;
  } else {
    home.drawn += 1;
    away.drawn += 1;
  }
}

function footballComparator(
  a: StandingAccumulator,
  b: StandingAccumulator,
): number {
  return (
    b.points - a.points ||
    b.goalsFor - b.goalsAgainst - (a.goalsFor - a.goalsAgainst) ||
    b.goalsFor - a.goalsFor ||
    a.yellowCards - b.yellowCards ||
    a.redCards - b.redCards ||
    a.competitorName.localeCompare(b.competitorName, 'es')
  );
}

function racketComparator(
  a: StandingAccumulator,
  b: StandingAccumulator,
): number {
  return (
    b.won - a.won ||
    b.setsFor - b.setsAgainst - (a.setsFor - a.setsAgainst) ||
    b.gamesFor - b.gamesAgainst - (a.gamesFor - a.gamesAgainst) ||
    a.competitorName.localeCompare(b.competitorName, 'es')
  );
}

function toFootballRow(
  row: StandingAccumulator,
  position: number,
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
    yellowCards: row.yellowCards,
    redCards: row.redCards,
    setsFor: null,
    setsAgainst: null,
    setDifference: null,
    gamesFor: null,
    gamesAgainst: null,
    gameDifference: null,
  };
}

function toRacketRow(
  row: StandingAccumulator,
  position: number,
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
    points: null,
    goalsFor: null,
    goalsAgainst: null,
    goalDifference: null,
    yellowCards: null,
    redCards: null,
    setsFor: row.setsFor,
    setsAgainst: row.setsAgainst,
    setDifference: row.setsFor - row.setsAgainst,
    gamesFor: row.gamesFor,
    gamesAgainst: row.gamesAgainst,
    gameDifference: row.gamesFor - row.gamesAgainst,
  };
}

import type { PrismaService } from '@/prisma/prisma.service';
import { EventStandingsService } from './event-standings.service';

const ESTABLISHMENT_ID = '11111111-1111-4111-8111-111111111111';
const COMPETITION_ID = '22222222-2222-4222-8222-222222222222';
const GROUP_ID = '33333333-3333-4333-8333-333333333333';
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function registration(id: string, name: string) {
  return {
    id,
    teamId: `team-${id}`,
    userId: null,
    team: { name },
    user: null,
  };
}

function result(
  homeScore: number,
  awayScore: number,
  overrides: Record<string, unknown> = {},
) {
  return {
    homeScore,
    awayScore,
    homeSets: null,
    awaySets: null,
    homeGames: null,
    awayGames: null,
    homeYellowCards: 0,
    homeRedCards: 0,
    awayYellowCards: 0,
    awayRedCards: 0,
    ...overrides,
  };
}

function match(
  homeRegistrationId: string,
  awayRegistrationId: string,
  matchResult: Record<string, unknown>,
) {
  return { homeRegistrationId, awayRegistrationId, result: matchResult };
}

interface StandingsPrismaMock {
  competition: { findFirst: jest.Mock };
  registration: { findMany: jest.Mock };
  match: { findMany: jest.Mock };
}

function buildService() {
  const prisma: StandingsPrismaMock = {
    competition: { findFirst: jest.fn() },
    registration: { findMany: jest.fn() },
    match: { findMany: jest.fn() },
  };

  return {
    service: new EventStandingsService(prisma as unknown as PrismaService),
    prisma,
  };
}

describe('EventStandingsService', () => {
  it('ordena fútbol por puntos, diferencia, goles y tarjetas', async () => {
    const { service, prisma } = buildService();
    prisma.competition.findFirst.mockResolvedValue({
      id: COMPETITION_ID,
      modality: 'teams',
      sport: { code: 'futbol', name: 'Fútbol' },
    });
    prisma.registration.findMany.mockResolvedValue([
      registration(A, 'Alfa'),
      registration(B, 'Beta'),
      registration(C, 'Gamma'),
    ]);
    prisma.match.findMany.mockResolvedValue([
      match(A, B, result(2, 1, { homeYellowCards: 1, awayYellowCards: 3 })),
      match(C, A, result(0, 0)),
      match(B, C, result(3, 2, { homeRedCards: 1 })),
    ]);

    const table = await service.get(ESTABLISHMENT_ID, COMPETITION_ID, {});

    expect(table.sportCode).toBe('futbol');
    expect(table.rows.map((row) => row.competitorName)).toEqual([
      'Alfa',
      'Beta',
      'Gamma',
    ]);
    expect(table.rows[0]).toMatchObject({
      position: 1,
      played: 2,
      won: 1,
      drawn: 1,
      lost: 0,
      points: 4,
      goalsFor: 2,
      goalsAgainst: 1,
      goalDifference: 1,
      yellowCards: 1,
      redCards: 0,
      setsFor: null,
    });
    expect(table.rows[1]).toMatchObject({
      points: 3,
      goalDifference: 0,
      redCards: 1,
    });
    expect(table.rows[2]).toMatchObject({
      points: 1,
      goalDifference: -1,
    });
  });

  it('desempata por menos tarjetas cuando puntos, diferencia y goles son iguales', async () => {
    const { service, prisma } = buildService();
    prisma.competition.findFirst.mockResolvedValue({
      id: COMPETITION_ID,
      modality: 'teams',
      sport: { code: 'futbol', name: 'Fútbol' },
    });
    prisma.registration.findMany.mockResolvedValue([
      registration(A, 'Alfa'),
      registration(B, 'Beta'),
    ]);
    prisma.match.findMany.mockResolvedValue([
      match(A, B, result(0, 0, { homeYellowCards: 1, awayYellowCards: 4 })),
    ]);

    const table = await service.get(ESTABLISHMENT_ID, COMPETITION_ID, {});

    expect(table.rows.map((row) => row.competitorName)).toEqual([
      'Alfa',
      'Beta',
    ]);
    expect(table.rows[0].yellowCards).toBe(1);
    expect(table.rows[1].yellowCards).toBe(4);
  });

  it('construye la tabla de pádel/tenis por ganados, sets y games', async () => {
    const { service, prisma } = buildService();
    prisma.competition.findFirst.mockResolvedValue({
      id: COMPETITION_ID,
      modality: 'individual',
      sport: { code: 'padel', name: 'Pádel' },
    });
    prisma.registration.findMany.mockResolvedValue([
      registration(A, 'Alfa'),
      registration(B, 'Beta'),
      registration(C, 'Gamma'),
    ]);
    prisma.match.findMany.mockResolvedValue([
      match(A, B, result(2, 0, { homeSets: 2, awaySets: 0, homeGames: 12, awayGames: 4 })),
      match(C, A, result(1, 2, { homeSets: 1, awaySets: 2, homeGames: 8, awayGames: 10 })),
      match(B, C, result(2, 1, { homeSets: 2, awaySets: 1, homeGames: 10, awayGames: 9 })),
    ]);

    const table = await service.get(ESTABLISHMENT_ID, COMPETITION_ID, {});

    expect(table.rows.map((row) => row.competitorName)).toEqual([
      'Alfa',
      'Beta',
      'Gamma',
    ]);
    expect(table.rows[0]).toMatchObject({
      position: 1,
      won: 2,
      lost: 0,
      setsFor: 4,
      setsAgainst: 1,
      setDifference: 3,
      gamesFor: 22,
      gamesAgainst: 12,
      points: null,
      goalsFor: null,
      yellowCards: null,
    });
    expect(table.rows[1]).toMatchObject({ won: 1, lost: 1, setDifference: -1 });
    expect(table.rows[2]).toMatchObject({ won: 0, lost: 2, setDifference: -2 });
  });

  it('filtra inscripciones y partidos por grupo', async () => {
    const { service, prisma } = buildService();
    prisma.competition.findFirst.mockResolvedValue({
      id: COMPETITION_ID,
      modality: 'teams',
      sport: { code: 'futbol', name: 'Fútbol' },
    });
    prisma.registration.findMany.mockResolvedValue([registration(A, 'Alfa')]);
    prisma.match.findMany.mockResolvedValue([]);

    const table = await service.get(ESTABLISHMENT_ID, COMPETITION_ID, {
      groupId: GROUP_ID,
    });

    expect(prisma.registration.findMany).toHaveBeenCalledWith({
      where: {
        competitionId: COMPETITION_ID,
        status: 'confirmed',
        groupId: GROUP_ID,
      },
      select: expect.any(Object),
    });
    expect(prisma.match.findMany).toHaveBeenCalledWith({
      where: {
        competitionId: COMPETITION_ID,
        status: 'played',
        groupId: GROUP_ID,
      },
      select: expect.any(Object),
      orderBy: { createdAt: 'asc' },
    });
    expect(table.groupId).toBe(GROUP_ID);
    expect(table.rows).toHaveLength(1);
  });

  it('filtra por fase cuando no hay groupId', async () => {
    const { service, prisma } = buildService();
    prisma.competition.findFirst.mockResolvedValue({
      id: COMPETITION_ID,
      modality: 'teams',
      sport: { code: 'futbol', name: 'Fútbol' },
    });
    prisma.registration.findMany.mockResolvedValue([]);
    prisma.match.findMany.mockResolvedValue([]);

    await service.get(ESTABLISHMENT_ID, COMPETITION_ID, { phase: 'final' });

    expect(prisma.registration.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          group: { phase: 'final' },
        }),
      }),
    );
    expect(prisma.match.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          group: { phase: 'final' },
        }),
      }),
    );
  });

  it('rechaza groupId y phase a la vez', async () => {
    const { service } = buildService();

    await expect(
      service.get(ESTABLISHMENT_ID, COMPETITION_ID, {
        groupId: GROUP_ID,
        phase: 'grupos',
      }),
    ).rejects.toMatchObject({
      code: 'AMBIGUOUS_STANDINGS_FILTER',
      status: 400,
    });
  });

  it('ignora partidos con una inscripción fuera del filtro', async () => {
    const { service, prisma } = buildService();
    prisma.competition.findFirst.mockResolvedValue({
      id: COMPETITION_ID,
      modality: 'teams',
      sport: { code: 'futbol', name: 'Fútbol' },
    });
    prisma.registration.findMany.mockResolvedValue([registration(A, 'Alfa')]);
    prisma.match.findMany.mockResolvedValue([
      match(A, 'fantasma', result(5, 0)),
    ]);

    const table = await service.get(ESTABLISHMENT_ID, COMPETITION_ID, {});

    expect(table.rows[0].played).toBe(0);
    expect(table.rows[0].goalsFor).toBe(0);
  });

  it('responde 404 si la competencia no es de la sede', async () => {
    const { service, prisma } = buildService();
    prisma.competition.findFirst.mockResolvedValue(null);

    await expect(
      service.get(ESTABLISHMENT_ID, COMPETITION_ID, {}),
    ).rejects.toMatchObject({ code: 'COMPETITION_NOT_FOUND', status: 404 });
  });
});

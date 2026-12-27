import { MatchStatus } from '@prisma/client';
import type { PrismaService } from '@/prisma/prisma.service';
import { AppError } from '@/common/errors/app-error';
import { EventMatchesService } from '@/modules/eventos/event-matches.service';
import type {
  EventVenueAccessService,
} from '@/modules/eventos/event-venue-access.service';

const ESTABLISHMENT_ID = '11111111-1111-4111-8111-111111111111';
const COMPETITION_ID = '22222222-2222-4222-8222-222222222222';
const MATCH_ID = '33333333-3333-4333-8333-333333333333';
const HOME_ID = '44444444-4444-4444-8444-444444444444';
const AWAY_ID = '55555555-5555-4555-8555-555555555555';
const GROUP_ID = '66666666-6666-4666-8666-666666666666';
const ACTOR_ID = '77777777-7777-4777-8777-777777777777';
const NOW = new Date('2026-12-02T12:00:00.000Z');

function matchRow(overrides: Record<string, unknown> = {}) {
  return {
    id: MATCH_ID,
    competitionId: COMPETITION_ID,
    groupId: null,
    homeRegistrationId: HOME_ID,
    awayRegistrationId: AWAY_ID,
    status: MatchStatus.scheduled,
    scheduledAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    result: null,
    ...overrides,
  };
}

function resultRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'result-1',
    matchId: MATCH_ID,
    homeScore: 2,
    awayScore: 1,
    homeSets: null,
    awaySets: null,
    homeGames: null,
    awayGames: null,
    homeYellowCards: 1,
    homeRedCards: 0,
    awayYellowCards: 2,
    awayRedCards: 1,
    registeredByUserId: ACTOR_ID,
    registeredAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

interface MatchesPrismaMock {
  competition: { findFirst: jest.Mock };
  competitionGroup: { findFirst: jest.Mock };
  registration: { findMany: jest.Mock };
  match: {
    create: jest.Mock;
    findMany: jest.Mock;
    findFirst: jest.Mock;
    update: jest.Mock;
  };
  matchResult: { upsert: jest.Mock };
  $transaction: jest.Mock;
  $queryRaw: jest.Mock;
}

function buildService() {
  const prisma: MatchesPrismaMock = {
    competition: { findFirst: jest.fn() },
    competitionGroup: { findFirst: jest.fn() },
    registration: { findMany: jest.fn() },
    match: {
      create: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
    },
    matchResult: { upsert: jest.fn() },
    $queryRaw: jest.fn(),
    $transaction: jest.fn(async (operations: unknown): Promise<unknown> => {
      if (typeof operations === 'function') {
        return (operations as (tx: unknown) => unknown)(prisma);
      }
      return Promise.all(operations as Promise<unknown>[]);
    }),
  };

  const venues = {
    assertManages: jest.fn(),
    assertCapability: jest.fn(),
  };

  return {
    service: new EventMatchesService(
      prisma as unknown as PrismaService,
      venues as unknown as EventVenueAccessService,
    ),
    prisma,
    venues,
  };
}

describe('EventMatchesService', () => {
  describe('create', () => {
    it('rechaza enfrentar una inscripción consigo misma', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue({
        id: COMPETITION_ID,
        modality: 'teams',
      });

      await expect(
        service.create(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, {
          homeRegistrationId: HOME_ID,
          awayRegistrationId: HOME_ID,
        }),
      ).rejects.toMatchObject({ code: 'SAME_REGISTRATION', status: 400 });
    });

    it('rechaza un grupo de otra competencia', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue({
        id: COMPETITION_ID,
        modality: 'teams',
      });
      prisma.competitionGroup.findFirst.mockResolvedValue(null);

      await expect(
        service.create(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, {
          homeRegistrationId: HOME_ID,
          awayRegistrationId: AWAY_ID,
          groupId: GROUP_ID,
        }),
      ).rejects.toMatchObject({ code: 'GROUP_NOT_FOUND', status: 404 });
    });

    it('rechaza inscripciones que no existen en la competencia', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue({
        id: COMPETITION_ID,
        modality: 'teams',
      });
      prisma.registration.findMany.mockResolvedValue([{ id: HOME_ID }]);

      await expect(
        service.create(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, {
          homeRegistrationId: HOME_ID,
          awayRegistrationId: AWAY_ID,
        }),
      ).rejects.toMatchObject({ code: 'REGISTRATION_NOT_FOUND', status: 404 });
    });

    it('exige inscripciones confirmadas', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue({
        id: COMPETITION_ID,
        modality: 'teams',
      });
      prisma.registration.findMany.mockResolvedValue([
        { id: HOME_ID, status: 'confirmed', teamId: 't1', userId: null },
        { id: AWAY_ID, status: 'pending_payment', teamId: 't2', userId: null },
      ]);

      await expect(
        service.create(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, {
          homeRegistrationId: HOME_ID,
          awayRegistrationId: AWAY_ID,
        }),
      ).rejects.toMatchObject({
        code: 'REGISTRATION_NOT_CONFIRMED',
        status: 409,
      });
    });

    it('rechaza una inscripción individual en una competencia por equipos', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue({
        id: COMPETITION_ID,
        modality: 'teams',
      });
      prisma.registration.findMany.mockResolvedValue([
        { id: HOME_ID, status: 'confirmed', teamId: null, userId: 'u1' },
        { id: AWAY_ID, status: 'confirmed', teamId: null, userId: 'u2' },
      ]);

      await expect(
        service.create(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, {
          homeRegistrationId: HOME_ID,
          awayRegistrationId: AWAY_ID,
        }),
      ).rejects.toMatchObject({
        code: 'REGISTRATION_MODALITY_MISMATCH',
        status: 409,
      });
    });

    it('programa el partido con la fecha convertida', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue({
        id: COMPETITION_ID,
        modality: 'teams',
      });
      prisma.competitionGroup.findFirst.mockResolvedValue({ id: GROUP_ID });
      prisma.registration.findMany.mockResolvedValue([
        {
          id: HOME_ID,
          status: 'confirmed',
          teamId: 't1',
          userId: null,
          groupId: GROUP_ID,
        },
        {
          id: AWAY_ID,
          status: 'confirmed',
          teamId: 't2',
          userId: null,
          groupId: GROUP_ID,
        },
      ]);
      prisma.match.create.mockResolvedValue(matchRow());

      const result = await service.create(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, {
        homeRegistrationId: HOME_ID,
        awayRegistrationId: AWAY_ID,
        groupId: GROUP_ID,
        scheduledAt: '2026-12-10T15:00:00.000Z',
      });

      expect(prisma.match.create).toHaveBeenCalledWith({
        data: {
          competitionId: COMPETITION_ID,
          groupId: GROUP_ID,
          homeRegistrationId: HOME_ID,
          awayRegistrationId: AWAY_ID,
          scheduledAt: new Date('2026-12-10T15:00:00.000Z'),
        },
        include: { result: true },
      });
      // Las inscripciones se leen con la fila bloqueada dentro de la transacción.
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
      expect(result.status).toBe(MatchStatus.scheduled);
    });

    it('rechaza participantes que no pertenecen al grupo del partido', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue({
        id: COMPETITION_ID,
        modality: 'teams',
      });
      prisma.competitionGroup.findFirst.mockResolvedValue({ id: GROUP_ID });
      prisma.registration.findMany.mockResolvedValue([
        {
          id: HOME_ID,
          status: 'confirmed',
          teamId: 't1',
          userId: null,
          groupId: 'otro-grupo',
        },
        {
          id: AWAY_ID,
          status: 'confirmed',
          teamId: 't2',
          userId: null,
          groupId: 'otro-grupo',
        },
      ]);

      await expect(
        service.create(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, {
          homeRegistrationId: HOME_ID,
          awayRegistrationId: AWAY_ID,
          groupId: GROUP_ID,
        }),
      ).rejects.toMatchObject({
        code: 'REGISTRATION_NOT_IN_GROUP',
        status: 409,
      });
      expect(prisma.match.create).not.toHaveBeenCalled();
    });
  });

  describe('list', () => {
    it('filtra y ordena por fecha con los nulos al final', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.match.findMany.mockResolvedValue([
        matchRow({
          status: MatchStatus.played,
          result: resultRow(),
        }),
      ]);

      const result = await service.list(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, {
        groupId: GROUP_ID,
        status: MatchStatus.played,
      });

      expect(prisma.match.findMany).toHaveBeenCalledWith({
        where: {
          competitionId: COMPETITION_ID,
          groupId: GROUP_ID,
          status: MatchStatus.played,
        },
        include: { result: true },
        orderBy: [
          { scheduledAt: { sort: 'asc', nulls: 'last' } },
          { createdAt: 'asc' },
        ],
      });
      expect(result[0].result?.homeScore).toBe(2);
    });
  });

  describe('registerResult', () => {
    it('responde 404 si el partido no existe', async () => {
      const { service, prisma } = buildService();
      prisma.match.findFirst.mockResolvedValue(null);

      await expect(
        service.registerResult(ESTABLISHMENT_ID, COMPETITION_ID, MATCH_ID, ACTOR_ID, {
          homeScore: 1,
          awayScore: 0,
        }),
      ).rejects.toMatchObject({ code: 'MATCH_NOT_FOUND', status: 404 });
    });

    it('rechaza un partido cancelado', async () => {
      const { service, prisma } = buildService();
      prisma.match.findFirst.mockResolvedValue({
        id: MATCH_ID,
        status: MatchStatus.cancelled,
        competition: { sport: { code: 'futbol' } },
      });

      await expect(
        service.registerResult(ESTABLISHMENT_ID, COMPETITION_ID, MATCH_ID, ACTOR_ID, {
          homeScore: 1,
          awayScore: 0,
        }),
      ).rejects.toMatchObject({ code: 'MATCH_CANCELLED', status: 409 });
    });

    it('rechaza games en fútbol', async () => {
      const { service, prisma } = buildService();
      prisma.match.findFirst.mockResolvedValue({
        id: MATCH_ID,
        status: MatchStatus.scheduled,
        competition: { sport: { code: 'futbol' } },
      });

      await expect(
        service.registerResult(ESTABLISHMENT_ID, COMPETITION_ID, MATCH_ID, ACTOR_ID, {
          homeScore: 1,
          awayScore: 0,
          homeGames: 3,
        }),
      ).rejects.toMatchObject({ code: 'UNEXPECTED_GAMES', status: 400 });
    });

    it('rechaza más de 5 sets en pádel/tenis', async () => {
      const { service, prisma } = buildService();
      prisma.match.findFirst.mockResolvedValue({
        id: MATCH_ID,
        status: MatchStatus.scheduled,
        competition: { sport: { code: 'padel' } },
      });

      await expect(
        service.registerResult(ESTABLISHMENT_ID, COMPETITION_ID, MATCH_ID, ACTOR_ID, {
          homeScore: 6,
          awayScore: 2,
        }),
      ).rejects.toMatchObject({ code: 'INVALID_SETS', status: 400 });
    });

    it('guarda goles y tarjetas en fútbol y marca el partido jugado', async () => {
      const { service, prisma } = buildService();
      prisma.match.findFirst.mockResolvedValue({
        id: MATCH_ID,
        status: MatchStatus.scheduled,
        competition: { sport: { code: 'futbol' } },
      });
      prisma.matchResult.upsert.mockResolvedValue(resultRow());
      prisma.match.update.mockResolvedValue(
        matchRow({ status: MatchStatus.played, result: resultRow() }),
      );

      const result = await service.registerResult(
        ESTABLISHMENT_ID,
        COMPETITION_ID,
        MATCH_ID,
        ACTOR_ID,
        { homeScore: 2, awayScore: 1, homeYellowCards: 1, awayRedCards: 1 },
      );

      expect(prisma.matchResult.upsert).toHaveBeenCalledWith({
        where: { matchId: MATCH_ID },
        create: {
          matchId: MATCH_ID,
          homeScore: 2,
          awayScore: 1,
          homeSets: null,
          awaySets: null,
          homeGames: null,
          awayGames: null,
          homeYellowCards: 1,
          homeRedCards: 0,
          awayYellowCards: 0,
          awayRedCards: 1,
          registeredByUserId: ACTOR_ID,
        },
        update: {
          homeScore: 2,
          awayScore: 1,
          homeSets: null,
          awaySets: null,
          homeGames: null,
          awayGames: null,
          homeYellowCards: 1,
          homeRedCards: 0,
          awayYellowCards: 0,
          awayRedCards: 1,
          registeredByUserId: ACTOR_ID,
          registeredAt: expect.any(Date),
        },
      });
      expect(prisma.match.update).toHaveBeenCalledWith({
        where: { id: MATCH_ID },
        data: { status: MatchStatus.played },
        include: { result: true },
      });
      expect(result.status).toBe(MatchStatus.played);
      expect(result.result?.homeScore).toBe(2);
    });

    it('guarda sets y games en pádel/tenis y limpia las tarjetas', async () => {
      const { service, prisma } = buildService();
      prisma.match.findFirst.mockResolvedValue({
        id: MATCH_ID,
        status: MatchStatus.scheduled,
        competition: { sport: { code: 'padel' } },
      });
      prisma.matchResult.upsert.mockResolvedValue(
        resultRow({
          homeScore: 2,
          awayScore: 0,
          homeSets: 2,
          awaySets: 0,
          homeGames: 12,
          awayGames: 4,
          homeYellowCards: 0,
          awayYellowCards: 0,
          awayRedCards: 0,
        }),
      );
      prisma.match.update.mockResolvedValue(
        matchRow({
          status: MatchStatus.played,
          result: resultRow({
            homeScore: 2,
            awayScore: 0,
            homeSets: 2,
            awaySets: 0,
            homeGames: 12,
            awayGames: 4,
            homeYellowCards: 0,
            awayYellowCards: 0,
            awayRedCards: 0,
          }),
        }),
      );

      const result = await service.registerResult(
        ESTABLISHMENT_ID,
        COMPETITION_ID,
        MATCH_ID,
        ACTOR_ID,
        { homeScore: 2, awayScore: 0, homeGames: 12, awayGames: 4 },
      );

      expect(prisma.matchResult.upsert).toHaveBeenCalledWith({
        where: { matchId: MATCH_ID },
        create: expect.objectContaining({
          homeSets: 2,
          awaySets: 0,
          homeGames: 12,
          awayGames: 4,
          homeYellowCards: 0,
          awayYellowCards: 0,
        }),
        update: expect.objectContaining({
          homeSets: 2,
          awaySets: 0,
          homeGames: 12,
          awayGames: 4,
        }),
      });
      expect(result.result?.homeGames).toBe(12);
    });
  });

  describe('gestión de la sede', () => {
    it('rechaza crear un partido sin la capacidad del plan, sin escribir nada', async () => {
      const { service, prisma, venues } = buildService();
      venues.assertManages.mockRejectedValue(
        new AppError(403, 'CAPABILITY_DENIED', 'El plan no incluye eventos.'),
      );

      await expect(
        service.create(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, {
          homeRegistrationId: HOME_ID,
          awayRegistrationId: AWAY_ID,
        }),
      ).rejects.toMatchObject({ code: 'CAPABILITY_DENIED', status: 403 });

      expect(venues.assertManages).toHaveBeenCalledWith(
        ACTOR_ID,
        ESTABLISHMENT_ID,
      );
      expect(prisma.competition.findFirst).not.toHaveBeenCalled();
      expect(prisma.match.create).not.toHaveBeenCalled();
    });

    it('rechaza registrar el resultado sin gestión, sin escribir nada', async () => {
      const { service, prisma, venues } = buildService();
      venues.assertManages.mockRejectedValue(
        new AppError(403, 'VENUE_FORBIDDEN', 'No gestionas la sede.'),
      );

      await expect(
        service.registerResult(ESTABLISHMENT_ID, COMPETITION_ID, MATCH_ID, ACTOR_ID, {
          homeScore: 2,
          awayScore: 1,
        }),
      ).rejects.toMatchObject({ code: 'VENUE_FORBIDDEN', status: 403 });

      expect(prisma.match.findFirst).not.toHaveBeenCalled();
      expect(prisma.matchResult.upsert).not.toHaveBeenCalled();
      expect(prisma.match.update).not.toHaveBeenCalled();
    });

    it('registra el resultado con gestión de la sede y el plan contratado', async () => {
      const { service, prisma, venues } = buildService();
      prisma.match.findFirst.mockResolvedValue({
        id: MATCH_ID,
        status: MatchStatus.scheduled,
        competition: { sport: { code: 'futbol' } },
      });
      prisma.matchResult.upsert.mockResolvedValue(resultRow());
      prisma.match.update.mockResolvedValue(
        matchRow({ status: MatchStatus.played, result: resultRow() }),
      );

      const result = await service.registerResult(
        ESTABLISHMENT_ID,
        COMPETITION_ID,
        MATCH_ID,
        ACTOR_ID,
        { homeScore: 2, awayScore: 1 },
      );

      expect(venues.assertManages).toHaveBeenCalledWith(
        ACTOR_ID,
        ESTABLISHMENT_ID,
      );
      expect(result.status).toBe(MatchStatus.played);
    });
  });
});

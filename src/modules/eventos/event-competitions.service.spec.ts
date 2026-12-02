import { CompetitionModality, CompetitionStatus, Prisma } from '@prisma/client';
import type { PrismaService } from '@/prisma/prisma.service';
import { EventCompetitionsService } from './event-competitions.service';

const ESTABLISHMENT_ID = '11111111-1111-4111-8111-111111111111';
const COMPETITION_ID = '22222222-2222-4222-8222-222222222222';
const SPORT_ID = '33333333-3333-4333-8333-333333333333';
const GROUP_ID = '44444444-4444-4444-8444-444444444444';
const TEAM_ID = '55555555-5555-4555-8555-555555555555';
const REGISTRATION_ID = '66666666-6666-4666-8666-666666666666';

const NOW = new Date('2026-12-02T12:00:00.000Z');

function sport() {
  return { id: SPORT_ID, code: 'futbol', name: 'Fútbol' };
}

function competition(overrides: Record<string, unknown> = {}) {
  return {
    id: COMPETITION_ID,
    establishmentId: ESTABLISHMENT_ID,
    sportId: SPORT_ID,
    name: 'Copa 2027',
    modality: CompetitionModality.teams,
    status: CompetitionStatus.draft,
    registrationFeeMinor: 50000n,
    currency: 'COP',
    tiebreakCriteria: ['puntos'],
    matchDurationMinutes: 90,
    phases: ['grupos'],
    prize: null,
    rules: null,
    registrationClosesAt: null,
    startsAt: null,
    endsAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    sport: sport(),
    ...overrides,
  };
}

interface CompetitionsPrismaMock {
  sport: { findUnique: jest.Mock };
  competition: {
    create: jest.Mock;
    findMany: jest.Mock;
    findFirst: jest.Mock;
    update: jest.Mock;
  };
  competitionGroup: {
    create: jest.Mock;
    findMany: jest.Mock;
    findFirst: jest.Mock;
    findUniqueOrThrow: jest.Mock;
  };
  team: { findMany: jest.Mock; updateMany: jest.Mock };
  registration: { findMany: jest.Mock; updateMany: jest.Mock };
  $transaction: jest.Mock;
}

function buildService() {
  const prisma: CompetitionsPrismaMock = {
    sport: { findUnique: jest.fn() },
    competition: {
      create: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
    },
    competitionGroup: {
      create: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
      findUniqueOrThrow: jest.fn(),
    },
    team: { findMany: jest.fn(), updateMany: jest.fn() },
    registration: { findMany: jest.fn(), updateMany: jest.fn() },
    $transaction: jest.fn(async (operations: unknown): Promise<unknown> => {
      if (typeof operations === 'function') {
        return (operations as (tx: unknown) => unknown)(prisma);
      }
      return Promise.all(operations as Promise<unknown>[]);
    }),
  };

  return {
    service: new EventCompetitionsService(prisma as unknown as PrismaService),
    prisma,
  };
}

function uniqueViolation() {
  return new Prisma.PrismaClientKnownRequestError('unique', {
    code: 'P2002',
    clientVersion: '6.19.3',
  });
}

describe('EventCompetitionsService', () => {
  describe('create', () => {
    it('valida el deporte, guarda el costo en BigInt y aplica defaults', async () => {
      const { service, prisma } = buildService();
      prisma.sport.findUnique.mockResolvedValue({ id: SPORT_ID });
      prisma.competition.create.mockResolvedValue(competition());

      const result = await service.create(ESTABLISHMENT_ID, {
        name: 'Copa 2027',
        sportId: SPORT_ID,
        modality: CompetitionModality.teams,
        registrationFeeMinor: 50000,
      });

      expect(prisma.competition.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          establishmentId: ESTABLISHMENT_ID,
          sportId: SPORT_ID,
          registrationFeeMinor: 50000n,
          currency: 'COP',
          tiebreakCriteria: [],
          phases: [],
        }),
        include: { sport: true },
      });
      expect(result.registrationFeeMinor).toBe('50000');
      expect(result.sport).toEqual(sport());
    });

    it('responde 404 cuando el deporte no existe', async () => {
      const { service, prisma } = buildService();
      prisma.sport.findUnique.mockResolvedValue(null);

      await expect(
        service.create(ESTABLISHMENT_ID, {
          name: 'Copa',
          sportId: SPORT_ID,
          modality: CompetitionModality.teams,
        }),
      ).rejects.toMatchObject({ code: 'SPORT_NOT_FOUND', status: 404 });
      expect(prisma.competition.create).not.toHaveBeenCalled();
    });

    it('rechaza una fecha de fin anterior al inicio', async () => {
      const { service, prisma } = buildService();
      prisma.sport.findUnique.mockResolvedValue({ id: SPORT_ID });

      await expect(
        service.create(ESTABLISHMENT_ID, {
          name: 'Copa',
          sportId: SPORT_ID,
          modality: CompetitionModality.teams,
          startsAt: '2027-03-10T10:00:00.000Z',
          endsAt: '2027-03-01T10:00:00.000Z',
        }),
      ).rejects.toMatchObject({
        code: 'INVALID_COMPETITION_DATES',
        status: 400,
      });
    });

    it('rechaza un cierre de inscripción posterior al inicio', async () => {
      const { service, prisma } = buildService();
      prisma.sport.findUnique.mockResolvedValue({ id: SPORT_ID });

      await expect(
        service.create(ESTABLISHMENT_ID, {
          name: 'Copa',
          sportId: SPORT_ID,
          modality: CompetitionModality.teams,
          startsAt: '2027-03-01T10:00:00.000Z',
          registrationClosesAt: '2027-03-02T10:00:00.000Z',
        }),
      ).rejects.toMatchObject({
        code: 'INVALID_REGISTRATION_DEADLINE',
        status: 400,
      });
    });

    it('traduce el nombre repetido a 409', async () => {
      const { service, prisma } = buildService();
      prisma.sport.findUnique.mockResolvedValue({ id: SPORT_ID });
      prisma.competition.create.mockRejectedValue(uniqueViolation());

      await expect(
        service.create(ESTABLISHMENT_ID, {
          name: 'Copa',
          sportId: SPORT_ID,
          modality: CompetitionModality.teams,
        }),
      ).rejects.toMatchObject({ code: 'COMPETITION_NAME_TAKEN', status: 409 });
    });

    it('propaga errores que no son de unicidad', async () => {
      const { service, prisma } = buildService();
      prisma.sport.findUnique.mockResolvedValue({ id: SPORT_ID });
      prisma.competition.create.mockRejectedValue(new Error('db down'));

      await expect(
        service.create(ESTABLISHMENT_ID, {
          name: 'Copa',
          sportId: SPORT_ID,
          modality: CompetitionModality.teams,
        }),
      ).rejects.toThrow('db down');
    });
  });

  describe('list', () => {
    it('filtra por sede, estado y código de deporte', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findMany.mockResolvedValue([competition()]);

      const result = await service.list(ESTABLISHMENT_ID, {
        status: CompetitionStatus.published,
        sportCode: 'futbol',
      });

      expect(prisma.competition.findMany).toHaveBeenCalledWith({
        where: {
          establishmentId: ESTABLISHMENT_ID,
          status: CompetitionStatus.published,
          sport: { code: 'futbol' },
        },
        include: { sport: true },
        orderBy: { createdAt: 'desc' },
      });
      expect(result).toHaveLength(1);
    });
  });

  describe('get', () => {
    it('devuelve el detalle con conteos', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue({
        ...competition(),
        _count: { teams: 4, registrations: 4, matches: 6 },
      });

      const result = await service.get(ESTABLISHMENT_ID, COMPETITION_ID);

      expect(result.teamsCount).toBe(4);
      expect(result.registrationsCount).toBe(4);
      expect(result.matchesCount).toBe(6);
    });

    it('oculta una competencia de otra sede con 404', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue(null);

      await expect(
        service.get(ESTABLISHMENT_ID, COMPETITION_ID),
      ).rejects.toMatchObject({ code: 'COMPETITION_NOT_FOUND', status: 404 });
    });
  });

  describe('update', () => {
    it('solo escribe los campos enviados y valida las fechas contra lo guardado', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue({
        startsAt: new Date('2027-04-01T10:00:00.000Z'),
        endsAt: new Date('2027-04-10T10:00:00.000Z'),
        registrationClosesAt: null,
      });
      prisma.competition.update.mockResolvedValue(
        competition({ name: 'Copa renombrada' }),
      );

      const result = await service.update(ESTABLISHMENT_ID, COMPETITION_ID, {
        name: 'Copa renombrada',
      });

      expect(prisma.competition.update).toHaveBeenCalledWith({
        where: { id: COMPETITION_ID },
        data: { name: 'Copa renombrada' },
        include: { sport: true },
      });
      expect(result.name).toBe('Copa renombrada');
    });

    it('valida el deporte cuando se cambia', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue({
        startsAt: null,
        endsAt: null,
        registrationClosesAt: null,
      });
      prisma.sport.findUnique.mockResolvedValue(null);

      await expect(
        service.update(ESTABLISHMENT_ID, COMPETITION_ID, { sportId: SPORT_ID }),
      ).rejects.toMatchObject({ code: 'SPORT_NOT_FOUND' });
      expect(prisma.competition.update).not.toHaveBeenCalled();
    });
  });

  describe('grupos', () => {
    it('crea un grupo con fase por defecto y conteos', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.competitionGroup.create.mockResolvedValue({
        id: GROUP_ID,
        competitionId: COMPETITION_ID,
        name: 'Grupo A',
        phase: 'grupos',
        createdAt: NOW,
        _count: { teams: 0, registrations: 0 },
      });

      const result = await service.createGroup(
        ESTABLISHMENT_ID,
        COMPETITION_ID,
        { name: 'Grupo A' },
      );

      expect(prisma.competitionGroup.create).toHaveBeenCalledWith({
        data: { competitionId: COMPETITION_ID, name: 'Grupo A', phase: 'grupos' },
        include: { _count: { select: { teams: true, registrations: true } } },
      });
      expect(result.phase).toBe('grupos');
    });

    it('traduce el grupo repetido a 409', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.competitionGroup.create.mockRejectedValue(uniqueViolation());

      await expect(
        service.createGroup(ESTABLISHMENT_ID, COMPETITION_ID, { name: 'A' }),
      ).rejects.toMatchObject({ code: 'GROUP_ALREADY_EXISTS', status: 409 });
    });

    it('lista los grupos por fase cuando se pide', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.competitionGroup.findMany.mockResolvedValue([]);

      await service.listGroups(ESTABLISHMENT_ID, COMPETITION_ID, 'final');

      expect(prisma.competitionGroup.findMany).toHaveBeenCalledWith({
        where: { competitionId: COMPETITION_ID, phase: 'final' },
        include: { _count: { select: { teams: true, registrations: true } } },
        orderBy: [{ phase: 'asc' }, { name: 'asc' }],
      });
    });
  });

  describe('assignGroup', () => {
    it('rechaza una asignación vacía', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.competitionGroup.findFirst.mockResolvedValue({ id: GROUP_ID });

      await expect(
        service.assignGroup(ESTABLISHMENT_ID, COMPETITION_ID, GROUP_ID, {}),
      ).rejects.toMatchObject({ code: 'EMPTY_ASSIGNMENT', status: 400 });
    });

    it('mueve equipos, su inscripción y las inscripciones individuales', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.competitionGroup.findFirst.mockResolvedValue({ id: GROUP_ID });
      prisma.team.findMany.mockResolvedValue([{ id: TEAM_ID }]);
      prisma.registration.findMany.mockResolvedValue([{ id: REGISTRATION_ID }]);
      prisma.competitionGroup.findUniqueOrThrow.mockResolvedValue({
        id: GROUP_ID,
        competitionId: COMPETITION_ID,
        name: 'Grupo A',
        phase: 'grupos',
        createdAt: NOW,
        _count: { teams: 1, registrations: 1 },
      });

      await service.assignGroup(ESTABLISHMENT_ID, COMPETITION_ID, GROUP_ID, {
        teamIds: [TEAM_ID],
        registrationIds: [REGISTRATION_ID],
      });

      expect(prisma.team.updateMany).toHaveBeenCalledWith({
        where: { id: { in: [TEAM_ID] }, competitionId: COMPETITION_ID },
        data: { groupId: GROUP_ID },
      });
      expect(prisma.registration.updateMany).toHaveBeenCalledTimes(2);
      expect(prisma.registration.updateMany).toHaveBeenNthCalledWith(1, {
        where: { teamId: { in: [TEAM_ID] }, competitionId: COMPETITION_ID },
        data: { groupId: GROUP_ID },
      });
      expect(prisma.registration.updateMany).toHaveBeenNthCalledWith(2, {
        where: { id: { in: [REGISTRATION_ID] }, competitionId: COMPETITION_ID },
        data: { groupId: GROUP_ID },
      });
    });

    it('falla si un equipo no pertenece a la competencia', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.competitionGroup.findFirst.mockResolvedValue({ id: GROUP_ID });
      prisma.team.findMany.mockResolvedValue([]);

      await expect(
        service.assignGroup(ESTABLISHMENT_ID, COMPETITION_ID, GROUP_ID, {
          teamIds: [TEAM_ID],
        }),
      ).rejects.toMatchObject({ code: 'TEAM_NOT_FOUND', status: 404 });
      expect(prisma.team.updateMany).not.toHaveBeenCalled();
    });

    it('falla si una inscripción no pertenece a la competencia', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.competitionGroup.findFirst.mockResolvedValue({ id: GROUP_ID });
      prisma.registration.findMany.mockResolvedValue([]);

      await expect(
        service.assignGroup(ESTABLISHMENT_ID, COMPETITION_ID, GROUP_ID, {
          registrationIds: [REGISTRATION_ID],
        }),
      ).rejects.toMatchObject({ code: 'REGISTRATION_NOT_FOUND', status: 404 });
    });
  });

  describe('published', () => {
    it('lista solo competencias visibles para jugadores', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findMany.mockResolvedValue([competition()]);

      await service.listPublished({
        establishmentId: ESTABLISHMENT_ID,
        sportCode: 'futbol',
      });

      expect(prisma.competition.findMany).toHaveBeenCalledWith({
        where: {
          establishmentId: ESTABLISHMENT_ID,
          status: { in: ['published', 'in_progress', 'finished'] },
          sport: { code: 'futbol' },
        },
        include: { sport: true },
        orderBy: [
          { startsAt: { sort: 'asc', nulls: 'last' } },
          { createdAt: 'asc' },
        ],
      });
    });

    it('oculta una competencia en borrador con 404', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue(null);

      await expect(
        service.getPublished(COMPETITION_ID),
      ).rejects.toMatchObject({ code: 'COMPETITION_NOT_FOUND' });
    });
  });
});

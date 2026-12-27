import {
  CompetitionModality,
  CompetitionStatus,
  CompetitionVisibility,
  Prisma,
} from '@prisma/client';
import type { PrismaService } from '@/prisma/prisma.service';
import { AppError } from '@/common/errors/app-error';
import {
  EventCompetitionCatalogService,
} from '@/modules/eventos/event-competition-catalog.service';
import {
  EventCompetitionGroupsService,
} from '@/modules/eventos/event-competition-groups.service';
import {
  EventCompetitionVenuesService,
} from '@/modules/eventos/event-competition-venues.service';
import {
  EventCompetitionsService,
} from '@/modules/eventos/event-competitions.service';
import type {
  EventVenueAccessService,
} from '@/modules/eventos/event-venue-access.service';
import { COMPETITION_NAME, COMPETITION_SHORT_NAME, CURRENCY, GROUP_A_NAME, GROUP_B_NAME, NORTH_VENUE_NAME, NORTH_VENUE_SLUG, PLAYER_DISPLAY_NAME, RENAMED_COMPETITION_NAME, SPORT_NAME, TEAM_NAME, UUID_1111, UUID_2222, UUID_3333, UUID_4444, UUID_5555, UUID_6666, UUID_9999, UUID_AAAA, UUID_BBBB, VENUE_NAME, VENUE_SLUG } from './mocks/event-fixtures';


const ESTABLISHMENT_ID = UUID_1111;
const COMPETITION_ID = UUID_2222;
const SPORT_ID = UUID_3333;
const GROUP_ID = UUID_4444;
const TEAM_ID = UUID_5555;
const REGISTRATION_ID = UUID_6666;

const NOW = new Date('2026-12-02T12:00:00.000Z');
const ACTOR_ID = UUID_9999;
const VENUE_ID = UUID_AAAA;

function sport() {
  return { id: SPORT_ID, code: 'futbol', name: SPORT_NAME };
}

function competition(overrides: Record<string, unknown> = {}) {
  return {
    id: COMPETITION_ID,
    establishmentId: ESTABLISHMENT_ID,
    sportId: SPORT_ID,
    name: COMPETITION_NAME,
    modality: CompetitionModality.teams,
    status: CompetitionStatus.draft,
    visibility: CompetitionVisibility.public,
    registrationFeeMinor: 50000n,
    currency: CURRENCY,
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
    venues: [
      {
        establishmentId: ESTABLISHMENT_ID,
        isPrimary: true,
        establishment: { name: VENUE_NAME, slug: VENUE_SLUG },
      },
    ],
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
    update: jest.Mock;
    delete: jest.Mock;
  };
  team: { findMany: jest.Mock; updateMany: jest.Mock };
  registration: { findMany: jest.Mock; updateMany: jest.Mock };
  establishment: { findMany: jest.Mock };
  matchSchedule: { count: jest.Mock };
  competitionVenue: { deleteMany: jest.Mock; createMany: jest.Mock };
  $transaction: jest.Mock;
  $queryRaw: jest.Mock;
  $executeRaw: jest.Mock;
}

function groupRow(overrides: Record<string, unknown> = {}) {
  return {
    id: GROUP_ID,
    competitionId: COMPETITION_ID,
    name: GROUP_A_NAME,
    phase: 'grupos',
    createdAt: NOW,
    teams: [],
    registrations: [],
    matches: [],
    ...overrides,
  };
}

const COMPETITION_INCLUDE_EXPECTED = {
  sport: true,
  venues: {
    select: {
      establishmentId: true,
      isPrimary: true,
      establishment: { select: { name: true, slug: true } },
    },
  },
};

const COMPETITION_SCOPE_EXPECTED = {
  OR: [
    { establishmentId: ESTABLISHMENT_ID },
    { venues: { some: { establishmentId: ESTABLISHMENT_ID } } },
  ],
};

const GROUP_INCLUDE_EXPECTED = {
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
};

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
      update: jest.fn(),
      delete: jest.fn(),
    },
    team: { findMany: jest.fn(), updateMany: jest.fn() },
    registration: { findMany: jest.fn(), updateMany: jest.fn() },
    establishment: { findMany: jest.fn() },
    matchSchedule: { count: jest.fn() },
    competitionVenue: { deleteMany: jest.fn(), createMany: jest.fn() },
    // Bloqueos `SELECT … FOR UPDATE` de grupos y participantes: en unitario la
    // transacción es el propio mock y el bloqueo no cambia el resultado.
    $queryRaw: jest.fn(async () => []),
    $executeRaw: jest.fn(),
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
    manages: jest.fn(),
  };

  const prismaService = prisma as unknown as PrismaService;
  const venueAccess = venues as unknown as EventVenueAccessService;

  return {
    service: new EventCompetitionsService(
      prismaService,
      venueAccess,
      new EventCompetitionVenuesService(prismaService, venueAccess),
    ),
    groups: new EventCompetitionGroupsService(prismaService, venueAccess),
    catalog: new EventCompetitionCatalogService(prismaService),
    prisma,
    venues,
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

      const result = await service.create(ACTOR_ID, ESTABLISHMENT_ID, {
        name: COMPETITION_NAME,
        sportId: SPORT_ID,
        modality: CompetitionModality.teams,
        registrationFeeMinor: 50000,
      });

      expect(prisma.competition.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          establishmentId: ESTABLISHMENT_ID,
          sportId: SPORT_ID,
          registrationFeeMinor: 50000n,
          currency: CURRENCY,
          tiebreakCriteria: [],
          phases: [],
        }),
        include: COMPETITION_INCLUDE_EXPECTED,
      });
      expect(result.registrationFeeMinor).toBe('50000');
      expect(result.sport).toEqual(sport());
      expect(result.visibility).toBe(CompetitionVisibility.public);
      expect(result.venues).toEqual([
        {
          establishmentId: ESTABLISHMENT_ID,
          name: VENUE_NAME,
          slug: VENUE_SLUG,
          isPrimary: true,
        },
      ]);
    });

    it('responde 404 cuando el deporte no existe', async () => {
      const { service, prisma } = buildService();
      prisma.sport.findUnique.mockResolvedValue(null);

      await expect(
        service.create(ACTOR_ID, ESTABLISHMENT_ID, {
          name: COMPETITION_SHORT_NAME,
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
        service.create(ACTOR_ID, ESTABLISHMENT_ID, {
          name: COMPETITION_SHORT_NAME,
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
        service.create(ACTOR_ID, ESTABLISHMENT_ID, {
          name: COMPETITION_SHORT_NAME,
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
        service.create(ACTOR_ID, ESTABLISHMENT_ID, {
          name: COMPETITION_SHORT_NAME,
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
        service.create(ACTOR_ID, ESTABLISHMENT_ID, {
          name: COMPETITION_SHORT_NAME,
          sportId: SPORT_ID,
          modality: CompetitionModality.teams,
        }),
      ).rejects.toThrow('db down');
    });

    it('crea una competencia multisede validando la gestión de cada sede', async () => {
      const { service, prisma, venues } = buildService();
      prisma.sport.findUnique.mockResolvedValue({ id: SPORT_ID });
      prisma.establishment.findMany.mockResolvedValue([{ id: VENUE_ID }]);
      prisma.competition.create.mockResolvedValue(
        competition({
          venues: [
            {
              establishmentId: ESTABLISHMENT_ID,
              isPrimary: true,
              establishment: { name: VENUE_NAME, slug: VENUE_SLUG },
            },
            {
              establishmentId: VENUE_ID,
              isPrimary: false,
              establishment: { name: NORTH_VENUE_NAME, slug: NORTH_VENUE_SLUG },
            },
          ],
        }),
      );

      const result = await service.create(ACTOR_ID, ESTABLISHMENT_ID, {
        name: COMPETITION_NAME,
        sportId: SPORT_ID,
        modality: CompetitionModality.teams,
        venueEstablishmentIds: [VENUE_ID],
      });

      expect(prisma.establishment.findMany).toHaveBeenCalledWith({
        where: { id: { in: [VENUE_ID] }, status: 'active' },
        select: { id: true },
      });
      expect(venues.assertManages).toHaveBeenCalledWith(ACTOR_ID, VENUE_ID);
      expect(prisma.competition.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          venues: {
            create: [
              { establishmentId: ESTABLISHMENT_ID, isPrimary: true },
              { establishmentId: VENUE_ID, isPrimary: false },
            ],
          },
        }),
        include: COMPETITION_INCLUDE_EXPECTED,
      });
      expect(result.venues).toHaveLength(2);
    });

    it('rechaza una sede inexistente o inactiva sin crear la competencia', async () => {
      const { service, prisma } = buildService();
      prisma.sport.findUnique.mockResolvedValue({ id: SPORT_ID });
      prisma.establishment.findMany.mockResolvedValue([]);

      await expect(
        service.create(ACTOR_ID, ESTABLISHMENT_ID, {
          name: COMPETITION_SHORT_NAME,
          sportId: SPORT_ID,
          modality: CompetitionModality.teams,
          venueEstablishmentIds: [VENUE_ID],
        }),
      ).rejects.toMatchObject({ code: 'VENUE_NOT_FOUND', status: 404 });
      expect(prisma.competition.create).not.toHaveBeenCalled();
    });

    it('rechaza una sede que el actor no gestiona y no consulta sus canchas', async () => {
      const { service, prisma, venues } = buildService();
      prisma.sport.findUnique.mockResolvedValue({ id: SPORT_ID });
      prisma.establishment.findMany.mockResolvedValue([{ id: VENUE_ID }]);
      venues.assertManages.mockRejectedValue(
        Object.assign(new Error('forbidden'), { code: 'VENUE_FORBIDDEN' }),
      );

      await expect(
        service.create(ACTOR_ID, ESTABLISHMENT_ID, {
          name: COMPETITION_SHORT_NAME,
          sportId: SPORT_ID,
          modality: CompetitionModality.teams,
          venueEstablishmentIds: [VENUE_ID],
        }),
      ).rejects.toMatchObject({ code: 'VENUE_FORBIDDEN' });
      expect(prisma.competition.create).not.toHaveBeenCalled();
    });
  });

  describe('list', () => {
    it('filtra por sede, estado y código de deporte', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findMany.mockResolvedValue([competition()]);

      const result = await service.list(ACTOR_ID, ESTABLISHMENT_ID, {
        status: CompetitionStatus.published,
        sportCode: 'futbol',
      });

      expect(prisma.competition.findMany).toHaveBeenCalledWith({
        where: {
          ...COMPETITION_SCOPE_EXPECTED,
          status: CompetitionStatus.published,
          sport: { code: 'futbol' },
        },
        include: COMPETITION_INCLUDE_EXPECTED,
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

      const result = await service.get(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID);

      expect(result.teamsCount).toBe(4);
      expect(result.registrationsCount).toBe(4);
      expect(result.matchesCount).toBe(6);
    });

    it('oculta una competencia de otra sede con 404', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue(null);

      await expect(
        service.get(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID),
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
        competition({ name: RENAMED_COMPETITION_NAME }),
      );

      const result = await service.update(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, {
        name: RENAMED_COMPETITION_NAME,
      });

      expect(prisma.competition.update).toHaveBeenCalledWith({
        where: { id: COMPETITION_ID },
        data: { name: RENAMED_COMPETITION_NAME },
        include: COMPETITION_INCLUDE_EXPECTED,
      });
      expect(result.name).toBe(RENAMED_COMPETITION_NAME);
    });

    it('rechaza un costo de inscripción nulo con 400 antes de BigInt', async () => {
      // `@IsOptional` (también el que inyecta `PartialType` en el `PATCH`) deja
      // pasar `null`: sin este corte `BigInt(null)` reventaba con 500.
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue({
        establishmentId: ESTABLISHMENT_ID,
        startsAt: null,
        endsAt: null,
        registrationClosesAt: null,
        venues: [],
      });

      await expect(
        service.update(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, {
          registrationFeeMinor: null,
        } as unknown as { registrationFeeMinor?: number }),
      ).rejects.toMatchObject({ code: 'INVALID_REGISTRATION_FEE', status: 400 });

      expect(prisma.competition.update).not.toHaveBeenCalled();
    });

    it('conserva el costo omitido y acepta 0 al editar', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue({
        establishmentId: ESTABLISHMENT_ID,
        startsAt: null,
        endsAt: null,
        registrationClosesAt: null,
        venues: [],
      });
      prisma.competition.update.mockResolvedValue(
        competition({ registrationFeeMinor: 0n }),
      );

      const result = await service.update(
        ACTOR_ID,
        ESTABLISHMENT_ID,
        COMPETITION_ID,
        { registrationFeeMinor: 0 },
      );

      expect(prisma.competition.update).toHaveBeenCalledWith({
        where: { id: COMPETITION_ID },
        data: { registrationFeeMinor: 0n },
        include: COMPETITION_INCLUDE_EXPECTED,
      });
      expect(result.registrationFeeMinor).toBe('0');

      prisma.competition.update.mockClear();

      // Omitido sigue siendo «no tocar»: no se escribe el costo.
      await service.update(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, {});

      expect(prisma.competition.update).toHaveBeenCalledWith({
        where: { id: COMPETITION_ID },
        data: {},
        include: COMPETITION_INCLUDE_EXPECTED,
      });
    });

    it('valida las fechas contra la competencia releída dentro del candado', async () => {
      const { service, prisma } = buildService();
      // Lectura previa al candado: la competencia todavía no tenía fin.
      prisma.competition.findFirst
        .mockResolvedValueOnce({
          establishmentId: ESTABLISHMENT_ID,
          startsAt: null,
          endsAt: null,
          registrationClosesAt: null,
          venues: [],
        })
        // Dentro del candado: otra edición ya fijó un fin anterior al inicio
        // que envía esta petición, así que la ventana quedaría invertida.
        .mockResolvedValueOnce({
          establishmentId: ESTABLISHMENT_ID,
          startsAt: new Date('2027-06-01T10:00:00.000Z'),
          endsAt: new Date('2027-06-10T10:00:00.000Z'),
          registrationClosesAt: null,
          venues: [],
        });

      await expect(
        service.update(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, {
          startsAt: '2027-06-20T10:00:00.000Z',
        }),
      ).rejects.toMatchObject({
        code: 'INVALID_COMPETITION_DATES',
        status: 400,
      });

      // El candado se toma antes de releer la competencia y no se escribe nada.
      expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
      expect(prisma.competition.findFirst).toHaveBeenCalledTimes(2);
      expect(prisma.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
        prisma.competition.findFirst.mock.invocationCallOrder[1],
      );
      expect(prisma.competition.update).not.toHaveBeenCalled();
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
        service.update(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, { sportId: SPORT_ID }),
      ).rejects.toMatchObject({ code: 'SPORT_NOT_FOUND' });
      expect(prisma.competition.update).not.toHaveBeenCalled();
    });

    it('cambia la visibilidad a privada sin tocar las sedes', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue({
        establishmentId: ESTABLISHMENT_ID,
        startsAt: null,
        endsAt: null,
        registrationClosesAt: null,
        venues: [{ establishmentId: ESTABLISHMENT_ID, isPrimary: true }],
      });
      prisma.competition.update.mockResolvedValue(
        competition({ visibility: CompetitionVisibility.private }),
      );

      const result = await service.update(
        ACTOR_ID,
        ESTABLISHMENT_ID,
        COMPETITION_ID,
        { visibility: CompetitionVisibility.private },
      );

      expect(prisma.competition.update).toHaveBeenCalledWith({
        where: { id: COMPETITION_ID },
        data: { visibility: CompetitionVisibility.private },
        include: COMPETITION_INCLUDE_EXPECTED,
      });
      // El PATCH sin sedes también pasa por el candado: la ventana de fechas
      // se valida contra la fila bloqueada, no contra la lectura previa.
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
      expect(result.visibility).toBe(CompetitionVisibility.private);
    });

    it('agrega una sede validando su gestión y quita otra sin partidos', async () => {
      const { service, prisma, venues } = buildService();
      prisma.competition.findFirst.mockResolvedValue({
        establishmentId: ESTABLISHMENT_ID,
        startsAt: null,
        endsAt: null,
        registrationClosesAt: null,
        venues: [
          { establishmentId: ESTABLISHMENT_ID, isPrimary: true },
          { establishmentId: VENUE_ID, isPrimary: false },
        ],
      });
      prisma.establishment.findMany.mockResolvedValue([
        { id: UUID_BBBB },
      ]);
      prisma.matchSchedule.count.mockResolvedValue(0);
      prisma.competition.update.mockResolvedValue(competition());

      await service.update(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, {
        venueEstablishmentIds: [UUID_BBBB],
      });

      expect(venues.assertManages).toHaveBeenCalledWith(
        ACTOR_ID,
        UUID_BBBB,
      );
      expect(venues.assertManages).toHaveBeenCalledWith(ACTOR_ID, VENUE_ID);
      // La edición de sedes corre bajo el candado de la competencia, el mismo
      // que toma el alta de bloques del calendario.
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
      // El conteo de bloques se limita a la competencia editada: los bloques
      // de otra competencia en esa sede no impiden quitarla.
      expect(prisma.matchSchedule.count).toHaveBeenCalledWith({
        where: {
          establishmentId: { in: [VENUE_ID] },
          match: { competitionId: COMPETITION_ID },
        },
      });
      // Solo se borra la sede participante pedida, dentro de esta competencia.
      expect(prisma.competitionVenue.deleteMany).toHaveBeenCalledWith({
        where: {
          competitionId: COMPETITION_ID,
          establishmentId: { in: [VENUE_ID] },
          isPrimary: false,
        },
      });
      expect(prisma.competitionVenue.createMany).toHaveBeenCalledWith({
        data: [
          {
            competitionId: COMPETITION_ID,
            establishmentId: UUID_BBBB,
          },
        ],
      });
      expect(prisma.competition.update).toHaveBeenCalledWith({
        where: { id: COMPETITION_ID },
        data: {},
        include: COMPETITION_INCLUDE_EXPECTED,
      });
    });

    it('no quita una sede que ya tiene partidos programados', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue({
        establishmentId: ESTABLISHMENT_ID,
        startsAt: null,
        endsAt: null,
        registrationClosesAt: null,
        venues: [
          { establishmentId: ESTABLISHMENT_ID, isPrimary: true },
          { establishmentId: VENUE_ID, isPrimary: false },
        ],
      });
      prisma.matchSchedule.count.mockResolvedValue(1);

      await expect(
        service.update(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, {
          venueEstablishmentIds: [],
        }),
      ).rejects.toMatchObject({ code: 'VENUE_HAS_SCHEDULE', status: 409 });
      expect(prisma.competitionVenue.deleteMany).not.toHaveBeenCalled();
      expect(prisma.competition.update).not.toHaveBeenCalled();
    });
  });

  describe('grupos', () => {
    it('rechaza nombre o fase nulos en el alta', async () => {
      // `@IsOptional` deja pasar `null`: sin esta validación la escritura
      // llegaba a Prisma con una columna obligatoria en nulo (500).
      const { prisma, groups } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });

      await expect(
        groups.createGroup(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, {
          name: null,
        } as unknown as { name: string }),
      ).rejects.toMatchObject({ code: 'INVALID_GROUP_NAME', status: 400 });

      await expect(
        groups.createGroup(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, {
          name: GROUP_A_NAME,
          phase: null,
        } as unknown as { name: string }),
      ).rejects.toMatchObject({ code: 'INVALID_GROUP_PHASE', status: 400 });

      expect(prisma.competitionGroup.create).not.toHaveBeenCalled();
    });

    it('rechaza nombre o fase nulos en la edición', async () => {
      const { prisma, groups } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });

      await expect(
        groups.updateGroup(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, GROUP_ID, {
          name: null,
        } as unknown as { name?: string }),
      ).rejects.toMatchObject({ code: 'INVALID_GROUP_NAME', status: 400 });

      await expect(
        groups.updateGroup(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, GROUP_ID, {
          phase: null,
        } as unknown as { phase?: string }),
      ).rejects.toMatchObject({ code: 'INVALID_GROUP_PHASE', status: 400 });

      expect(prisma.competitionGroup.update).not.toHaveBeenCalled();
    });

    it('crea un grupo con fase por defecto y conteos', async () => {
      const { prisma, groups } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.competitionGroup.create.mockResolvedValue(groupRow());

      const result = await groups.createGroup(
        ACTOR_ID,
        ESTABLISHMENT_ID,
        COMPETITION_ID,
        { name: GROUP_A_NAME },
      );

      expect(prisma.competitionGroup.create).toHaveBeenCalledWith({
        data: { competitionId: COMPETITION_ID, name: GROUP_A_NAME, phase: 'grupos' },
        include: GROUP_INCLUDE_EXPECTED,
      });
      expect(result.phase).toBe('grupos');
      expect(result.phaseStatus).toBe('pending');
    });

    it('traduce el grupo repetido a 409', async () => {
      const { prisma, groups } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.competitionGroup.create.mockRejectedValue(uniqueViolation());

      await expect(
        groups.createGroup(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, { name: 'A' }),
      ).rejects.toMatchObject({ code: 'GROUP_ALREADY_EXISTS', status: 409 });
    });

    it('lista los grupos por fase cuando se pide', async () => {
      const { prisma, groups } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.competitionGroup.findMany.mockResolvedValue([]);

      await groups.listGroups(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, 'final');

      expect(prisma.competitionGroup.findMany).toHaveBeenCalledWith({
        where: { competitionId: COMPETITION_ID, phase: 'final' },
        include: GROUP_INCLUDE_EXPECTED,
        orderBy: [{ phase: 'asc' }, { name: 'asc' }],
      });
    });

    it('expone participantes y el estado de la fase', async () => {
      const { prisma, groups } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.competitionGroup.findMany.mockResolvedValue([
        groupRow({
          teams: [{ id: TEAM_ID, name: TEAM_NAME }],
          registrations: [
            {
              id: REGISTRATION_ID,
              teamId: null,
              team: null,
              user: { email: 'ana@test', profile: { displayName: PLAYER_DISPLAY_NAME } },
            },
          ],
          matches: [{ status: 'played' }, { status: 'scheduled' }],
        }),
      ]);

      const [group] = await groups.listGroups(
        ACTOR_ID,
        ESTABLISHMENT_ID,
        COMPETITION_ID,
      );

      expect(group.phaseStatus).toBe('in_progress');
      expect(group.matchesCount).toBe(2);
      expect(group.playedMatchesCount).toBe(1);
      expect(group.teamsCount).toBe(1);
      expect(group.registrationsCount).toBe(1);
      expect(group.participants).toEqual([
        { type: 'player', id: REGISTRATION_ID, name: PLAYER_DISPLAY_NAME },
        { type: 'team', id: TEAM_ID, name: TEAM_NAME },
      ]);
    });

    it('marca completed cuando todos los partidos están jugados o cancelados', async () => {
      const { prisma, groups } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.competitionGroup.findMany.mockResolvedValue([
        groupRow({
          matches: [{ status: 'played' }, { status: 'cancelled' }],
        }),
      ]);

      const [group] = await groups.listGroups(
        ACTOR_ID,
        ESTABLISHMENT_ID,
        COMPETITION_ID,
      );

      expect(group.phaseStatus).toBe('completed');
    });

    it('edita nombre y fase del grupo', async () => {
      const { prisma, groups } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.competitionGroup.findFirst.mockResolvedValue({ id: GROUP_ID });
      prisma.competitionGroup.update.mockResolvedValue(
        groupRow({ name: GROUP_B_NAME, phase: 'semifinal' }),
      );

      const result = await groups.updateGroup(
        ACTOR_ID,
        ESTABLISHMENT_ID,
        COMPETITION_ID,
        GROUP_ID,
        { name: GROUP_B_NAME, phase: 'semifinal' },
      );

      expect(prisma.competitionGroup.update).toHaveBeenCalledWith({
        where: { id: GROUP_ID },
        data: { name: GROUP_B_NAME, phase: 'semifinal' },
        include: GROUP_INCLUDE_EXPECTED,
      });
      expect(result.name).toBe(GROUP_B_NAME);
    });

    it('rechaza una edición sin campos', async () => {
      const { prisma, groups } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.competitionGroup.findFirst.mockResolvedValue({ id: GROUP_ID });

      await expect(
        groups.updateGroup(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, GROUP_ID, {}),
      ).rejects.toMatchObject({ code: 'EMPTY_GROUP_UPDATE', status: 400 });
    });

    it('borra un grupo vacío', async () => {
      const { prisma, groups } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.competitionGroup.findFirst.mockResolvedValue({
        id: GROUP_ID,
        _count: { teams: 0, registrations: 0, matches: 0 },
      });
      prisma.competitionGroup.delete.mockResolvedValue({});

      await groups.deleteGroup(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, GROUP_ID);

      expect(prisma.competitionGroup.delete).toHaveBeenCalledWith({
        where: { id: GROUP_ID },
      });
    });

    it('rechaza borrar un grupo con participantes o partidos', async () => {
      const { prisma, groups } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.competitionGroup.findFirst.mockResolvedValue({
        id: GROUP_ID,
        _count: { teams: 1, registrations: 1, matches: 0 },
      });

      await expect(
        groups.deleteGroup(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, GROUP_ID),
      ).rejects.toMatchObject({ code: 'GROUP_NOT_EMPTY', status: 409 });
      expect(prisma.competitionGroup.delete).not.toHaveBeenCalled();
    });
    it('cuenta y borra dentro de la misma transacción, con el grupo bloqueado', async () => {
      // El hallazgo: entre el conteo y el DELETE cabía una asignación, y el
      // grupo se borraba con participantes dentro. Ahora la fila se bloquea y
      // el conteo ocurre bajo ese bloqueo.
      const { prisma, groups } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.competitionGroup.findFirst.mockResolvedValue({
        id: GROUP_ID,
        _count: { teams: 0, registrations: 0, matches: 0 },
      });
      prisma.competitionGroup.delete.mockResolvedValue({});

      await groups.deleteGroup(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, GROUP_ID);

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
      const lockedSql = (
        prisma.$queryRaw.mock.calls[0][0] as unknown as string[]
      ).join('?');
      expect(lockedSql).toContain('FOR UPDATE');
      expect(prisma.competitionGroup.delete).toHaveBeenCalledWith({
        where: { id: GROUP_ID },
      });
    });
  });

  describe('assignGroup', () => {
    it('rechaza una asignación vacía', async () => {
      const { prisma, groups } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.competitionGroup.findFirst.mockResolvedValue({
        id: GROUP_ID,
        phase: 'grupos',
      });

      await expect(
        groups.assignGroup(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, GROUP_ID, {}),
      ).rejects.toMatchObject({ code: 'EMPTY_ASSIGNMENT', status: 400 });
    });

    it('mueve equipos, su inscripción y las inscripciones individuales', async () => {
      const { prisma, groups } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.competitionGroup.findFirst.mockResolvedValue({
        id: GROUP_ID,
        phase: 'grupos',
      });
      prisma.competitionGroup.findMany.mockResolvedValue([]);
      prisma.team.findMany.mockResolvedValue([
        { id: TEAM_ID, groupId: null, name: TEAM_NAME },
      ]);
      prisma.registration.findMany.mockResolvedValue([
        { id: REGISTRATION_ID, groupId: null, teamId: null },
      ]);
      prisma.competitionGroup.findUniqueOrThrow.mockResolvedValue(
        groupRow({
          teams: [{ id: TEAM_ID, name: TEAM_NAME }],
          registrations: [
            {
              id: REGISTRATION_ID,
              teamId: null,
              team: null,
              user: { email: 'ana@test', profile: { displayName: PLAYER_DISPLAY_NAME } },
            },
          ],
        }),
      );

      await groups.assignGroup(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, GROUP_ID, {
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

    it('no mueve ningún equipo si una de las inscripciones no existe', async () => {
      // El fallo del hallazgo: se movían los equipos y luego se respondía 404.
      const { prisma, groups } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.competitionGroup.findFirst.mockResolvedValue({
        id: GROUP_ID,
        phase: 'grupos',
      });
      prisma.competitionGroup.findMany.mockResolvedValue([]);
      prisma.team.findMany.mockResolvedValue([
        { id: TEAM_ID, groupId: null, name: TEAM_NAME },
      ]);
      prisma.registration.findMany.mockResolvedValue([]);

      await expect(
        groups.assignGroup(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, GROUP_ID, {
          teamIds: [TEAM_ID],
          registrationIds: [REGISTRATION_ID],
        }),
      ).rejects.toMatchObject({ code: 'REGISTRATION_NOT_FOUND', status: 404 });

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.team.updateMany).not.toHaveBeenCalled();
      expect(prisma.registration.updateMany).not.toHaveBeenCalled();
      expect(prisma.competitionGroup.findUniqueOrThrow).not.toHaveBeenCalled();
    });

    it('falla si un equipo no pertenece a la competencia', async () => {
      const { prisma, groups } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.competitionGroup.findFirst.mockResolvedValue({
        id: GROUP_ID,
        phase: 'grupos',
      });
      prisma.competitionGroup.findMany.mockResolvedValue([]);
      prisma.team.findMany.mockResolvedValue([]);

      await expect(
        groups.assignGroup(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, GROUP_ID, {
          teamIds: [TEAM_ID],
        }),
      ).rejects.toMatchObject({ code: 'TEAM_NOT_FOUND', status: 404 });
      expect(prisma.team.updateMany).not.toHaveBeenCalled();
    });

    it('falla si una inscripción no pertenece a la competencia', async () => {
      const { prisma, groups } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.competitionGroup.findFirst.mockResolvedValue({
        id: GROUP_ID,
        phase: 'grupos',
      });
      prisma.competitionGroup.findMany.mockResolvedValue([]);
      prisma.registration.findMany.mockResolvedValue([]);

      await expect(
        groups.assignGroup(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, GROUP_ID, {
          registrationIds: [REGISTRATION_ID],
        }),
      ).rejects.toMatchObject({ code: 'REGISTRATION_NOT_FOUND', status: 404 });
    });
    it('rechaza mover un equipo a un segundo grupo de la misma fase', async () => {
      const { prisma, groups } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.competitionGroup.findFirst.mockResolvedValue({
        id: GROUP_ID,
        phase: 'grupos',
      });
      prisma.competitionGroup.findMany.mockResolvedValue([
        { id: 'other-group' },
      ]);
      prisma.team.findMany.mockResolvedValue([
        { id: TEAM_ID, groupId: 'other-group', name: TEAM_NAME },
      ]);

      await expect(
        groups.assignGroup(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, GROUP_ID, {
          teamIds: [TEAM_ID],
        }),
      ).rejects.toMatchObject({
        code: 'TEAM_ALREADY_IN_PHASE',
        status: 409,
      });
      expect(prisma.team.updateMany).not.toHaveBeenCalled();
    });

    it('rechaza mover una inscripción a un segundo grupo de la misma fase', async () => {
      const { prisma, groups } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.competitionGroup.findFirst.mockResolvedValue({
        id: GROUP_ID,
        phase: 'grupos',
      });
      prisma.competitionGroup.findMany.mockResolvedValue([
        { id: 'other-group' },
      ]);
      prisma.registration.findMany.mockResolvedValue([
        { id: REGISTRATION_ID, groupId: 'other-group', teamId: null },
      ]);

      await expect(
        groups.assignGroup(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, GROUP_ID, {
          registrationIds: [REGISTRATION_ID],
        }),
      ).rejects.toMatchObject({
        code: 'REGISTRATION_ALREADY_IN_PHASE',
        status: 409,
      });
      expect(prisma.registration.updateMany).not.toHaveBeenCalled();
    });

    it('bloquea grupo y participantes y lee la respuesta dentro de la transacción', async () => {
      // El bloqueo serializa dos asignaciones del mismo participante a dos
      // grupos de la fase; la lectura del DTO ocurre bajo ese mismo bloqueo,
      // así lo que se responde es lo que quedó escrito.
      const { prisma, groups } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.competitionGroup.findFirst.mockResolvedValue({
        id: GROUP_ID,
        phase: 'grupos',
      });
      prisma.competitionGroup.findMany.mockResolvedValue([]);
      prisma.registration.findMany.mockResolvedValue([
        { id: REGISTRATION_ID, groupId: null, teamId: null },
      ]);
      prisma.registration.updateMany.mockResolvedValue({ count: 1 });
      prisma.competitionGroup.findUniqueOrThrow.mockResolvedValue(
        groupRow({
          registrations: [
            {
              id: REGISTRATION_ID,
              teamId: null,
              team: null,
              user: { email: 'ana@test', profile: { displayName: PLAYER_DISPLAY_NAME } },
            },
          ],
        }),
      );

      const result = await groups.assignGroup(
        ACTOR_ID,
        ESTABLISHMENT_ID,
        COMPETITION_ID,
        GROUP_ID,
        { registrationIds: [REGISTRATION_ID] },
      );

      // Bloqueo del grupo + bloqueo de la inscripción, ambos `FOR UPDATE`.
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
      for (const call of prisma.$queryRaw.mock.calls) {
        expect((call[0] as unknown as string[]).join('?')).toContain(
          'FOR UPDATE',
        );
      }

      // La lectura con participantes ocurre dentro de la transacción: el
      // callback de `$transaction` devuelve el grupo y no hay lectura fuera.
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      const callback = prisma.$transaction.mock.calls[0][0] as (
        tx: unknown,
      ) => Promise<unknown>;
      expect(typeof callback).toBe('function');
      expect(prisma.competitionGroup.findUniqueOrThrow).toHaveBeenCalledWith({
        where: { id: GROUP_ID },
        include: GROUP_INCLUDE_EXPECTED,
      });
      expect(result.participants).toEqual([
        { type: 'player', id: REGISTRATION_ID, name: PLAYER_DISPLAY_NAME },
      ]);
    });

    it('rechaza inscripciones de equipo: el equipo se mueve por teamIds', async () => {
      const { prisma, groups } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.competitionGroup.findFirst.mockResolvedValue({
        id: GROUP_ID,
        phase: 'grupos',
      });
      prisma.competitionGroup.findMany.mockResolvedValue([]);
      prisma.registration.findMany.mockResolvedValue([
        { id: REGISTRATION_ID, groupId: null, teamId: TEAM_ID },
      ]);

      await expect(
        groups.assignGroup(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, GROUP_ID, {
          registrationIds: [REGISTRATION_ID],
        }),
      ).rejects.toMatchObject({ code: 'REGISTRATION_IS_TEAM', status: 409 });

      expect(prisma.registration.updateMany).not.toHaveBeenCalled();
    });

    it('un rechazo no toca la pertenencia anterior de los participantes válidos', async () => {
      // La asignación es una sola transacción: si una inscripción ya está en
      // otro grupo de la fase, el equipo que sí podía moverse conserva su grupo.
      const { prisma, groups } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.competitionGroup.findFirst.mockResolvedValue({
        id: GROUP_ID,
        phase: 'grupos',
      });
      prisma.competitionGroup.findMany.mockResolvedValue([
        { id: 'other-group' },
      ]);
      prisma.team.findMany.mockResolvedValue([
        { id: TEAM_ID, groupId: null, name: TEAM_NAME },
      ]);
      prisma.registration.findMany.mockResolvedValue([
        { id: REGISTRATION_ID, groupId: 'other-group', teamId: null },
      ]);

      await expect(
        groups.assignGroup(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, GROUP_ID, {
          teamIds: [TEAM_ID],
          registrationIds: [REGISTRATION_ID],
        }),
      ).rejects.toMatchObject({
        code: 'REGISTRATION_ALREADY_IN_PHASE',
        status: 409,
      });

      expect(prisma.team.updateMany).not.toHaveBeenCalled();
      expect(prisma.registration.updateMany).not.toHaveBeenCalled();
      expect(prisma.competitionGroup.findUniqueOrThrow).not.toHaveBeenCalled();
    });
  });

  describe('published', () => {
    it('lista solo competencias visibles para jugadores', async () => {
      const { prisma, catalog } = buildService();
      prisma.competition.findMany.mockResolvedValue([competition()]);

      await catalog.listPublished({
        establishmentId: ESTABLISHMENT_ID,
        sportCode: 'futbol',
      });

      expect(prisma.competition.findMany).toHaveBeenCalledWith({
        where: {
          establishmentId: ESTABLISHMENT_ID,
          status: { in: ['published', 'in_progress', 'finished'] },
          visibility: 'public',
          sport: { code: 'futbol' },
        },
        include: COMPETITION_INCLUDE_EXPECTED,
        orderBy: [
          { startsAt: { sort: 'asc', nulls: 'last' } },
          { createdAt: 'asc' },
        ],
      });
    });

    it('incluye el estado de inscripción del usuario en sesión', async () => {
      const { prisma, catalog } = buildService();
      prisma.competition.findMany.mockResolvedValue([competition()]);
      prisma.registration.findMany.mockResolvedValue([
        {
          competitionId: COMPETITION_ID,
          status: 'confirmed',
          teamId: TEAM_ID,
        },
      ]);

      const [result] = await catalog.listPublished(
        { establishmentId: ESTABLISHMENT_ID },
        'user-1',
      );

      expect(prisma.registration.findMany).toHaveBeenCalledWith({
        where: {
          competitionId: { in: [COMPETITION_ID] },
          OR: [
            { userId: 'user-1' },
            { team: { members: { some: { userId: 'user-1' } } } },
          ],
        },
        select: { competitionId: true, status: true, teamId: true },
        orderBy: { createdAt: 'asc' },
      });
      expect(result.myRegistrationStatus).toBe('confirmed');
      expect(result.myTeamId).toBe(TEAM_ID);
    });

    it('el detalle público también devuelve el estado del actor', async () => {
      const { prisma, catalog } = buildService();
      prisma.competition.findFirst.mockResolvedValue(competition());
      prisma.registration.findMany.mockResolvedValue([
        {
          competitionId: COMPETITION_ID,
          status: 'pending_payment',
          teamId: null,
        },
      ]);

      const result = await catalog.getPublished(COMPETITION_ID, 'user-1');

      expect(result.myRegistrationStatus).toBe('pending_payment');
      expect(result.myTeamId).toBeNull();
    });

    it('oculta una competencia en borrador con 404', async () => {
      const { prisma, catalog } = buildService();
      prisma.competition.findFirst.mockResolvedValue(null);

      await expect(
        catalog.getPublished(COMPETITION_ID),
      ).rejects.toMatchObject({ code: 'COMPETITION_NOT_FOUND' });
    });
  });

  describe('gestión de la sede', () => {
    it('rechaza crear un grupo sin la capacidad del plan, sin escribir nada', async () => {
      const { prisma, venues, groups } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      venues.assertManages.mockRejectedValue(
        new AppError(403, 'CAPABILITY_DENIED', 'El plan no incluye eventos.'),
      );

      await expect(
        groups.createGroup(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, {
          name: GROUP_A_NAME,
        }),
      ).rejects.toMatchObject({ code: 'CAPABILITY_DENIED', status: 403 });

      expect(venues.assertManages).toHaveBeenCalledWith(
        ACTOR_ID,
        ESTABLISHMENT_ID,
      );
      expect(prisma.competition.findFirst).not.toHaveBeenCalled();
      expect(prisma.competitionGroup.create).not.toHaveBeenCalled();
    });

    it('rechaza mover equipos sin gestión, sin escribir nada', async () => {
      const { prisma, venues, groups } = buildService();
      venues.assertManages.mockRejectedValue(
        new AppError(403, 'VENUE_FORBIDDEN', 'No gestionas la sede.'),
      );

      await expect(
        groups.assignGroup(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, GROUP_ID, {
          teamIds: [TEAM_ID],
        }),
      ).rejects.toMatchObject({ code: 'VENUE_FORBIDDEN', status: 403 });

      expect(prisma.competition.findFirst).not.toHaveBeenCalled();
      expect(prisma.team.updateMany).not.toHaveBeenCalled();
      expect(prisma.registration.updateMany).not.toHaveBeenCalled();
    });

    it('rechaza consultar los grupos sin gestión, sin leer la competencia', async () => {
      const { prisma, venues, groups } = buildService();
      venues.assertManages.mockRejectedValue(
        new AppError(403, 'CAPABILITY_DENIED', 'El plan no incluye eventos.'),
      );

      await expect(
        groups.listGroups(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID),
      ).rejects.toMatchObject({ code: 'CAPABILITY_DENIED', status: 403 });

      expect(prisma.competitionGroup.findMany).not.toHaveBeenCalled();
    });

    it('ejecuta con gestión de la sede y el plan contratado', async () => {
      const { prisma, venues, groups } = buildService();
      prisma.competition.findFirst.mockResolvedValue({ id: COMPETITION_ID });
      prisma.competitionGroup.create.mockResolvedValue(groupRow());

      const result = await groups.createGroup(
        ACTOR_ID,
        ESTABLISHMENT_ID,
        COMPETITION_ID,
        { name: GROUP_A_NAME },
      );

      expect(venues.assertManages).toHaveBeenCalledWith(
        ACTOR_ID,
        ESTABLISHMENT_ID,
      );
      expect(result.name).toBe(GROUP_A_NAME);
    });
  });
});

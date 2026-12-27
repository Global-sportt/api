import { MatchStatus } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import type { PrismaService } from '@/prisma/prisma.service';
import { EventScheduleService } from '@/modules/eventos/event-schedule.service';
import type {
  EventVenueAccessService,
} from '@/modules/eventos/event-venue-access.service';

const ACTOR_ID = '11111111-1111-4111-8111-111111111111';
const ESTABLISHMENT_ID = '22222222-2222-4222-8222-222222222222';
const VENUE_ID = '33333333-3333-4333-8333-333333333333';
const COMPETITION_ID = '44444444-4444-4444-8444-444444444444';
const MATCH_ID = '55555555-5555-4555-8555-555555555555';
const BLOCK_ID = '66666666-6666-4666-8666-666666666666';
const BOOKING_ID = '77777777-7777-4777-8777-777777777777';
const SPACE_ID = '88888888-8888-4888-8888-888888888888';
const CONFLICT_BOOKING_ID = '99999999-9999-4999-8999-999999999999';

const STARTS_AT = new Date('2027-03-10T14:00:00.000Z');
const ENDS_AT = new Date('2027-03-10T15:30:00.000Z');

function competition(overrides: Record<string, unknown> = {}) {
  return {
    id: COMPETITION_ID,
    establishmentId: ESTABLISHMENT_ID,
    currency: 'COP',
    startsAt: new Date('2027-03-01T00:00:00.000Z'),
    endsAt: new Date('2027-04-01T00:00:00.000Z'),
    venues: [{ establishmentId: ESTABLISHMENT_ID }, { establishmentId: VENUE_ID }],
    ...overrides,
  };
}

function match(overrides: Record<string, unknown> = {}) {
  return {
    id: MATCH_ID,
    status: MatchStatus.scheduled,
    matchSchedule: null,
    ...overrides,
  };
}

function block(overrides: Record<string, unknown> = {}) {
  return {
    id: BLOCK_ID,
    bookingId: BOOKING_ID,
    startsAt: STARTS_AT,
    endsAt: ENDS_AT,
    establishment: { id: VENUE_ID, name: 'Sede Norte', slug: 'sede-norte' },
    space: { id: SPACE_ID, name: 'Cancha 1' },
    match: {
      id: MATCH_ID,
      competitionId: COMPETITION_ID,
      status: MatchStatus.scheduled,
      homeRegistration: { team: { name: 'Los Cóndores' }, user: null },
      awayRegistration: { team: { name: 'Atlético Sur' }, user: null },
    },
    ...overrides,
  };
}

function conflict(overrides: Record<string, unknown> = {}) {
  return {
    id: CONFLICT_BOOKING_ID,
    publicCode: 'BKCONFLICT',
    startsAt: new Date('2027-03-10T14:30:00.000Z'),
    endsAt: new Date('2027-03-10T16:00:00.000Z'),
    matchSchedule: { matchId: 'another-match' },
    ...overrides,
  };
}

interface SchedulePrismaMock {
  competition: { findFirst: jest.Mock };
  match: { findFirst: jest.Mock };
  space: { findFirst: jest.Mock };
  competitionVenue: { findFirst: jest.Mock };
  booking: { create: jest.Mock; update: jest.Mock; findFirst: jest.Mock; delete: jest.Mock };
  matchSchedule: {
    create: jest.Mock;
    update: jest.Mock;
    findFirst: jest.Mock;
    findUnique: jest.Mock;
    findMany: jest.Mock;
    delete: jest.Mock;
  };
  $transaction: jest.Mock;
  $queryRaw: jest.Mock;
  $executeRaw: jest.Mock;
}

function buildService() {
  const prisma: SchedulePrismaMock = {
    competition: { findFirst: jest.fn() },
    match: { findFirst: jest.fn() },
    space: { findFirst: jest.fn() },
    competitionVenue: { findFirst: jest.fn() },
    $queryRaw: jest.fn(),
    $executeRaw: jest.fn(),
    booking: {
      create: jest.fn(),
      update: jest.fn(),
      findFirst: jest.fn(),
      delete: jest.fn(),
    },
    matchSchedule: {
      create: jest.fn(),
      update: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      delete: jest.fn(),
    },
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
    service: new EventScheduleService(
      prisma as unknown as PrismaService,
      venues as unknown as EventVenueAccessService,
    ),
    prisma,
    venues,
  };
}

function readyCompetition(prisma: SchedulePrismaMock) {
  prisma.competition.findFirst.mockResolvedValue(competition());
  prisma.match.findFirst.mockResolvedValue(match());
  prisma.space.findFirst.mockResolvedValue({ id: SPACE_ID, status: 'active' });
  // La participación se revalida dentro de la transacción.
  prisma.competitionVenue.findFirst.mockResolvedValue({
    establishmentId: VENUE_ID,
  });
}

describe('EventScheduleService', () => {
  describe('create', () => {
    it('reserva la cancha y crea el bloque en la misma transacción', async () => {
      const { service, prisma, venues } = buildService();
      readyCompetition(prisma);
      prisma.booking.findFirst.mockResolvedValue(null);
      prisma.booking.create.mockResolvedValue({ id: BOOKING_ID });
      prisma.matchSchedule.create.mockResolvedValue(block());

      const result = await service.create(
        ACTOR_ID,
        ESTABLISHMENT_ID,
        COMPETITION_ID,
        MATCH_ID,
        {
          establishmentId: VENUE_ID,
          spaceId: SPACE_ID,
          startsAt: STARTS_AT.toISOString(),
          endsAt: ENDS_AT.toISOString(),
        },
      );

      expect(venues.assertManages).toHaveBeenCalledWith(ACTOR_ID, VENUE_ID);
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.booking.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          establishmentId: VENUE_ID,
          spaceId: SPACE_ID,
          startsAt: STARTS_AT,
          endsAt: ENDS_AT,
          status: 'confirmed',
          paymentMethod: 'cash',
          totalMinor: 0n,
          currency: 'COP',
        }),
        select: { id: true },
      });
      expect(prisma.matchSchedule.create).toHaveBeenCalledWith({
        data: {
          matchId: MATCH_ID,
          establishmentId: VENUE_ID,
          spaceId: SPACE_ID,
          bookingId: BOOKING_ID,
          startsAt: STARTS_AT,
          endsAt: ENDS_AT,
        },
        include: expect.anything(),
      });
      expect(result.id).toBe(BLOCK_ID);
      expect(result.durationMinutes).toBe(90);
      expect(result.match.homeName).toBe('Los Cóndores');
    });

    it('revalida la participación dentro de la transacción antes de escribir', async () => {
      const { service, prisma } = buildService();
      readyCompetition(prisma);
      prisma.booking.findFirst.mockResolvedValue(null);
      // Otra petición quitó la sede entre la validación y la transacción.
      prisma.competitionVenue.findFirst.mockResolvedValue(null);

      await expect(
        service.create(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, MATCH_ID, {
          establishmentId: VENUE_ID,
          spaceId: SPACE_ID,
          startsAt: STARTS_AT.toISOString(),
          endsAt: ENDS_AT.toISOString(),
        }),
      ).rejects.toMatchObject({
        code: 'VENUE_NOT_IN_COMPETITION',
        status: 400,
      });

      // El candado de la competencia se toma antes de volver a comprobar.
      expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
      expect(prisma.booking.create).not.toHaveBeenCalled();
      expect(prisma.matchSchedule.create).not.toHaveBeenCalled();
    });

    it('rechaza una sede que no participa en la competencia', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue(competition());

      await expect(
        service.create(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, MATCH_ID, {
          establishmentId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          spaceId: SPACE_ID,
          startsAt: STARTS_AT.toISOString(),
          endsAt: ENDS_AT.toISOString(),
        }),
      ).rejects.toMatchObject({
        code: 'VENUE_NOT_IN_COMPETITION',
        status: 400,
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('propaga el 403 cuando el actor no gestiona la sede del bloque', async () => {
      const { service, prisma, venues } = buildService();
      prisma.competition.findFirst.mockResolvedValue(competition());
      venues.assertManages.mockRejectedValue(
        new AppError(403, 'VENUE_FORBIDDEN', 'No gestionas la sede.'),
      );

      await expect(
        service.create(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, MATCH_ID, {
          establishmentId: VENUE_ID,
          spaceId: SPACE_ID,
          startsAt: STARTS_AT.toISOString(),
          endsAt: ENDS_AT.toISOString(),
        }),
      ).rejects.toMatchObject({ code: 'VENUE_FORBIDDEN', status: 403 });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('devuelve 409 con el detalle cuando la franja ya está ocupada', async () => {
      const { service, prisma } = buildService();
      readyCompetition(prisma);
      prisma.booking.findFirst.mockResolvedValue(conflict());

      await expect(
        service.create(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, MATCH_ID, {
          establishmentId: VENUE_ID,
          spaceId: SPACE_ID,
          startsAt: STARTS_AT.toISOString(),
          endsAt: ENDS_AT.toISOString(),
        }),
      ).rejects.toMatchObject({
        code: 'SCHEDULE_CONFLICT',
        status: 409,
        details: expect.objectContaining({
          occupiedBy: 'match',
          occupyingBookingId: CONFLICT_BOOKING_ID,
          occupyingMatchId: 'another-match',
        }),
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('traduce la violación GiST 23P01 al mismo 409', async () => {
      const { service, prisma } = buildService();
      readyCompetition(prisma);
      prisma.booking.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(conflict({ matchSchedule: null }));
      prisma.$transaction.mockRejectedValue({ code: '23P01' });

      await expect(
        service.create(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, MATCH_ID, {
          establishmentId: VENUE_ID,
          spaceId: SPACE_ID,
          startsAt: STARTS_AT.toISOString(),
          endsAt: ENDS_AT.toISOString(),
        }),
      ).rejects.toMatchObject({
        code: 'SCHEDULE_CONFLICT',
        details: expect.objectContaining({ occupiedBy: 'booking' }),
      });
    });

    it('rechaza un partido que ya tiene bloque', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue(competition());
      prisma.match.findFirst.mockResolvedValue(
        match({ matchSchedule: { id: BLOCK_ID } }),
      );

      await expect(
        service.create(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, MATCH_ID, {
          establishmentId: VENUE_ID,
          spaceId: SPACE_ID,
          startsAt: STARTS_AT.toISOString(),
          endsAt: ENDS_AT.toISOString(),
        }),
      ).rejects.toMatchObject({ code: 'MATCH_ALREADY_SCHEDULED', status: 409 });
    });

    it('rechaza un rango invertido y una franja fuera de la competencia', async () => {
      const { service, prisma } = buildService();
      readyCompetition(prisma);

      await expect(
        service.create(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, MATCH_ID, {
          establishmentId: VENUE_ID,
          spaceId: SPACE_ID,
          startsAt: ENDS_AT.toISOString(),
          endsAt: STARTS_AT.toISOString(),
        }),
      ).rejects.toMatchObject({ code: 'INVALID_SCHEDULE_RANGE', status: 400 });

      await expect(
        service.create(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, MATCH_ID, {
          establishmentId: VENUE_ID,
          spaceId: SPACE_ID,
          startsAt: '2027-02-01T10:00:00.000Z',
          endsAt: '2027-02-01T11:00:00.000Z',
        }),
      ).rejects.toMatchObject({
        code: 'SCHEDULE_OUTSIDE_COMPETITION',
        status: 400,
      });
    });

    it('rechaza una cancha de otra sede o inactiva', async () => {
      const { service, prisma } = buildService();
      readyCompetition(prisma);
      prisma.space.findFirst.mockResolvedValue({ id: SPACE_ID, status: 'maintenance' });

      await expect(
        service.create(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, MATCH_ID, {
          establishmentId: VENUE_ID,
          spaceId: SPACE_ID,
          startsAt: STARTS_AT.toISOString(),
          endsAt: ENDS_AT.toISOString(),
        }),
      ).rejects.toMatchObject({ code: 'SPACE_INACTIVE', status: 409 });
      expect(prisma.booking.create).not.toHaveBeenCalled();
    });
  });

  describe('update', () => {
    it('exige al menos un campo y revalida el solapamiento', async () => {
      const { service, prisma } = buildService();
      prisma.matchSchedule.findFirst.mockResolvedValue(block());

      await expect(
        service.update(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, BLOCK_ID, {}),
      ).rejects.toMatchObject({ code: 'EMPTY_SCHEDULE_UPDATE', status: 400 });

      prisma.competition.findFirst.mockResolvedValue(competition());
      prisma.booking.findFirst.mockResolvedValue(conflict());

      await expect(
        service.update(ACTOR_ID, ESTABLISHMENT_ID, COMPETITION_ID, BLOCK_ID, {
          startsAt: '2027-03-10T14:30:00.000Z',
          endsAt: '2027-03-10T16:00:00.000Z',
        }),
      ).rejects.toMatchObject({ code: 'SCHEDULE_CONFLICT', status: 409 });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('libera el bloque y su reserva en una transacción', async () => {
      const { service, prisma } = buildService();
      prisma.matchSchedule.findFirst.mockResolvedValue(block());
      prisma.matchSchedule.delete.mockResolvedValue({});
      prisma.booking.delete.mockResolvedValue({});

      await service.remove(
        ACTOR_ID,
        ESTABLISHMENT_ID,
        COMPETITION_ID,
        BLOCK_ID,
      );

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.matchSchedule.delete).toHaveBeenCalledWith({
        where: { id: BLOCK_ID },
      });
      expect(prisma.booking.delete).toHaveBeenCalledWith({
        where: { id: BOOKING_ID },
      });
    });
  });

  describe('list', () => {
    it('filtra por rango y cancha y ordena por inicio', async () => {
      const { service, prisma } = buildService();
      prisma.competition.findFirst.mockResolvedValue(competition());
      prisma.matchSchedule.findMany.mockResolvedValue([block()]);

      const result = await service.listForCompetition(
        ACTOR_ID,
        ESTABLISHMENT_ID,
        COMPETITION_ID,
        {
          from: '2027-03-10T00:00:00.000Z',
          to: '2027-03-11T00:00:00.000Z',
          spaceId: SPACE_ID,
        },
      );

      expect(prisma.matchSchedule.findMany).toHaveBeenCalledWith({
        where: {
          match: { is: { competitionId: COMPETITION_ID } },
          spaceId: SPACE_ID,
          endsAt: { gte: new Date('2027-03-10T00:00:00.000Z') },
          startsAt: { lte: new Date('2027-03-11T00:00:00.000Z') },
        },
        include: expect.anything(),
        orderBy: [{ startsAt: 'asc' }],
      });
      expect(result[0].id).toBe(BLOCK_ID);
    });

    it('rechaza un rango con inicio posterior al fin', async () => {
      const { service, prisma } = buildService();

      await expect(
        service.listForEstablishment(ACTOR_ID, ESTABLISHMENT_ID, {
          from: '2027-03-11T00:00:00.000Z',
          to: '2027-03-10T00:00:00.000Z',
        }),
      ).rejects.toMatchObject({ code: 'INVALID_CALENDAR_RANGE', status: 400 });
      expect(prisma.matchSchedule.findMany).not.toHaveBeenCalled();
    });
  });
});

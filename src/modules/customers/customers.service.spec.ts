import { BookingStatus } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import {
  CUSTOMERS_DEFAULT_LIMIT,
  CUSTOMERS_MAX_LIMIT,
} from './customers.constants';
import { CustomersService } from './customers.service';

const ESTABLISHMENT_ID = '33333333-3333-4333-8333-333333333333';
const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const USER_C = '44444444-4444-4444-8444-444444444444';

interface PrismaMock {
  booking: { groupBy: jest.Mock };
  user: { findMany: jest.Mock };
}

function buildService() {
  const prisma: PrismaMock = {
    booking: { groupBy: jest.fn() },
    user: { findMany: jest.fn() },
  };

  return {
    service: new CustomersService(prisma as unknown as PrismaService),
    prisma,
  };
}

function group(
  playerId: string,
  bookingsCount: number,
  lastBookingAt: Date | null,
) {
  return {
    playerId,
    _count: { _all: bookingsCount },
    _max: { startsAt: lastBookingAt },
  };
}

function user(
  id: string,
  email: string,
  displayName: string | null,
) {
  return { id, email, profile: { displayName } };
}

describe('CustomersService — ranking de clientes por reservas', () => {
  it('pide el orden cantidad desc, última reserva desc, id asc y numera el ranking', async () => {
    const { service, prisma } = buildService();
    const lastA = new Date('2026-11-20T15:00:00.000Z');
    const lastB = new Date('2026-11-10T09:30:00.000Z');
    const lastC = new Date('2026-11-01T09:30:00.000Z');

    // The aggregate already returns the ranking: 3 bookings, then two ties
    // (USER_B before USER_C because its last booking is more recent).
    prisma.booking.groupBy.mockResolvedValue([
      group(USER_A, 3, lastA),
      group(USER_B, 2, lastB),
      group(USER_C, 2, lastC),
    ]);
    // The users query returns a different order on purpose: the service must
    // keep the aggregate ranking order, not the lookup order.
    prisma.user.findMany.mockResolvedValue([
      user(USER_C, 'carla@example.test', 'Carla Cliente'),
      user(USER_B, 'bruno@example.test', null),
      user(USER_A, 'ana@example.test', 'Ana Cliente'),
    ]);

    const customers = await service.listForEstablishment(
      ESTABLISHMENT_ID,
      {},
    );

    expect(customers.map((customer) => customer.rank)).toEqual([1, 2, 3]);
    expect(customers.map((customer) => customer.id)).toEqual([
      USER_A,
      USER_B,
      USER_C,
    ]);
    expect(customers).toEqual([
      {
        rank: 1,
        id: USER_A,
        displayName: 'Ana Cliente',
        email: 'ana@example.test',
        bookingsCount: 3,
        lastBookingAt: lastA.toISOString(),
      },
      {
        rank: 2,
        id: USER_B,
        displayName: null,
        email: 'bruno@example.test',
        bookingsCount: 2,
        lastBookingAt: lastB.toISOString(),
      },
      {
        rank: 3,
        id: USER_C,
        displayName: 'Carla Cliente',
        email: 'carla@example.test',
        bookingsCount: 2,
        lastBookingAt: lastC.toISOString(),
      },
    ]);
    // The ranking is delegated to the aggregate query, before `take`, so the
    // limit keeps the top of the ranking and not an arbitrary page.
    expect(prisma.booking.groupBy).toHaveBeenCalledWith({
      by: ['playerId'],
      where: {
        establishmentId: ESTABLISHMENT_ID,
        status: { not: BookingStatus.cancelled },
      },
      _count: { _all: true },
      _max: { startsAt: true },
      orderBy: [
        { _count: { playerId: 'desc' } },
        { _max: { startsAt: 'desc' } },
        { playerId: 'asc' },
      ],
      take: CUSTOMERS_DEFAULT_LIMIT,
    });
  });

  it('filtra estrictamente por establishmentId y aplica el límite pedido', async () => {
    const { service, prisma } = buildService();
    prisma.booking.groupBy.mockResolvedValue([
      group(USER_A, 2, new Date('2026-11-20T15:00:00.000Z')),
      group(USER_C, 1, new Date('2026-11-01T15:00:00.000Z')),
    ]);
    prisma.user.findMany.mockResolvedValue([
      user(USER_A, 'ana@example.test', 'Ana Cliente'),
      user(USER_C, 'carla@example.test', 'Carla Cliente'),
    ]);

    await service.listForEstablishment(ESTABLISHMENT_ID, { limit: 2 });

    expect(prisma.booking.groupBy).toHaveBeenCalledWith({
      by: ['playerId'],
      where: {
        establishmentId: ESTABLISHMENT_ID,
        status: { not: BookingStatus.cancelled },
      },
      _count: { _all: true },
      _max: { startsAt: true },
      orderBy: [
        { _count: { playerId: 'desc' } },
        { _max: { startsAt: 'desc' } },
        { playerId: 'asc' },
      ],
      take: 2,
    });
    // Only ids returned by the scoped aggregate are looked up: a booking from
    // another establishment can never leak into the customer list.
    expect(prisma.user.findMany).toHaveBeenCalledWith({
      where: { id: { in: [USER_A, USER_C] } },
      select: {
        id: true,
        email: true,
        profile: { select: { displayName: true } },
      },
    });
  });

  it('recorta un limit fuera de rango al tope máximo', async () => {
    const { service, prisma } = buildService();
    prisma.booking.groupBy.mockResolvedValue([]);

    await service.listForEstablishment(ESTABLISHMENT_ID, { limit: 500 });

    expect(prisma.booking.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({ take: CUSTOMERS_MAX_LIMIT }),
    );
  });

  it('usa el límite por defecto cuando no se envía limit', async () => {
    const { service, prisma } = buildService();
    prisma.booking.groupBy.mockResolvedValue([]);

    await expect(
      service.listForEstablishment(ESTABLISHMENT_ID, {}),
    ).resolves.toEqual([]);

    expect(prisma.booking.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({ take: CUSTOMERS_DEFAULT_LIMIT }),
    );
    expect(prisma.user.findMany).not.toHaveBeenCalled();
  });

  it('no inventa clientes cuando el usuario o la fecha no están disponibles', async () => {
    const { service, prisma } = buildService();
    prisma.booking.groupBy.mockResolvedValue([
      group(USER_A, 1, new Date('2026-11-20T15:00:00.000Z')),
      group(USER_B, 1, null),
      group(USER_C, 1, new Date('2026-11-01T15:00:00.000Z')),
    ]);
    // USER_A has no user row (defensive) and USER_B has no max date.
    prisma.user.findMany.mockResolvedValue([
      user(USER_B, 'bruno@example.test', 'Bruno Cliente'),
      user(USER_C, 'carla@example.test', 'Carla Cliente'),
    ]);

    const customers = await service.listForEstablishment(
      ESTABLISHMENT_ID,
      {},
    );

    // The dropped rows leave no holes: the only customer is rank 1.
    expect(customers).toEqual([
      {
        rank: 1,
        id: USER_C,
        displayName: 'Carla Cliente',
        email: 'carla@example.test',
        bookingsCount: 1,
        lastBookingAt: new Date('2026-11-01T15:00:00.000Z').toISOString(),
      },
    ]);
  });

  it('excluye las canceladas del conteo, de la última reserva y del ranking', async () => {
    const { service, prisma } = buildService();
    const lastA = new Date('2026-10-12T14:00:00.000Z');
    const lastB = new Date('2026-10-20T23:00:00.000Z');

    // USER_A has 3 bookings, but one of them is cancelled on Oct 25 (the most
    // recent date). The aggregate only sees 2 and its MAX(starts_at) is the
    // Oct 12 booking: the cancelled row must inflate neither the count nor the
    // last-booking tie-break. USER_B also has 2 and a later last booking, so
    // USER_B takes rank 1 and USER_A drops to rank 2.
    // The aggregate already returns the ranking order: B first, A second.
    prisma.booking.groupBy.mockResolvedValue([
      group(USER_B, 2, lastB),
      group(USER_A, 2, lastA),
    ]);
    prisma.user.findMany.mockResolvedValue([
      user(USER_A, 'ana@example.test', 'Ana Cliente'),
      user(USER_B, 'bruno@example.test', 'Bruno Cliente'),
    ]);

    const customers = await service.listForEstablishment(
      ESTABLISHMENT_ID,
      {},
    );

    expect(
      customers.map((customer) => [
        customer.id,
        customer.rank,
        customer.bookingsCount,
        customer.lastBookingAt,
      ]),
    ).toEqual([
      [USER_B, 1, 2, lastB.toISOString()],
      [USER_A, 2, 2, lastA.toISOString()],
    ]);
    expect(prisma.booking.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          establishmentId: ESTABLISHMENT_ID,
          status: { not: BookingStatus.cancelled },
        },
      }),
    );
  });
});

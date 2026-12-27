import type { PrismaService } from '@/prisma/prisma.service';
import {
  CUSTOMERS_DEFAULT_LIMIT,
  CUSTOMERS_MAX_LIMIT,
} from '@/modules/customers/customers.constants';
import { CustomersService } from '@/modules/customers/customers.service';

const ESTABLISHMENT_ID = '33333333-3333-4333-8333-333333333333';
const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const USER_C = '44444444-4444-4444-8444-444444444444';

interface PrismaMock {
  booking: { groupBy: jest.Mock };
  establishment: { findUnique: jest.Mock };
  user: { findMany: jest.Mock };
}

function buildService() {
  const prisma: PrismaMock = {
    booking: { groupBy: jest.fn() },
    establishment: {
      findUnique: jest.fn().mockResolvedValue({ currency: 'COP' }),
    },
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
  totalMinor: bigint,
  lastBookingAt: Date | null,
) {
  return {
    playerId,
    _count: { _all: bookingsCount },
    _sum: { totalMinor },
    _max: { startsAt: lastBookingAt },
  };
}

function user(
  id: string,
  email: string,
  displayName: string | null,
  phone: string | null = null,
  avatarUrl: string | null = null,
  birthDate: Date | null = null,
) {
  return { id, email, profile: { displayName, phone, avatarUrl, birthDate } };
}

describe('CustomersService — clientes fieles por establecimiento', () => {
  it('respeta el ranking del agregado y expone acumulado, moneda y última reserva', async () => {
    const { service, prisma } = buildService();
    const lastA = new Date('2026-11-20T15:00:00.000Z');
    const lastB = new Date('2026-11-10T09:30:00.000Z');

    prisma.booking.groupBy.mockResolvedValue([
      group(USER_A, 3, 150_000n, lastA),
      group(USER_B, 1, 50_000n, lastB),
    ]);
    // The users query returns a different order on purpose: the service must
    // keep the aggregate ranking, not the lookup order.
    prisma.user.findMany.mockResolvedValue([
      user(USER_B, 'bruno@example.test', null),
      user(USER_A, 'ana@example.test', 'Ana Cliente'),
    ]);

    const customers = await service.listForEstablishment(
      ESTABLISHMENT_ID,
      {},
    );

    expect(customers).toEqual([
      {
        id: USER_A,
        displayName: 'Ana Cliente',
        email: 'ana@example.test',
        phone: null,
        avatarUrl: null,
        birthDate: null,
        bookingsCount: 3,
        totalSpentMinor: '150000',
        currency: 'COP',
        lastBookingAt: lastA.toISOString(),
      },
      {
        id: USER_B,
        displayName: null,
        email: 'bruno@example.test',
        phone: null,
        avatarUrl: null,
        birthDate: null,
        bookingsCount: 1,
        totalSpentMinor: '50000',
        currency: 'COP',
        lastBookingAt: lastB.toISOString(),
      },
    ]);
  });

  it('excluye canceladas, filtra por establishmentId y moneda de la sede, y aplica el límite pedido', async () => {
    const { service, prisma } = buildService();
    prisma.booking.groupBy.mockResolvedValue([
      group(USER_A, 2, 100_000n, new Date('2026-11-20T15:00:00.000Z')),
      group(USER_C, 1, 25_000n, new Date('2026-11-01T15:00:00.000Z')),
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
        status: { not: 'cancelled' },
        // Un acumulado por cliente no puede sumar monedas distintas.
        currency: 'COP',
      },
      _count: { _all: true },
      _sum: { totalMinor: true },
      _max: { startsAt: true },
      orderBy: [
        { _count: { playerId: 'desc' } },
        { _sum: { totalMinor: 'desc' } },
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
        profile: {
          select: {
            displayName: true,
            phone: true,
            avatarUrl: true,
            birthDate: true,
          },
        },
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
      group(USER_A, 1, 25_000n, new Date('2026-11-20T15:00:00.000Z')),
      group(USER_B, 1, 25_000n, null),
      group(USER_C, 1, 25_000n, new Date('2026-11-01T15:00:00.000Z')),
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

    expect(customers).toEqual([
      {
        id: USER_C,
        displayName: 'Carla Cliente',
        email: 'carla@example.test',
        phone: null,
        avatarUrl: null,
        birthDate: null,
        bookingsCount: 1,
        totalSpentMinor: '25000',
        currency: 'COP',
        lastBookingAt: new Date('2026-11-01T15:00:00.000Z').toISOString(),
      },
    ]);
  });

  it('expone el teléfono del perfil cuando está definido', async () => {
    const { service, prisma } = buildService();
    const lastAt = new Date('2026-11-20T15:00:00.000Z');
    prisma.booking.groupBy.mockResolvedValue([
      group(USER_A, 1, 25_000n, lastAt),
    ]);
    prisma.user.findMany.mockResolvedValue([
      user(USER_A, 'ana@example.test', 'Ana', '3007654321'),
    ]);

    const customers = await service.listForEstablishment(ESTABLISHMENT_ID, {});

    expect(customers).toEqual([
      {
        id: USER_A,
        displayName: 'Ana',
        email: 'ana@example.test',
        phone: '****4321',
        avatarUrl: null,
        birthDate: null,
        bookingsCount: 1,
        totalSpentMinor: '25000',
        currency: 'COP',
        lastBookingAt: lastAt.toISOString(),
      },
    ]);
  });

  it('responde 404 cuando la sede no existe', async () => {
    const { service, prisma } = buildService();
    prisma.establishment.findUnique.mockResolvedValue(null);
    prisma.booking.groupBy.mockResolvedValue([]);

    await expect(
      service.listForEstablishment(ESTABLISHMENT_ID, {}),
    ).rejects.toMatchObject({
      status: 404,
      code: 'ESTABLISHMENT_NOT_FOUND',
    });
  });

  it('clampea el límite al rango 1–100 aunque se llame sin el pipe del DTO', async () => {
    const { service, prisma } = buildService();
    prisma.booking.groupBy.mockResolvedValue([]);

    await service.listForEstablishment(ESTABLISHMENT_ID, { limit: 0 });
    expect(prisma.booking.groupBy).toHaveBeenLastCalledWith(
      expect.objectContaining({ take: 1 }),
    );

    await service.listForEstablishment(ESTABLISHMENT_ID, { limit: 500 });
    expect(prisma.booking.groupBy).toHaveBeenLastCalledWith(
      expect.objectContaining({ take: CUSTOMERS_MAX_LIMIT }),
    );

    await service.listForEstablishment(ESTABLISHMENT_ID, {});
    expect(prisma.booking.groupBy).toHaveBeenLastCalledWith(
      expect.objectContaining({ take: CUSTOMERS_DEFAULT_LIMIT }),
    );
  });

  it('la ficha del cliente expone foto y fecha sin datos privados de la cuenta', async () => {
    const { service, prisma } = buildService();
    const lastAt = new Date('2026-11-22T13:00:00.000Z');
    const avatarUrl = 'https://cdn.example.test/users/ana/avatar/a1.jpg';
    const birthDate = new Date('1995-04-23T00:00:00.000Z');
    prisma.booking.groupBy.mockResolvedValue([
      group(USER_A, 2, 100_000n, lastAt),
    ]);
    prisma.user.findMany.mockResolvedValue([
      user(USER_A, 'ana@example.test', 'Ana', null, avatarUrl, birthDate),
    ]);

    const customers = await service.listForEstablishment(ESTABLISHMENT_ID, {});

    expect(customers).toEqual([
      {
        id: USER_A,
        displayName: 'Ana',
        email: 'ana@example.test',
        phone: null,
        avatarUrl,
        birthDate: '1995-04-23',
        bookingsCount: 2,
        totalSpentMinor: '100000',
        currency: 'COP',
        lastBookingAt: lastAt.toISOString(),
      },
    ]);
    // Sólo lo que la ficha muestra: la identificación del cliente y cualquier
    // dato de su cuenta (contraseña, tokens, membresías de otras sedes) no se
    // seleccionan ni se devuelven al operador.
    const select = prisma.user.findMany.mock.calls[0][0].select;
    expect(Object.keys(select.profile.select).sort()).toEqual([
      'avatarUrl',
      'birthDate',
      'displayName',
      'phone',
    ]);
    expect(Object.keys(select).sort()).toEqual(['email', 'id', 'profile']);
    // `totalSpentMinor` conserva el acumulado final y excluye canceladas: el
    // conteo 2 del agregado es el que devuelve la ficha.
  });
});

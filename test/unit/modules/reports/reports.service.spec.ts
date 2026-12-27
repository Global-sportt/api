import { BookingStatus, PaymentMethod } from '@prisma/client';
import type {
  PermissionResolver,
} from '@/common/authz/permission-resolver.service';
import { wallClockToUtc } from '@/common/time/zoned-time';
import type { PrismaService } from '@/prisma/prisma.service';
import { MonthlyReportService } from '@/modules/reports/reports.service';

const ESTABLISHMENT_ID = '33333333-3333-4333-8333-333333333333';
const ACTOR_ID = '99999999-9999-4999-8999-999999999999';
const TIMEZONE = 'America/Bogota';
const SPACE_A = '55555555-5555-4555-8555-555555555555';
const PLAYER_A = '11111111-1111-4111-8111-111111111111';

interface PrismaMock {
  establishment: { findUnique: jest.Mock };
  booking: { findMany: jest.Mock };
}

interface PermissionsMock {
  resolve: jest.Mock;
}

function buildService() {
  const prisma: PrismaMock = {
    establishment: {
      findUnique: jest.fn().mockResolvedValue({
        timezone: TIMEZONE,
        currency: 'COP',
      }),
    },
    booking: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const permissions: PermissionsMock = {
    resolve: jest.fn().mockResolvedValue({
      userId: ACTOR_ID,
      permissions: { 'report:read': 'establishment' },
      role: 'owner',
      establishmentId: ESTABLISHMENT_ID,
      isPlatformAdmin: false,
    }),
  };

  return {
    service: new MonthlyReportService(
      prisma as unknown as PrismaService,
      permissions as unknown as PermissionResolver,
    ),
    prisma,
    permissions,
  };
}

function bookingRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'b1',
    publicCode: 'B-001',
    startsAt: wallClockToUtc('2026-12-05', 18 * 60, TIMEZONE).instant,
    endsAt: wallClockToUtc('2026-12-05', 19 * 60, TIMEZONE).instant,
    status: BookingStatus.confirmed,
    paymentMethod: PaymentMethod.cash,
    totalMinor: 30_000n,
    discountMinor: 0n,
    currency: 'COP',
    space: { id: SPACE_A, name: 'Cancha Norte' },
    player: {
      id: PLAYER_A,
      email: 'ana@example.test',
      profile: { displayName: 'Ana Cliente' },
    },
    ...overrides,
  };
}

describe('MonthlyReportService — resumen mensual por sede', () => {
  it('usa por defecto el mes local de la sede, no el mes UTC del servidor', async () => {
    const { service, prisma } = buildService();
    // 2026-01-01 02:00 UTC is still 2025-12-31 21:00 in Bogota.
    const now = new Date('2026-01-01T02:00:00.000Z');

    const report = await service.getMonthlyReport(
      ACTOR_ID,
      ESTABLISHMENT_ID,
      {},
      now,
    );

    expect(report.month).toBe('2025-12');
    expect(report.period).toEqual({
      from: '2025-12-01',
      to: '2025-12-31',
      timezone: TIMEZONE,
      currency: 'COP',
    });
    expect(prisma.booking.findMany).toHaveBeenCalledWith({
      where: {
        establishmentId: ESTABLISHMENT_ID,
        startsAt: {
          gte: wallClockToUtc('2025-12-01', 0, TIMEZONE).instant,
          lt: wallClockToUtc('2026-01-01', 0, TIMEZONE).instant,
        },
      },
      select: expect.any(Object),
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
    });
  });

  it('acepta un mes explícito y calcula el último día real (bisiesto incluido)', async () => {
    const { service, prisma } = buildService();

    const report = await service.getMonthlyReport(
      ACTOR_ID,
      ESTABLISHMENT_ID,
      { month: '2024-02' },
      new Date('2026-12-13T12:00:00.000Z'),
    );

    expect(report.period.from).toBe('2024-02-01');
    expect(report.period.to).toBe('2024-02-29');
    expect(prisma.booking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          startsAt: {
            gte: wallClockToUtc('2024-02-01', 0, TIMEZONE).instant,
            lt: wallClockToUtc('2024-03-01', 0, TIMEZONE).instant,
          },
        }),
      }),
    );
  });

  it('calcula meses de 30/31 días y el cruce de año en el fin exclusivo', async () => {
    const { service } = buildService();

    const april = await service.getMonthlyReport(
      ACTOR_ID,
      ESTABLISHMENT_ID,
      { month: '2026-04' },
    );
    expect(april.period.to).toBe('2026-04-30');

    const december = await service.getMonthlyReport(
      ACTOR_ID,
      ESTABLISHMENT_ID,
      { month: '2026-12' },
    );
    expect(december.period.to).toBe('2026-12-31');
  });

  it('agrupa no canceladas por método con el valor final guardado y las canceladas aparte', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findMany.mockResolvedValue([
      bookingRow({
        id: 'cash',
        paymentMethod: PaymentMethod.cash,
        totalMinor: 30_000n,
      }),
      bookingRow({
        id: 'transfer',
        paymentMethod: PaymentMethod.transfer,
        status: BookingStatus.completed,
        totalMinor: 40_000n,
      }),
      bookingRow({
        id: 'card',
        paymentMethod: PaymentMethod.card,
        status: BookingStatus.no_show,
        totalMinor: 50_000n,
      }),
      bookingRow({
        id: 'cancelled-cash',
        paymentMethod: PaymentMethod.cash,
        status: BookingStatus.cancelled,
        totalMinor: 25_000n,
      }),
      bookingRow({
        id: 'cancelled-card',
        paymentMethod: PaymentMethod.card,
        status: BookingStatus.cancelled,
        totalMinor: 10_000n,
      }),
    ]);

    const report = await service.getMonthlyReport(
      ACTOR_ID,
      ESTABLISHMENT_ID,
      { month: '2026-12' },
    );

    expect(report.summary.nonCancelled).toEqual({
      count: 3,
      amountMinor: '120000',
      byPaymentMethod: {
        cash: { count: 1, amountMinor: '30000' },
        transfer: { count: 1, amountMinor: '40000' },
        card: { count: 1, amountMinor: '50000' },
      },
    });
    expect(report.summary.cancelled).toEqual({
      count: 2,
      amountMinor: '35000',
      byPaymentMethod: {
        cash: { count: 1, amountMinor: '25000' },
        transfer: { count: 0, amountMinor: '0' },
        card: { count: 1, amountMinor: '10000' },
      },
    });
    // The list includes the cancelled bookings too.
    expect(report.bookings.map((booking) => booking.id)).toEqual([
      'cash',
      'transfer',
      'card',
      'cancelled-cash',
      'cancelled-card',
    ]);
  });

  it('no suma monedas distintas en el resumen: solo la moneda de la sede', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findMany.mockResolvedValue([
      bookingRow({
        id: 'cop-cash',
        paymentMethod: PaymentMethod.cash,
        totalMinor: 30_000n,
        currency: 'COP',
      }),
      // Reserva histórica en otra moneda: se lista, no se acumula.
      bookingRow({
        id: 'usd-cash',
        paymentMethod: PaymentMethod.cash,
        totalMinor: 1_250n,
        currency: 'USD',
      }),
    ]);

    const report = await service.getMonthlyReport(
      ACTOR_ID,
      ESTABLISHMENT_ID,
      { month: '2026-12' },
    );

    expect(report.period.currency).toBe('COP');
    expect(report.summary.nonCancelled).toEqual({
      count: 1,
      amountMinor: '30000',
      byPaymentMethod: {
        cash: { count: 1, amountMinor: '30000' },
        transfer: { count: 0, amountMinor: '0' },
        card: { count: 0, amountMinor: '0' },
      },
    });
    expect(report.bookings.map((booking) => booking.id)).toEqual([
      'cop-cash',
      'usd-cash',
    ]);
    expect(report.bookings[1].currency).toBe('USD');
  });

  it('expone cancha, fecha y horario locales, cliente y original/descuento/final', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findMany.mockResolvedValue([bookingRow()]);

    const report = await service.getMonthlyReport(
      ACTOR_ID,
      ESTABLISHMENT_ID,
      { month: '2026-12' },
    );

    expect(report.bookings[0]).toEqual({
      id: 'b1',
      publicCode: 'B-001',
      space: { id: SPACE_A, name: 'Cancha Norte' },
      date: '2026-12-05',
      startTime: '18:00',
      endTime: '19:00',
      startsAt: wallClockToUtc('2026-12-05', 18 * 60, TIMEZONE).instant.toISOString(),
      endsAt: wallClockToUtc('2026-12-05', 19 * 60, TIMEZONE).instant.toISOString(),
      customer: {
        id: PLAYER_A,
        displayName: 'Ana Cliente',
        email: 'ana@example.test',
      },
      originalMinor: '30000',
      discountMinor: '0',
      finalMinor: '30000',
      paymentMethod: PaymentMethod.cash,
      status: BookingStatus.confirmed,
      currency: 'COP',
    });
  });

  it('reconstruye original y conserva descuento y final de una reserva descontada', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findMany.mockResolvedValue([
      bookingRow({ totalMinor: 27_000n, discountMinor: 3_000n }),
    ]);

    const report = await service.getMonthlyReport(
      ACTOR_ID,
      ESTABLISHMENT_ID,
      { month: '2026-12' },
    );

    expect(report.bookings[0]).toMatchObject({
      originalMinor: '30000',
      discountMinor: '3000',
      finalMinor: '27000',
    });
    // El resumen agrupa el importe final, no el original.
    expect(report.summary.nonCancelled).toMatchObject({
      count: 1,
      amountMinor: '27000',
    });
  });

  it('aísla la sede: la consulta filtra por establishmentId', async () => {
    const { service, prisma } = buildService();

    await service.getMonthlyReport(ACTOR_ID, ESTABLISHMENT_ID, {
      month: '2026-12',
    });

    expect(prisma.booking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          establishmentId: ESTABLISHMENT_ID,
        }),
      }),
    );
  });

  it('no hace N+1: una lectura de sede y una de reservas', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findMany.mockResolvedValue([bookingRow(), bookingRow()]);

    await service.getMonthlyReport(ACTOR_ID, ESTABLISHMENT_ID, {
      month: '2026-12',
    });

    expect(prisma.establishment.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.booking.findMany).toHaveBeenCalledTimes(1);
  });

  it('permite al dueño y al Maestro (platform-admin) seleccionando la sede', async () => {
    const owner = buildService();
    await expect(
      owner.service.getMonthlyReport(ACTOR_ID, ESTABLISHMENT_ID, {
        month: '2026-12',
      }),
    ).resolves.toMatchObject({ month: '2026-12' });

    const maestro = buildService();
    maestro.permissions.resolve.mockResolvedValue({
      userId: ACTOR_ID,
      permissions: { 'report:read': 'platform' },
      role: 'platform_admin',
      isPlatformAdmin: true,
    });
    await expect(
      maestro.service.getMonthlyReport(ACTOR_ID, ESTABLISHMENT_ID, {
        month: '2026-12',
      }),
    ).resolves.toMatchObject({ month: '2026-12' });
  });

  it('rechaza al staff/administrador y al cliente con 403 REPORT_FORBIDDEN', async () => {
    for (const role of ['staff', 'member', 'player']) {
      const { service, prisma, permissions } = buildService();
      prisma.booking.findMany.mockResolvedValue([]);
      permissions.resolve.mockResolvedValue({
        userId: ACTOR_ID,
        permissions: { 'report:read': 'establishment' },
        role,
        establishmentId: ESTABLISHMENT_ID,
        isPlatformAdmin: false,
      });

      await expect(
        service.getMonthlyReport(ACTOR_ID, ESTABLISHMENT_ID, {
          month: '2026-12',
        }),
      ).rejects.toMatchObject({ status: 403, code: 'REPORT_FORBIDDEN' });
      expect(prisma.booking.findMany).not.toHaveBeenCalled();
    }
  });

  it('responde 404 cuando la sede no existe', async () => {
    const { service, prisma } = buildService();
    prisma.establishment.findUnique.mockResolvedValue(null);

    await expect(
      service.getMonthlyReport(ACTOR_ID, ESTABLISHMENT_ID, {
        month: '2026-12',
      }),
    ).rejects.toMatchObject({
      status: 404,
      code: 'ESTABLISHMENT_NOT_FOUND',
    });
    expect(prisma.booking.findMany).not.toHaveBeenCalled();
  });

  it('rechaza un mes inválido con 400 VALIDATION_ERROR', async () => {
    const { service, prisma } = buildService();

    await expect(
      service.getMonthlyReport(ACTOR_ID, ESTABLISHMENT_ID, {
        month: '2026-13',
      }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    expect(prisma.booking.findMany).not.toHaveBeenCalled();
  });

  it('devuelve ceros (con los tres métodos) cuando el mes no tiene reservas', async () => {
    const { service } = buildService();

    const report = await service.getMonthlyReport(ACTOR_ID, ESTABLISHMENT_ID, {
      month: '2026-12',
    });

    expect(report.summary).toEqual({
      nonCancelled: {
        count: 0,
        amountMinor: '0',
        byPaymentMethod: {
          cash: { count: 0, amountMinor: '0' },
          transfer: { count: 0, amountMinor: '0' },
          card: { count: 0, amountMinor: '0' },
        },
      },
      cancelled: {
        count: 0,
        amountMinor: '0',
        byPaymentMethod: {
          cash: { count: 0, amountMinor: '0' },
          transfer: { count: 0, amountMinor: '0' },
          card: { count: 0, amountMinor: '0' },
        },
      },
    });
    expect(report.bookings).toEqual([]);
  });

  it('formatea meses de un dígito y respeta el límite exacto de enero', async () => {
    const { service, prisma } = buildService();

    const report = await service.getMonthlyReport(ACTOR_ID, ESTABLISHMENT_ID, {
      month: '2026-01',
    });

    expect(report.month).toBe('2026-01');
    expect(report.period).toEqual({
      from: '2026-01-01',
      to: '2026-01-31',
      timezone: TIMEZONE,
      currency: 'COP',
    });
    expect(prisma.booking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          startsAt: {
            gte: wallClockToUtc('2026-01-01', 0, TIMEZONE).instant,
            lt: wallClockToUtc('2026-02-01', 0, TIMEZONE).instant,
          },
        }),
      }),
    );
  });

  it('suma importes grandes sin perder precisión (bigint → string)', async () => {
    const { service, prisma } = buildService();
    prisma.booking.findMany.mockResolvedValue([
      bookingRow({ id: 'big-1', totalMinor: 9_007_199_254_740_993n }),
      bookingRow({ id: 'big-2', totalMinor: 9_007_199_254_740_993n }),
    ]);

    const report = await service.getMonthlyReport(ACTOR_ID, ESTABLISHMENT_ID, {
      month: '2026-12',
    });

    expect(report.summary.nonCancelled.amountMinor).toBe('18014398509481986');
    expect(report.summary.nonCancelled.byPaymentMethod.cash.amountMinor).toBe(
      '18014398509481986',
    );
  });
});

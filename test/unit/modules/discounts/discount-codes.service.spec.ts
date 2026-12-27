import { AppError } from '@/common/errors/app-error';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  DiscountCodesService,
} from '@/modules/discounts/discount-codes.service';

const ESTABLISHMENT_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_ESTABLISHMENT_ID = '99999999-9999-4999-8999-999999999999';
const CODE_ID = '77777777-7777-4777-8777-777777777777';
const BOOKING_ID = '55555555-5555-4555-8555-555555555555';
const ACTOR_ID = '11111111-1111-4111-8111-111111111111';

interface PrismaMock {
  establishment: { findUnique: jest.Mock; findFirst: jest.Mock };
  discountCode: {
    create: jest.Mock;
    findMany: jest.Mock;
    updateMany: jest.Mock;
    findUnique: jest.Mock;
    findUniqueOrThrow: jest.Mock;
  };
  $queryRaw: jest.Mock;
}

function buildService(): { service: DiscountCodesService; prisma: PrismaMock } {
  const prisma: PrismaMock = {
    establishment: { findUnique: jest.fn(), findFirst: jest.fn() },
    discountCode: {
      create: jest.fn(),
      findMany: jest.fn(),
      updateMany: jest.fn(),
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
    },
    $queryRaw: jest.fn(),
  };

  return {
    service: new DiscountCodesService(prisma as unknown as PrismaService),
    prisma,
  };
}

function codeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: CODE_ID,
    establishmentId: ESTABLISHMENT_ID,
    code: 'VERANO10',
    percentage: 10,
    validFrom: new Date('2026-12-01T00:00:00.000Z'),
    validUntil: new Date('2027-01-31T23:59:59.000Z'),
    active: true,
    usedAt: null,
    bookingId: null,
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    ...overrides,
  };
}

function validDto(overrides: Record<string, unknown> = {}) {
  return {
    code: 'verano10',
    percentage: 10,
    validFrom: '2026-12-01T00:00:00.000Z',
    validUntil: '2027-01-31T23:59:59.000Z',
    ...overrides,
  };
}

async function expectAppError(
  promise: Promise<unknown>,
  status: number,
  code: string,
): Promise<void> {
  try {
    await promise;
    throw new Error(`Se esperaba un AppError ${status} ${code}`);
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).getStatus()).toBe(status);
    expect((error as AppError).code).toBe(code);
  }
}

describe('CU-17tj301jmkp — el dueño de la sede crea el código', () => {
  it('crea el código normalizado a mayúsculas y con su vigencia', async () => {
    const { service, prisma } = buildService();
    prisma.establishment.findUnique.mockResolvedValue({ id: ESTABLISHMENT_ID });
    prisma.discountCode.create.mockResolvedValue(codeRow());

    const response = await service.create(ESTABLISHMENT_ID, ACTOR_ID, validDto());

    expect(prisma.discountCode.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          establishmentId: ESTABLISHMENT_ID,
          code: 'VERANO10',
          percentage: 10,
          createdByUserId: ACTOR_ID,
        }),
      }),
    );
    expect(response.code).toBe('VERANO10');
    expect(response.percentage).toBe(10);
    expect(response.usedAt).toBeNull();
  });

  it.each([0, 101, -5])('rechaza el porcentaje %p', async (percentage) => {
    const { service, prisma } = buildService();
    prisma.establishment.findUnique.mockResolvedValue({ id: ESTABLISHMENT_ID });

    await expectAppError(
      service.create(ESTABLISHMENT_ID, ACTOR_ID, validDto({ percentage })),
      400,
      'VALIDATION_ERROR',
    );
    expect(prisma.discountCode.create).not.toHaveBeenCalled();
  });

  it('rechaza una vigencia que no avanza', async () => {
    const { service, prisma } = buildService();
    prisma.establishment.findUnique.mockResolvedValue({ id: ESTABLISHMENT_ID });

    await expectAppError(
      service.create(
        ESTABLISHMENT_ID,
        ACTOR_ID,
        validDto({ validUntil: '2026-12-01T00:00:00.000Z' }),
      ),
      400,
      'VALIDATION_ERROR',
    );
  });

  it('responde 409 cuando el código ya existe en la sede', async () => {
    const { service, prisma } = buildService();
    prisma.establishment.findUnique.mockResolvedValue({ id: ESTABLISHMENT_ID });
    prisma.discountCode.create.mockRejectedValue({ code: 'P2002' });

    await expectAppError(
      service.create(ESTABLISHMENT_ID, ACTOR_ID, validDto()),
      409,
      'DISCOUNT_CODE_EXISTS',
    );
  });

  it('desactiva sin borrar el código (historial de reservas intacto)', async () => {
    const { service, prisma } = buildService();
    prisma.establishment.findUnique.mockResolvedValue({ id: ESTABLISHMENT_ID });
    prisma.discountCode.updateMany.mockResolvedValue({ count: 1 });
    prisma.discountCode.findUniqueOrThrow.mockResolvedValue(
      codeRow({ active: false }),
    );

    const response = await service.deactivate(ESTABLISHMENT_ID, CODE_ID);

    expect(prisma.discountCode.updateMany).toHaveBeenCalledWith({
      where: { id: CODE_ID, establishmentId: ESTABLISHMENT_ID },
      data: { active: false },
    });
    expect(response.active).toBe(false);
  });
});

describe('CU-17tj301jmkq — vista previa pública del código', () => {
  it('devuelve el porcentaje de un código vigente', async () => {
    const { service, prisma } = buildService();
    prisma.establishment.findFirst.mockResolvedValue({ id: ESTABLISHMENT_ID });
    prisma.discountCode.findUnique.mockResolvedValue(codeRow());

    const response = await service.preview('sede-norte', 'verano10');

    expect(response).toEqual({
      code: 'VERANO10',
      percentage: 10,
      validFrom: '2026-12-01T00:00:00.000Z',
      validUntil: '2027-01-31T23:59:59.000Z',
    });
  });

  it('oculta un código usado con el mismo 404', async () => {
    const { service, prisma } = buildService();
    prisma.establishment.findFirst.mockResolvedValue({ id: ESTABLISHMENT_ID });
    prisma.discountCode.findUnique.mockResolvedValue(
      codeRow({ usedAt: new Date() }),
    );

    await expectAppError(
      service.preview('sede-norte', 'VERANO10'),
      404,
      'DISCOUNT_CODE_NOT_FOUND',
    );
  });

  it('oculta un código de otra sede con el mismo 404', async () => {
    const { service, prisma } = buildService();
    prisma.establishment.findFirst.mockResolvedValue({ id: ESTABLISHMENT_ID });
    prisma.discountCode.findUnique.mockResolvedValue(
      codeRow({ establishmentId: OTHER_ESTABLISHMENT_ID }),
    );

    await expectAppError(
      service.preview('sede-norte', 'VERANO10'),
      404,
      'DISCOUNT_CODE_NOT_FOUND',
    );
  });
});

describe('CU-17tj301jmkr — uso del código al reservar', () => {
  it('resuelve 100000 con 10 % a un total de 90000', async () => {
    const { service, prisma } = buildService();
    prisma.discountCode.findUnique.mockResolvedValue(codeRow());

    const resolved = await service.resolveForBooking(
      ESTABLISHMENT_ID,
      'verano10',
      100_000n,
    );

    expect(resolved.code).toBe('VERANO10');
    expect(resolved.amounts.discountMinor).toBe(10_000n);
    expect(resolved.amounts.totalMinor).toBe(90_000n);
  });

  it('rechaza con el mismo error un código vencido', async () => {
    const { service, prisma } = buildService();
    prisma.discountCode.findUnique.mockResolvedValue(
      codeRow({ validUntil: new Date('2000-01-01T00:00:00.000Z') }),
    );

    await expectAppError(
      service.resolveForBooking(ESTABLISHMENT_ID, 'VERANO10', 100_000n),
      422,
      'DISCOUNT_CODE_NOT_APPLICABLE',
    );
  });

  it('rechaza un código de otra sede sin revelar que existe', async () => {
    const { service, prisma } = buildService();
    prisma.discountCode.findUnique.mockResolvedValue(
      codeRow({ establishmentId: OTHER_ESTABLISHMENT_ID }),
    );

    await expectAppError(
      service.resolveForBooking(ESTABLISHMENT_ID, 'VERANO10', 100_000n),
      422,
      'DISCOUNT_CODE_NOT_APPLICABLE',
    );
  });

  it('el UPDATE condicional es la autoridad: 0 filas significa código ya usado', async () => {
    const { service } = buildService();
    const tx = { $queryRaw: jest.fn().mockResolvedValue([]) };

    await expectAppError(
      service.claimForBooking(tx as never, {
        discountCodeId: CODE_ID,
        establishmentId: ESTABLISHMENT_ID,
        bookingId: BOOKING_ID,
        percentage: 10,
      }),
      422,
      'DISCOUNT_CODE_NOT_APPLICABLE',
    );
  });

  it('no acepta que el porcentaje cambie entre la validación y el reclamo', async () => {
    const { service } = buildService();
    const tx = { $queryRaw: jest.fn().mockResolvedValue([{ percentage: 50 }]) };

    await expectAppError(
      service.claimForBooking(tx as never, {
        discountCodeId: CODE_ID,
        establishmentId: ESTABLISHMENT_ID,
        bookingId: BOOKING_ID,
        percentage: 10,
      }),
      422,
      'DISCOUNT_CODE_NOT_APPLICABLE',
    );
  });

  it('reclama el código una sola vez: una de dos peticiones concurrentes gana', async () => {
    const { service } = buildService();
    let claimedBy: string | null = null;

    // Emula el UPDATE ... WHERE booking_id IS NULL RETURNING: la comprobación
    // y la escritura son un único paso atómico, como la fila bloqueada por
    // PostgreSQL. Sin atomicidad ambas peticiones verían `null`.
    const claimTx = (bookingId: string) => ({
      $queryRaw: jest.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        if (claimedBy !== null) return [];
        claimedBy = bookingId;
        return [{ percentage: 10 }];
      }),
    });

    const results = await Promise.allSettled([
      service.claimForBooking(claimTx('booking-a') as never, {
        discountCodeId: CODE_ID,
        establishmentId: ESTABLISHMENT_ID,
        bookingId: 'booking-a',
        percentage: 10,
      }),
      service.claimForBooking(claimTx('booking-b') as never, {
        discountCodeId: CODE_ID,
        establishmentId: ESTABLISHMENT_ID,
        bookingId: 'booking-b',
        percentage: 10,
      }),
    ]);

    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result) => result.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(AppError);
    expect((rejected[0] as PromiseRejectedResult).reason.code).toBe(
      'DISCOUNT_CODE_NOT_APPLICABLE',
    );
    expect(claimedBy).not.toBeNull();
  });
});

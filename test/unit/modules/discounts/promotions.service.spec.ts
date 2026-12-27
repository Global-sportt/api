import { AppError } from '@/common/errors/app-error';
import type { PrismaService } from '@/prisma/prisma.service';
import { PromotionsService } from '@/modules/discounts/promotions.service';
import { CODE_ID, ESTABLISHMENT_ID, FOREIGN_PROMOTION_NAME, OTHER_CODE_ID, PROMOTION_ID, PROMOTION_NAME, SHORT_PROMOTION_NAME, SPACE_ID } from './mocks/discount-fixtures';



interface PrismaMock {
  establishment: { findUnique: jest.Mock };
  promotion: {
    create: jest.Mock;
    update: jest.Mock;
    findFirst: jest.Mock;
    findMany: jest.Mock;
  };
  discountCode: { findFirst: jest.Mock };
  space: { findFirst: jest.Mock };
}

function buildService(): { service: PromotionsService; prisma: PrismaMock } {
  const prisma: PrismaMock = {
    establishment: { findUnique: jest.fn() },
    promotion: {
      create: jest.fn(),
      update: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
    },
    discountCode: { findFirst: jest.fn() },
    space: { findFirst: jest.fn() },
  };
  return {
    service: new PromotionsService(prisma as unknown as PrismaService),
    prisma,
  };
}

function promotionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: PROMOTION_ID,
    establishmentId: ESTABLISHMENT_ID,
    spaceId: null,
    discountCodeId: CODE_ID,
    name: PROMOTION_NAME,
    description: null,
    active: true,
    startsAt: null,
    endsAt: null,
    createdAt: new Date('2026-12-13T12:00:00.000Z'),
    updatedAt: new Date('2026-12-13T12:00:00.000Z'),
    space: null,
    discountCode: {
      id: CODE_ID,
      code: 'VERANO10',
      percentage: 10,
      active: true,
      usedAt: null,
    },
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

describe('CU-17tj301jmtp — asociar un código existente de la misma sede', () => {
  it('crea la promoción con un código de la misma sede', async () => {
    const { service, prisma } = buildService();
    prisma.establishment.findUnique.mockResolvedValue({ id: ESTABLISHMENT_ID });
    prisma.discountCode.findFirst.mockResolvedValue({ id: CODE_ID });
    prisma.promotion.create.mockResolvedValue(promotionRow());

    const response = await service.create(ESTABLISHMENT_ID, {
      name: PROMOTION_NAME,
      discountCodeId: CODE_ID,
    });

    expect(prisma.discountCode.findFirst).toHaveBeenCalledWith({
      where: { id: CODE_ID, establishmentId: ESTABLISHMENT_ID },
      select: { id: true },
    });
    expect(prisma.promotion.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          establishmentId: ESTABLISHMENT_ID,
          discountCodeId: CODE_ID,
        }),
      }),
    );
    expect(response.discountCode).toEqual(
      expect.objectContaining({ code: 'VERANO10', percentage: 10 }),
    );
  });

  it('rechaza al crear un código de otra sede sin revelarlo', async () => {
    const { service, prisma } = buildService();
    prisma.establishment.findUnique.mockResolvedValue({ id: ESTABLISHMENT_ID });
    prisma.discountCode.findFirst.mockResolvedValue(null);

    await expectAppError(
      service.create(ESTABLISHMENT_ID, {
        name: FOREIGN_PROMOTION_NAME,
        discountCodeId: OTHER_CODE_ID,
      }),
      400,
      'PROMOTION_DISCOUNT_CODE_INVALID',
    );
    expect(prisma.promotion.create).not.toHaveBeenCalled();
  });

  it('rechaza una cancha de otra sede', async () => {
    const { service, prisma } = buildService();
    prisma.establishment.findUnique.mockResolvedValue({ id: ESTABLISHMENT_ID });
    prisma.space.findFirst.mockResolvedValue(null);

    await expectAppError(
      service.create(ESTABLISHMENT_ID, {
        name: SHORT_PROMOTION_NAME,
        spaceId: SPACE_ID,
      }),
      400,
      'PROMOTION_SPACE_INVALID',
    );
  });

  it('al editar asocia un código válido de la misma sede', async () => {
    const { service, prisma } = buildService();
    prisma.establishment.findUnique.mockResolvedValue({ id: ESTABLISHMENT_ID });
    prisma.promotion.findFirst.mockResolvedValue({
      id: PROMOTION_ID,
      name: PROMOTION_NAME,
      description: null,
      active: true,
      startsAt: null,
      endsAt: null,
    });
    prisma.discountCode.findFirst.mockResolvedValue({ id: CODE_ID });
    prisma.promotion.update.mockResolvedValue(promotionRow());

    await service.update(ESTABLISHMENT_ID, PROMOTION_ID, {
      discountCodeId: CODE_ID,
    });

    expect(prisma.discountCode.findFirst).toHaveBeenCalledWith({
      where: { id: CODE_ID, establishmentId: ESTABLISHMENT_ID },
      select: { id: true },
    });
    expect(prisma.promotion.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          discountCode: { connect: { id: CODE_ID } },
        }),
      }),
    );
  });

  it('al editar rechaza un código de otra sede', async () => {
    const { service, prisma } = buildService();
    prisma.establishment.findUnique.mockResolvedValue({ id: ESTABLISHMENT_ID });
    prisma.promotion.findFirst.mockResolvedValue({
      id: PROMOTION_ID,
      name: SHORT_PROMOTION_NAME,
      description: null,
      active: true,
      startsAt: null,
      endsAt: null,
    });
    prisma.discountCode.findFirst.mockResolvedValue(null);

    await expectAppError(
      service.update(ESTABLISHMENT_ID, PROMOTION_ID, {
        discountCodeId: OTHER_CODE_ID,
      }),
      400,
      'PROMOTION_DISCOUNT_CODE_INVALID',
    );
    expect(prisma.promotion.update).not.toHaveBeenCalled();
  });

  it('al editar con null desasocia el código', async () => {
    const { service, prisma } = buildService();
    prisma.establishment.findUnique.mockResolvedValue({ id: ESTABLISHMENT_ID });
    prisma.promotion.findFirst.mockResolvedValue({
      id: PROMOTION_ID,
      name: SHORT_PROMOTION_NAME,
      description: null,
      active: true,
      startsAt: null,
      endsAt: null,
    });
    prisma.promotion.update.mockResolvedValue(
      promotionRow({ discountCodeId: null, discountCode: null }),
    );

    await service.update(ESTABLISHMENT_ID, PROMOTION_ID, {
      discountCodeId: null,
    });

    expect(prisma.promotion.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ discountCode: { disconnect: true } }),
      }),
    );
  });

  it('responde 409 si el nombre ya existe en la sede', async () => {
    const { service, prisma } = buildService();
    prisma.establishment.findUnique.mockResolvedValue({ id: ESTABLISHMENT_ID });
    prisma.promotion.create.mockRejectedValue({ code: 'P2002' });

    await expectAppError(
      service.create(ESTABLISHMENT_ID, { name: PROMOTION_NAME }),
      409,
      'PROMOTION_NAME_EXISTS',
    );
  });
});

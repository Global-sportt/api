import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/prisma/prisma.service';
import type {
  CreatePromotionDto,
  UpdatePromotionDto,
} from './dto/promotion.dto';

const promotionSelect = {
  id: true,
  establishmentId: true,
  spaceId: true,
  discountCodeId: true,
  name: true,
  description: true,
  active: true,
  startsAt: true,
  endsAt: true,
  createdAt: true,
  updatedAt: true,
  space: { select: { id: true, name: true, slug: true } },
  discountCode: {
    select: { id: true, code: true, percentage: true, active: true, usedAt: true },
  },
} satisfies Prisma.PromotionSelect;

type PromotionRow = Prisma.PromotionGetPayload<{ select: typeof promotionSelect }>;

export interface PromotionResponse {
  id: string;
  establishmentId: string;
  name: string;
  description: string | null;
  active: boolean;
  startsAt: string | null;
  endsAt: string | null;
  space: { id: string; name: string; slug: string } | null;
  discountCode: {
    id: string;
    code: string;
    percentage: number;
    active: boolean;
    usedAt: string | null;
  } | null;
  createdAt: string;
  updatedAt: string;
}

const establishmentNotFound = (): AppError =>
  new AppError(
    404,
    'ESTABLISHMENT_NOT_FOUND',
    'El establecimiento no existe o no está activo.',
  );

const promotionNotFound = (): AppError =>
  new AppError(404, 'PROMOTION_NOT_FOUND', 'La promoción no existe.');

function validationError(field: string, message: string): AppError {
  return new AppError(400, 'VALIDATION_ERROR', message, [
    { field, constraints: ['validation'] },
  ]);
}

const invalidDiscountCode = (): AppError =>
  new AppError(
    400,
    'PROMOTION_DISCOUNT_CODE_INVALID',
    'El código de descuento debe existir y pertenecer a la misma sede.',
    [{ field: 'discountCodeId', constraints: ['sameEstablishment'] }],
  );

const invalidSpace = (): AppError =>
  new AppError(
    400,
    'PROMOTION_SPACE_INVALID',
    'La cancha debe pertenecer a la misma sede.',
    [{ field: 'spaceId', constraints: ['sameEstablishment'] }],
  );

function parseInstant(value: string, field: string): Date {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw validationError(field, `${field} no es una fecha válida.`);
  }
  return date;
}

function toPromotionResponse(row: PromotionRow): PromotionResponse {
  return {
    id: row.id,
    establishmentId: row.establishmentId,
    name: row.name,
    description: row.description,
    active: row.active,
    startsAt: row.startsAt ? row.startsAt.toISOString() : null,
    endsAt: row.endsAt ? row.endsAt.toISOString() : null,
    space: row.space
      ? { id: row.space.id, name: row.space.name, slug: row.space.slug }
      : null,
    discountCode: row.discountCode
      ? {
          id: row.discountCode.id,
          code: row.discountCode.code,
          percentage: row.discountCode.percentage,
          active: row.discountCode.active,
          usedAt: row.discountCode.usedAt
            ? row.discountCode.usedAt.toISOString()
            : null,
        }
      : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

@Injectable()
export class PromotionsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(establishmentId: string): Promise<PromotionResponse[]> {
    await this.requireEstablishment(establishmentId);

    const rows = await this.prisma.promotion.findMany({
      where: { establishmentId },
      orderBy: [{ active: 'desc' }, { createdAt: 'desc' }],
      select: promotionSelect,
    });

    return rows.map(toPromotionResponse);
  }

  /**
   * Alta de promoción. El código de descuento se asocia solo si es de la misma
   * sede: es la regla de aislamiento multi-sede, no un simple FK.
   */
  async create(
    establishmentId: string,
    dto: CreatePromotionDto,
  ): Promise<PromotionResponse> {
    await this.requireEstablishment(establishmentId);

    const name = dto.name.trim();
    if (!name) {
      throw validationError('name', 'El nombre de la promoción es obligatorio.');
    }

    if (dto.spaceId !== undefined) {
      await assertSpaceOfEstablishment(
        this.prisma,
        establishmentId,
        dto.spaceId,
      );
    }
    if (dto.discountCodeId !== undefined) {
      await assertDiscountCodeOfEstablishment(
        this.prisma,
        establishmentId,
        dto.discountCodeId,
      );
    }

    const startsAt = dto.startsAt ? parseInstant(dto.startsAt, 'startsAt') : null;
    const endsAt = dto.endsAt ? parseInstant(dto.endsAt, 'endsAt') : null;
    assertWindow(startsAt, endsAt);

    try {
      const row = await this.prisma.promotion.create({
        data: {
          establishmentId,
          name,
          description: dto.description?.trim() ?? null,
          spaceId: dto.spaceId ?? null,
          discountCodeId: dto.discountCodeId ?? null,
          active: dto.active ?? true,
          startsAt,
          endsAt,
        },
        select: promotionSelect,
      });
      return toPromotionResponse(row);
    } catch (error) {
      if (isUniqueConstraintViolation(error)) {
        throw promotionNameConflict(name);
      }
      throw error;
    }
  }

  async update(
    establishmentId: string,
    promotionId: string,
    dto: UpdatePromotionDto,
  ): Promise<PromotionResponse> {
    await this.requireEstablishment(establishmentId);

    const current = await this.prisma.promotion.findFirst({
      where: { id: promotionId, establishmentId },
      select: {
        id: true,
        name: true,
        description: true,
        active: true,
        startsAt: true,
        endsAt: true,
      },
    });
    if (!current) throw promotionNotFound();

    const data = await buildPromotionUpdate(
      this.prisma,
      establishmentId,
      current,
      dto,
    );

    try {
      const row = await this.prisma.promotion.update({
        where: { id: promotionId },
        data,
        select: promotionSelect,
      });
      return toPromotionResponse(row);
    } catch (error) {
      if (isUniqueConstraintViolation(error)) {
        throw promotionNameConflict(
          typeof data.name === 'string' ? data.name : current.name,
        );
      }
      throw error;
    }
  }

  private async requireEstablishment(establishmentId: string): Promise<void> {
    const establishment = await this.prisma.establishment.findUnique({
      where: { id: establishmentId },
      select: { id: true },
    });
    if (!establishment) throw establishmentNotFound();
  }
}

function assertWindow(startsAt: Date | null, endsAt: Date | null): void {
  if (startsAt && endsAt && endsAt.getTime() <= startsAt.getTime()) {
    throw validationError('endsAt', 'endsAt debe ser posterior a startsAt.');
  }
}

function promotionNameConflict(name: string): AppError {
  return new AppError(
    409,
    'PROMOTION_NAME_EXISTS',
    `La promoción ${name} ya existe en esta sede.`,
  );
}

function isUniqueConstraintViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

/**
 * Traduce el PATCH de la promoción a `data` de Prisma.
 *
 * Sólo escribe los campos presentes en el DTO; `spaceId`/`discountCodeId`
 * aceptan `null` para desasociar, y la ventana resultante se valida contra el
 * valor vigente para que un cambio de una sola fecha no invierta el rango.
 * Las referencias se comprueban contra la misma sede antes de conectarlas.
 */
async function buildPromotionUpdate(
  prisma: PrismaService,
  establishmentId: string,
  current: { startsAt: Date | null; endsAt: Date | null },
  dto: UpdatePromotionDto,
): Promise<Prisma.PromotionUpdateInput> {
  const data: Prisma.PromotionUpdateInput = {};

  if (dto.name !== undefined) {
    const name = dto.name.trim();
    if (!name) {
      throw validationError('name', 'El nombre de la promoción es obligatorio.');
    }
    data.name = name;
  }

  if (dto.description !== undefined) {
    data.description = dto.description ? dto.description.trim() : null;
  }

  if (dto.active !== undefined) {
    data.active = dto.active;
  }

  if (dto.spaceId !== undefined && dto.spaceId !== null) {
    await assertSpaceOfEstablishment(prisma, establishmentId, dto.spaceId);
  }
  if (dto.spaceId !== undefined) {
    data.space = dto.spaceId
      ? { connect: { id: dto.spaceId } }
      : { disconnect: true };
  }

  if (dto.discountCodeId !== undefined && dto.discountCodeId !== null) {
    await assertDiscountCodeOfEstablishment(
      prisma,
      establishmentId,
      dto.discountCodeId,
    );
  }
  if (dto.discountCodeId !== undefined) {
    data.discountCode = dto.discountCodeId
      ? { connect: { id: dto.discountCodeId } }
      : { disconnect: true };
  }

  const startsAt =
    dto.startsAt === undefined
      ? current.startsAt
      : dto.startsAt === null
        ? null
        : parseInstant(dto.startsAt, 'startsAt');
  const endsAt =
    dto.endsAt === undefined
      ? current.endsAt
      : dto.endsAt === null
        ? null
        : parseInstant(dto.endsAt, 'endsAt');
  assertWindow(startsAt, endsAt);

  if (dto.startsAt !== undefined) data.startsAt = startsAt;
  if (dto.endsAt !== undefined) data.endsAt = endsAt;

  return data;
}

async function assertSpaceOfEstablishment(
  prisma: PrismaService,
  establishmentId: string,
  spaceId: string,
): Promise<void> {
  const space = await prisma.space.findFirst({
    where: { id: spaceId, establishmentId },
    select: { id: true },
  });
  if (!space) throw invalidSpace();
}

/**
 * El código debe existir en la misma sede. Mismo error si no existe o es de
 * otra sede, para no revelar códigos ajenos.
 */
async function assertDiscountCodeOfEstablishment(
  prisma: PrismaService,
  establishmentId: string,
  discountCodeId: string,
): Promise<void> {
  const code = await prisma.discountCode.findFirst({
    where: { id: discountCodeId, establishmentId },
    select: { id: true },
  });
  if (!code) throw invalidDiscountCode();
}

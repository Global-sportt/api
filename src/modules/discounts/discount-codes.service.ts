import { Injectable } from '@nestjs/common';
import { EstablishmentStatus, Prisma } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/prisma/prisma.service';
import type { CreateDiscountCodeDto } from './dto/create-discount-code.dto';
import {
  DISCOUNT_CODE_PATTERN,
  applyDiscount,
  discountCodeConflict,
  discountCodeNotApplicable,
  discountCodeNotFound,
  isDiscountCodeRedeemable,
  isValidDiscountPercentage,
  normalizeDiscountCode,
  type DiscountAmounts,
  type DiscountCodeState,
} from './discount-code';

const discountCodeSelect = {
  id: true,
  establishmentId: true,
  code: true,
  percentage: true,
  validFrom: true,
  validUntil: true,
  active: true,
  usedAt: true,
  bookingId: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.DiscountCodeSelect;

type DiscountCodeRow = Prisma.DiscountCodeGetPayload<{
  select: typeof discountCodeSelect;
}>;

export interface DiscountCodeResponse {
  id: string;
  establishmentId: string;
  code: string;
  percentage: number;
  validFrom: string;
  validUntil: string;
  active: boolean;
  usedAt: string | null;
  usedByBookingId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PublicDiscountCodeResponse {
  code: string;
  percentage: number;
  validFrom: string;
  validUntil: string;
}

export interface RedeemableDiscountCode {
  id: string;
  code: string;
  percentage: number;
  amounts: DiscountAmounts;
}

const establishmentNotFound = (): AppError =>
  new AppError(
    404,
    'ESTABLISHMENT_NOT_FOUND',
    'El establecimiento no existe o no está activo.',
  );

function validationError(field: string, message: string): AppError {
  return new AppError(400, 'VALIDATION_ERROR', message, [
    { field, constraints: ['validation'] },
  ]);
}

function toDiscountCodeResponse(row: DiscountCodeRow): DiscountCodeResponse {
  return {
    id: row.id,
    establishmentId: row.establishmentId,
    code: row.code,
    percentage: row.percentage,
    validFrom: row.validFrom.toISOString(),
    validUntil: row.validUntil.toISOString(),
    active: row.active,
    usedAt: row.usedAt ? row.usedAt.toISOString() : null,
    usedByBookingId: row.bookingId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function parseInstant(value: string, field: string): Date {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw validationError(field, `${field} no es una fecha válida.`);
  }
  return date;
}

@Injectable()
export class DiscountCodesService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Alta del código por parte del dueño/administrador de la sede. El código es
   * único por sede y se normaliza a mayúsculas, así que `verano10` y
   * `VERANO10` son el mismo código.
   */
  async create(
    establishmentId: string,
    actorId: string,
    dto: CreateDiscountCodeDto,
  ): Promise<DiscountCodeResponse> {
    await this.requireEstablishment(establishmentId);

    const code = normalizeDiscountCode(dto.code);
    if (!DISCOUNT_CODE_PATTERN.test(code)) {
      throw validationError(
        'code',
        'El código debe empezar por letra o número y solo admite letras, números, guiones y guiones bajos.',
      );
    }
    if (!isValidDiscountPercentage(dto.percentage)) {
      throw validationError(
        'percentage',
        'El porcentaje debe ser un entero mayor que 0 y hasta 100.',
      );
    }

    const validFrom = parseInstant(dto.validFrom, 'validFrom');
    const validUntil = parseInstant(dto.validUntil, 'validUntil');
    if (validUntil.getTime() <= validFrom.getTime()) {
      throw validationError(
        'validUntil',
        'validUntil debe ser posterior a validFrom.',
      );
    }

    try {
      const row = await this.prisma.discountCode.create({
        data: {
          establishmentId,
          code,
          percentage: dto.percentage,
          validFrom,
          validUntil,
          createdByUserId: actorId,
        },
        select: discountCodeSelect,
      });
      return toDiscountCodeResponse(row);
    } catch (error) {
      if (isUniqueConstraintViolation(error)) {
        throw discountCodeConflict(code);
      }
      throw error;
    }
  }

  async list(establishmentId: string): Promise<DiscountCodeResponse[]> {
    await this.requireEstablishment(establishmentId);

    const rows = await this.prisma.discountCode.findMany({
      where: { establishmentId },
      orderBy: [{ createdAt: 'desc' }],
      select: discountCodeSelect,
    });

    return rows.map(toDiscountCodeResponse);
  }

  /**
   * Corta la vigencia sin borrar el código: el historial de una reserva que ya
   * lo consumió debe seguir explicando su descuento. Es idempotente.
   */
  async deactivate(
    establishmentId: string,
    discountCodeId: string,
  ): Promise<DiscountCodeResponse> {
    await this.requireEstablishment(establishmentId);

    const updated = await this.prisma.discountCode.updateMany({
      where: { id: discountCodeId, establishmentId },
      data: { active: false },
    });

    if (updated.count === 0) {
      throw discountCodeNotFound();
    }

    const row = await this.prisma.discountCode.findUniqueOrThrow({
      where: { id: discountCodeId },
      select: discountCodeSelect,
    });
    return toDiscountCodeResponse(row);
  }

  /**
   * Vista previa pública para que el frontend muestre el precio con descuento
   * antes de reservar. Un código inexistente, vencido, desactivado, usado o de
   * otra sede responde exactamente el mismo 404.
   */
  async preview(
    establishmentSlug: string,
    rawCode: string,
  ): Promise<PublicDiscountCodeResponse> {
    const code = normalizeDiscountCode(rawCode);
    if (!DISCOUNT_CODE_PATTERN.test(code)) {
      throw discountCodeNotFound();
    }

    const establishment = await this.prisma.establishment.findFirst({
      where: { slug: establishmentSlug, status: EstablishmentStatus.active },
      select: { id: true },
    });
    if (!establishment) {
      throw establishmentNotFound();
    }

    const row = await this.prisma.discountCode.findUnique({
      where: {
        establishmentId_code: {
          establishmentId: establishment.id,
          code,
        },
      },
      select: {
        establishmentId: true,
        code: true,
        percentage: true,
        validFrom: true,
        validUntil: true,
        active: true,
        usedAt: true,
      },
    });

    if (!isDiscountCodeRedeemable(row, establishment.id)) {
      throw discountCodeNotFound();
    }

    return {
      code: row.code,
      percentage: row.percentage,
      validFrom: row.validFrom.toISOString(),
      validUntil: row.validUntil.toISOString(),
    };
  }

  /**
   * Lectura previa al alta de la reserva: falla rápido y con el mismo error
   * genérico. La autoridad final sigue siendo el UPDATE condicional de
   * `claimForBooking`.
   */
  async resolveForBooking(
    establishmentId: string,
    rawCode: string,
    baseMinor: bigint,
  ): Promise<RedeemableDiscountCode> {
    const code = normalizeDiscountCode(rawCode);
    if (!DISCOUNT_CODE_PATTERN.test(code)) {
      throw discountCodeNotApplicable();
    }

    const row = await this.prisma.discountCode.findUnique({
      where: { establishmentId_code: { establishmentId, code } },
      select: {
        id: true,
        establishmentId: true,
        code: true,
        percentage: true,
        validFrom: true,
        validUntil: true,
        active: true,
        usedAt: true,
      },
    });

    if (!isDiscountCodeRedeemable(row, establishmentId)) {
      throw discountCodeNotApplicable();
    }

    return {
      id: row.id,
      code: row.code,
      percentage: row.percentage,
      amounts: applyDiscount(baseMinor, row.percentage),
    };
  }

  /**
   * Reclamo atómico dentro de la transacción que inserta la reserva.
   *
   * El UPDATE solo afecta una fila si el código sigue libre, vigente y en la
   * misma sede. Dos peticiones concurrentes con el mismo código se serializan
   * en la fila: la segunda ve `booking_id` ya escrito, no afecta filas y su
   * transacción completa se revierte, así que nunca hay dos reservas
   * descontadas con el mismo código.
   */
  async claimForBooking(
    tx: Prisma.TransactionClient,
    params: {
      discountCodeId: string;
      establishmentId: string;
      bookingId: string;
      percentage: number;
    },
  ): Promise<void> {
    const rows = await tx.$queryRaw<Array<{ percentage: number }>>`
      UPDATE "discount_codes"
         SET "booking_id" = ${params.bookingId}::uuid,
             "used_at" = NOW(),
             "updated_at" = NOW()
       WHERE "id" = ${params.discountCodeId}::uuid
         AND "establishment_id" = ${params.establishmentId}::uuid
         AND "active" = true
         AND "booking_id" IS NULL
         AND "valid_from" <= NOW()
         AND "valid_until" >= NOW()
      RETURNING "percentage"
    `;

    if (rows.length !== 1 || rows[0].percentage !== params.percentage) {
      throw discountCodeNotApplicable();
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

/** Exposed for the promotion service, which validates the same rule. */
export type { DiscountCodeState };

function isUniqueConstraintViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

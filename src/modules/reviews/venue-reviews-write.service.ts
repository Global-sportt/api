import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/prisma/prisma.service';
import { requireActiveEstablishment } from '@/modules/establishments/active-establishment';
import { VENUE_REVIEW_MAX_COMMENT } from './dto/save-venue-review.dto';
import type { SaveVenueReviewDto } from './dto/save-venue-review.dto';
import { hasCompletedBooking } from './venue-review-eligibility';
import {
  REVIEW_SELECT,
  toVenueReview,
  type ReviewRow,
} from './venue-review-row';
import { venueRating } from './venue-rating-summary';
import type { MyVenueReviewResponse, VenueRating } from './venue-reviews.types';

const MIN_RATING = 1;
const MAX_RATING = 5;

/**
 * Alta y actualización de la reseña propia.
 *
 * Hay una sola reseña por persona y sede: guardar otra vez actualiza la misma
 * fila (`upsert` por `establishment_id` + `author_id`) y recalcula el promedio.
 * Solo califica quien tiene al menos una reserva completada en la sede; el
 * resto recibe 403 `REVIEW_NOT_ELIGIBLE` sin escribir nada.
 */
@Injectable()
export class VenueReviewsWriteService {
  constructor(private readonly prisma: PrismaService) {}

  async save(
    userId: string,
    establishmentId: string,
    dto: SaveVenueReviewDto,
  ): Promise<MyVenueReviewResponse> {
    // Defensa en profundidad: el DTO ya valida, pero un servicio llamado desde
    // otro módulo no debe poder guardar estrellas fuera de rango.
    const rating = normalizeRating(dto.rating);
    const comment = normalizeComment(dto.comment);

    await requireActiveEstablishment(this.prisma, { id: establishmentId });

    const eligible = await hasCompletedBooking(
      this.prisma,
      userId,
      establishmentId,
    );

    if (!eligible) {
      throw new AppError(
        403,
        'REVIEW_NOT_ELIGIBLE',
        'Solo puedes calificar una sede donde ya completaste una reserva.',
      );
    }

    // La reseña y su promedio se escriben y se leen en la misma transacción: si
    // el agregado falla, no queda guardada una reseña que el PUT reportó como
    // fallida (ni un comentario nuevo publicado sin promedio).
    const { saved, summary } = await this.writeWithSummary(
      establishmentId,
      userId,
      rating,
      comment,
    );

    return {
      review: toVenueReview(saved),
      canReview: true,
      ratingAverage: summary.average,
      ratingCount: summary.count,
    };
  }

  /**
   * Guarda la reseña propia y lee el promedio en una sola transacción.
   *
   * La selección viaja con `author.profile`, así que Prisma no puede usar el
   * `upsert` nativo: consulta antes de decidir entre crear y actualizar. Si dos
   * primeros guardados del mismo usuario y sede se cruzan, el segundo choca con
   * la clave única (`P2002`) cuando la fila ya existe; la transacción se
   * descarta y se repite como actualización para que los dos guardados terminen
   * en la misma reseña. El reintento abre una transacción nueva a propósito: en
   * PostgreSQL un error de clave única deja abortada la que lo sufrió.
   */
  private async writeWithSummary(
    establishmentId: string,
    authorId: string,
    rating: number,
    comment: string | null,
  ): Promise<SavedReview> {
    try {
      return await this.prisma.$transaction((tx) =>
        this.upsertAndSummarize(tx, establishmentId, authorId, rating, comment),
      );
    } catch (error) {
      if (!isReviewKeyCollision(error)) throw error;
      return this.prisma.$transaction((tx) =>
        this.updateAndSummarize(tx, establishmentId, authorId, rating, comment),
      );
    }
  }

  private async upsertAndSummarize(
    tx: Prisma.TransactionClient,
    establishmentId: string,
    authorId: string,
    rating: number,
    comment: string | null,
  ): Promise<SavedReview> {
    const saved = await tx.establishmentReview.upsert({
      where: { establishmentId_authorId: { establishmentId, authorId } },
      create: { establishmentId, authorId, rating, comment },
      update: { rating, comment },
      select: REVIEW_SELECT,
    });

    return { saved, summary: await venueRating(tx, establishmentId) };
  }

  private async updateAndSummarize(
    tx: Prisma.TransactionClient,
    establishmentId: string,
    authorId: string,
    rating: number,
    comment: string | null,
  ): Promise<SavedReview> {
    const saved = await tx.establishmentReview.update({
      where: { establishmentId_authorId: { establishmentId, authorId } },
      data: { rating, comment },
      select: REVIEW_SELECT,
    });

    return { saved, summary: await venueRating(tx, establishmentId) };
  }
}

/** Reseña guardada con el promedio que la acompaña en la respuesta. */
interface SavedReview {
  saved: ReviewRow;
  summary: VenueRating;
}

/**
 * Prisma reporta la violación de la clave (sede, autor) como `P2002`. Se
 * comprueba de forma estructural para que los dobles de prueba puedan lanzar
 * el mismo código sin una instancia real del cliente.
 */
function isReviewKeyCollision(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'P2002';
}

function normalizeRating(value: number): number {
  if (!Number.isInteger(value) || value < MIN_RATING || value > MAX_RATING) {
    throw validationError(
      'rating',
      `rating debe ser un entero entre ${MIN_RATING} y ${MAX_RATING}.`,
    );
  }
  return value;
}

function normalizeComment(value: string | undefined): string | null {
  if (value === undefined || value === null) return null;

  const comment = value.trim();
  const length = countCodePoints(comment);
  if (length === 0) return null;

  if (length > VENUE_REVIEW_MAX_COMMENT) {
    throw validationError(
      'comment',
      `comment no puede superar ${VENUE_REVIEW_MAX_COMMENT} caracteres.`,
    );
  }

  return comment;
}

/**
 * Cuenta puntos de código, no unidades UTF-16: el `@MaxLength` del DTO cuenta
 * un emoji como un carácter y esta comprobación debe admitir lo mismo.
 */
function countCodePoints(value: string): number {
  return [...value].length;
}

function validationError(field: string, message: string): AppError {
  return new AppError(400, 'VALIDATION_ERROR', message, [
    { field, constraints: [message] },
  ]);
}

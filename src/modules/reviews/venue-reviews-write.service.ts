import { Injectable } from '@nestjs/common';
import { EstablishmentStatus } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/prisma/prisma.service';
import { VENUE_REVIEW_MAX_COMMENT } from './dto/save-venue-review.dto';
import type { SaveVenueReviewDto } from './dto/save-venue-review.dto';
import { hasCompletedBooking } from './venue-review-eligibility';
import { REVIEW_SELECT, toVenueReview } from './venue-review-row';
import { venueRating } from './venue-rating-summary';
import type { MyVenueReviewResponse } from './venue-reviews.types';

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

    const establishment = await this.prisma.establishment.findUnique({
      where: { id: establishmentId },
      select: { id: true, status: true },
    });

    if (!establishment || establishment.status !== EstablishmentStatus.active) {
      throw new AppError(
        404,
        'ESTABLISHMENT_NOT_FOUND',
        'El establecimiento no existe o no está disponible.',
      );
    }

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

    const saved = await this.prisma.establishmentReview.upsert({
      where: {
        establishmentId_authorId: { establishmentId, authorId: userId },
      },
      create: { establishmentId, authorId: userId, rating, comment },
      update: { rating, comment },
      select: REVIEW_SELECT,
    });

    const summary = await venueRating(this.prisma, establishmentId);

    return {
      review: toVenueReview(saved),
      canReview: true,
      ratingAverage: summary.average,
      ratingCount: summary.count,
    };
  }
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
  if (comment.length === 0) return null;

  if (comment.length > VENUE_REVIEW_MAX_COMMENT) {
    throw validationError(
      'comment',
      `comment no puede superar ${VENUE_REVIEW_MAX_COMMENT} caracteres.`,
    );
  }

  return comment;
}

function validationError(field: string, message: string): AppError {
  return new AppError(400, 'VALIDATION_ERROR', message, [
    { field, constraints: [message] },
  ]);
}

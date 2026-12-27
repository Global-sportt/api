import { Injectable } from '@nestjs/common';
import { EstablishmentStatus, Prisma } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/prisma/prisma.service';
import {
  VENUE_REVIEWS_DEFAULT_LIMIT,
  VENUE_REVIEWS_MAX_LIMIT,
} from './dto/list-venue-reviews-query.dto';
import type { ListVenueReviewsQueryDto } from './dto/list-venue-reviews-query.dto';
import { hasCompletedBooking } from './venue-review-eligibility';
import {
  decodeVenueReviewListCursor,
  encodeVenueReviewListCursor,
} from './venue-review-list-cursor';
import { REVIEW_SELECT, toVenueReview } from './venue-review-row';
import { venueRating } from './venue-rating-summary';
import type {
  MyVenueReviewResponse,
  VenueReviewPage,
} from './venue-reviews.types';

/**
 * Lectura de reseñas de sede.
 *
 * La lista pública solo existe para sedes activas: un slug inexistente o una
 * sede suspendida responden el mismo 404, sin revelar el motivo. Cada página
 * incluye el promedio vigente para que el portal no tenga que pedirlo aparte.
 */
@Injectable()
export class VenueReviewsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Reseñas públicas de una sede activa, de la más reciente a la más antigua. */
  async listPublicBySlug(
    slug: string,
    query: ListVenueReviewsQueryDto = {},
  ): Promise<VenueReviewPage> {
    const establishment = await this.prisma.establishment.findUnique({
      where: { slug },
      select: { id: true, status: true },
    });

    if (!establishment || establishment.status !== EstablishmentStatus.active) {
      throw establishmentNotFound();
    }

    const limit = clampLimit(query.limit);
    const cursor = query.cursor
      ? decodeVenueReviewListCursor(query.cursor)
      : undefined;

    const rows = await this.prisma.establishmentReview.findMany({
      where: {
        establishmentId: establishment.id,
        ...(cursor ? { OR: cursorFilters(cursor) } : {}),
      },
      select: REVIEW_SELECT,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });

    const rating = await venueRating(this.prisma, establishment.id);
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    return {
      items: page.map(toVenueReview),
      nextCursor:
        hasMore && last
          ? encodeVenueReviewListCursor({
              createdAt: last.createdAt.toISOString(),
              id: last.id,
            })
          : null,
      hasMore,
      ratingAverage: rating.average,
      ratingCount: rating.count,
    };
  }

  /**
   * Reseña propia de la sede y si la persona ya puede calificar.
   *
   * `canReview` es verdadero con al menos una reserva completada en la sede;
   * una sede inexistente o inactiva responde 404 igual que en la ruta pública.
   */
  async getMyReview(
    userId: string,
    establishmentId: string,
  ): Promise<MyVenueReviewResponse> {
    const establishment = await this.prisma.establishment.findUnique({
      where: { id: establishmentId },
      select: { id: true, status: true },
    });

    if (!establishment || establishment.status !== EstablishmentStatus.active) {
      throw establishmentNotFound();
    }

    const [review, rating, canReview] = await Promise.all([
      this.prisma.establishmentReview.findUnique({
        where: {
          establishmentId_authorId: { establishmentId, authorId: userId },
        },
        select: REVIEW_SELECT,
      }),
      venueRating(this.prisma, establishmentId),
      hasCompletedBooking(this.prisma, userId, establishmentId),
    ]);

    return {
      review: review ? toVenueReview(review) : null,
      canReview,
      ratingAverage: rating.average,
      ratingCount: rating.count,
    };
  }
}

function establishmentNotFound(): AppError {
  return new AppError(
    404,
    'ESTABLISHMENT_NOT_FOUND',
    'El establecimiento no existe o no está disponible.',
  );
}

/** Condición de la página siguiente sobre `(createdAt, id)` descendente. */
function cursorFilters(cursor: {
  createdAt: string;
  id: string;
}): Prisma.EstablishmentReviewWhereInput[] {
  const createdAt = new Date(cursor.createdAt);

  return [
    { createdAt: { lt: createdAt } },
    { createdAt, id: { lt: cursor.id } },
  ];
}

function clampLimit(value: number | undefined): number {
  if (!value || Number.isNaN(value)) return VENUE_REVIEWS_DEFAULT_LIMIT;
  return Math.min(Math.max(Math.trunc(value), 1), VENUE_REVIEWS_MAX_LIMIT);
}

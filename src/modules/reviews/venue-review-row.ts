import type { Prisma } from '@prisma/client';
import { publicReviewerName } from './venue-review-author';
import type { VenueReview } from './venue-reviews.types';

/**
 * Proyección de una reseña.
 *
 * Del autor solo viaja el perfil mínimo para armar el nombre público; el
 * `authorId` no se selecciona, así que no puede filtrarse a la respuesta.
 */
export const REVIEW_SELECT = {
  id: true,
  rating: true,
  comment: true,
  createdAt: true,
  updatedAt: true,
  author: {
    select: {
      profile: {
        select: { displayName: true, firstName: true, lastName: true },
      },
    },
  },
} satisfies Prisma.EstablishmentReviewSelect;

export type ReviewRow = Prisma.EstablishmentReviewGetPayload<{
  select: typeof REVIEW_SELECT;
}>;

export function toVenueReview(row: ReviewRow): VenueReview {
  return {
    id: row.id,
    rating: row.rating,
    comment: row.comment,
    authorName: publicReviewerName(row.author?.profile ?? null),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

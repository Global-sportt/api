import { EstablishmentStatus } from '@prisma/client';
import type { PrismaService } from '@/prisma/prisma.service';
import { VenueReviewsService } from '@/modules/reviews/venue-reviews.service';
import {
  ACTIVE_ESTABLISHMENT,
  AUTHOR_ID,
  COMPLETED_BOOKING,
  COMPLETED_BOOKING_STATUS,
  CREATED_AT,
  DEFAULT_PAGE_TAKE,
  ESTABLISHMENT_ID,
  ESTABLISHMENT_NOT_FOUND_ERROR,
  PAGE_CURSOR,
  PAGE_LIMIT,
  PAGE_ONE_IDS,
  PAGE_TAKE,
  PAGED_ROWS,
  PENDING_ESTABLISHMENT,
  PUBLISHED_TOP_REVIEW,
  REVIEW_ID,
  ROW_B,
  SAVED_AGGREGATE,
  SAVED_RATING_AVERAGE,
  SAVED_RATING_COUNT,
  SUSPENDED_ESTABLISHMENT,
  TOP_RATING,
  TOP_REVIEW_ROW,
  VENUE_SLUG,
} from './mocks/venue-review-fixtures';

function build(
  options: {
    establishment?: { id: string; status: EstablishmentStatus } | null;
    reviews?: unknown[];
    ownReview?: unknown;
    aggregate?: unknown[];
    completedBooking?: { id: string } | null;
  } = {},
) {
  const prisma = {
    establishment: {
      findUnique: jest
        .fn()
        .mockResolvedValue(
          options.establishment === undefined
            ? ACTIVE_ESTABLISHMENT
            : options.establishment,
        ),
    },
    establishmentReview: {
      findMany: jest.fn().mockResolvedValue(options.reviews ?? []),
      findUnique: jest.fn().mockResolvedValue(options.ownReview ?? null),
      groupBy: jest.fn().mockResolvedValue(options.aggregate ?? []),
    },
    booking: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          options.completedBooking === undefined
            ? COMPLETED_BOOKING
            : options.completedBooking,
        ),
    },
  };

  return {
    service: new VenueReviewsService(prisma as unknown as PrismaService),
    prisma,
  };
}

describe('VenueReviewsService.listPublicBySlug', () => {
  it('publica la reseña con nombre presentable y el promedio de la sede', async () => {
    const { service, prisma } = build({
      reviews: [TOP_REVIEW_ROW],
      aggregate: [SAVED_AGGREGATE],
    });

    await expect(service.listPublicBySlug(VENUE_SLUG, {})).resolves.toEqual({
      items: [PUBLISHED_TOP_REVIEW],
      nextCursor: null,
      hasMore: false,
      ratingAverage: SAVED_RATING_AVERAGE,
      ratingCount: SAVED_RATING_COUNT,
    });
    expect(prisma.establishmentReview.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { establishmentId: ESTABLISHMENT_ID },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: DEFAULT_PAGE_TAKE,
      }),
    );
  });

  it('pagina con cursor y marca hasMore cuando sobran reseñas', async () => {
    const { service, prisma } = build({ reviews: PAGED_ROWS });

    const page = await service.listPublicBySlug(VENUE_SLUG, {
      limit: PAGE_LIMIT,
    });

    expect(page.items.map((item) => item.id)).toEqual(PAGE_ONE_IDS);
    expect(page.hasMore).toBe(true);
    expect(page.nextCursor).toBe(PAGE_CURSOR);
    expect(prisma.establishmentReview.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: PAGE_TAKE }),
    );
  });

  it('aplica la condición del cursor sobre fecha e id', async () => {
    const { service, prisma } = build({ reviews: [] });

    await service.listPublicBySlug(VENUE_SLUG, { cursor: PAGE_CURSOR });

    expect(prisma.establishmentReview.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          establishmentId: ESTABLISHMENT_ID,
          OR: [
            { createdAt: { lt: CREATED_AT } },
            { createdAt: CREATED_AT, id: { lt: ROW_B } },
          ],
        },
      }),
    );
  });

  it('sin reseñas publica promedio nulo y conteo cero', async () => {
    const { service } = build();

    await expect(
      service.listPublicBySlug(VENUE_SLUG, {}),
    ).resolves.toMatchObject({
      items: [],
      ratingAverage: null,
      ratingCount: 0,
    });
  });

  it('responde 404 si la sede no existe o no está activa', async () => {
    const missing = build({ establishment: null });
    await expect(
      missing.service.listPublicBySlug(VENUE_SLUG),
    ).rejects.toMatchObject(ESTABLISHMENT_NOT_FOUND_ERROR);

    const suspended = build({ establishment: SUSPENDED_ESTABLISHMENT });
    await expect(
      suspended.service.listPublicBySlug(VENUE_SLUG),
    ).rejects.toMatchObject(ESTABLISHMENT_NOT_FOUND_ERROR);
  });
});

describe('VenueReviewsService.getMyReview', () => {
  it('devuelve la reseña propia con la elegibilidad y el promedio', async () => {
    const { service, prisma } = build({
      ownReview: TOP_REVIEW_ROW,
      aggregate: [SAVED_AGGREGATE],
    });

    await expect(
      service.getMyReview(AUTHOR_ID, ESTABLISHMENT_ID),
    ).resolves.toMatchObject({
      review: { id: REVIEW_ID, rating: TOP_RATING },
      canReview: true,
      ratingAverage: SAVED_RATING_AVERAGE,
      ratingCount: SAVED_RATING_COUNT,
    });
    expect(prisma.establishmentReview.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          establishmentId_authorId: {
            establishmentId: ESTABLISHMENT_ID,
            authorId: AUTHOR_ID,
          },
        },
      }),
    );
    expect(prisma.booking.findFirst).toHaveBeenCalledWith({
      where: {
        playerId: AUTHOR_ID,
        establishmentId: ESTABLISHMENT_ID,
        status: COMPLETED_BOOKING_STATUS,
        matchSchedule: { is: null },
      },
      select: { id: true },
    });
  });

  it('sin reserva completada ni reseña previa responde con valores vacíos', async () => {
    const { service } = build({ completedBooking: null });

    await expect(
      service.getMyReview(AUTHOR_ID, ESTABLISHMENT_ID),
    ).resolves.toEqual({
      review: null,
      canReview: false,
      ratingAverage: null,
      ratingCount: 0,
    });
  });

  it('responde 404 si la sede no está activa', async () => {
    const { service } = build({ establishment: PENDING_ESTABLISHMENT });

    await expect(
      service.getMyReview(AUTHOR_ID, ESTABLISHMENT_ID),
    ).rejects.toMatchObject(ESTABLISHMENT_NOT_FOUND_ERROR);
  });
});

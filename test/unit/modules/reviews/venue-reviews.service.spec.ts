import { EstablishmentStatus } from '@prisma/client';
import type { PrismaService } from '@/prisma/prisma.service';
import { encodeVenueReviewListCursor } from '@/modules/reviews/venue-review-list-cursor';
import { VenueReviewsService } from '@/modules/reviews/venue-reviews.service';

const CREATED = new Date('2026-12-20T14:00:00.000Z');
const UPDATED = new Date('2026-12-21T09:30:00.000Z');
const SLUG = 'sede-norte';
const ESTABLISHMENT_ID = '11111111-1111-4111-8111-111111111111';
const REVIEW_ID = '22222222-2222-4222-8222-222222222222';
const ROW_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ROW_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ROW_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function reviewRow(overrides: Record<string, unknown> = {}) {
  return {
    id: REVIEW_ID,
    rating: 5,
    comment: 'Excelente atención',
    createdAt: CREATED,
    updatedAt: UPDATED,
    author: {
      profile: {
        displayName: 'Ana Restrepo',
        firstName: 'Ana',
        lastName: 'Restrepo',
      },
    },
    ...overrides,
  };
}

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
            ? { id: ESTABLISHMENT_ID, status: EstablishmentStatus.active }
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
            ? { id: 'booking-1' }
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
      reviews: [reviewRow()],
      aggregate: [
        {
          establishmentId: ESTABLISHMENT_ID,
          _avg: { rating: 4.5 },
          _count: { rating: 2 },
        },
      ],
    });

    await expect(service.listPublicBySlug(SLUG, {})).resolves.toEqual({
      items: [
        {
          id: REVIEW_ID,
          rating: 5,
          comment: 'Excelente atención',
          authorName: 'Ana R.',
          createdAt: CREATED.toISOString(),
          updatedAt: UPDATED.toISOString(),
        },
      ],
      nextCursor: null,
      hasMore: false,
      ratingAverage: 4.5,
      ratingCount: 2,
    });
    expect(prisma.establishmentReview.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { establishmentId: ESTABLISHMENT_ID },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 11,
      }),
    );
  });

  it('pagina con cursor y marca hasMore cuando sobran reseñas', async () => {
    const { service, prisma } = build({
      reviews: [
        reviewRow({ id: ROW_A }),
        reviewRow({ id: ROW_B }),
        reviewRow({ id: ROW_C }),
      ],
    });

    const page = await service.listPublicBySlug(SLUG, { limit: 2 });

    expect(page.items.map((item) => item.id)).toEqual([ROW_A, ROW_B]);
    expect(page.hasMore).toBe(true);
    expect(page.nextCursor).toBe(
      encodeVenueReviewListCursor({
        createdAt: CREATED.toISOString(),
        id: ROW_B,
      }),
    );
    expect(prisma.establishmentReview.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 3 }),
    );
  });

  it('aplica la condición del cursor sobre fecha e id', async () => {
    const { service, prisma } = build({ reviews: [] });

    await service.listPublicBySlug(SLUG, {
      cursor: encodeVenueReviewListCursor({
        createdAt: CREATED.toISOString(),
        id: ROW_B,
      }),
    });

    expect(prisma.establishmentReview.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          establishmentId: ESTABLISHMENT_ID,
          OR: [
            { createdAt: { lt: CREATED } },
            { createdAt: CREATED, id: { lt: ROW_B } },
          ],
        },
      }),
    );
  });

  it('sin reseñas publica promedio nulo y conteo cero', async () => {
    const { service } = build();

    await expect(service.listPublicBySlug(SLUG, {})).resolves.toMatchObject({
      items: [],
      ratingAverage: null,
      ratingCount: 0,
    });
  });

  it('responde 404 si la sede no existe o no está activa', async () => {
    const missing = build({ establishment: null });
    await expect(missing.service.listPublicBySlug(SLUG)).rejects.toMatchObject({
      status: 404,
      code: 'ESTABLISHMENT_NOT_FOUND',
    });

    const suspended = build({
      establishment: {
        id: ESTABLISHMENT_ID,
        status: EstablishmentStatus.suspended,
      },
    });
    await expect(
      suspended.service.listPublicBySlug(SLUG),
    ).rejects.toMatchObject({
      status: 404,
      code: 'ESTABLISHMENT_NOT_FOUND',
    });
  });
});

describe('VenueReviewsService.getMyReview', () => {
  it('devuelve la reseña propia con la elegibilidad y el promedio', async () => {
    const { service, prisma } = build({
      ownReview: reviewRow(),
      aggregate: [
        {
          establishmentId: ESTABLISHMENT_ID,
          _avg: { rating: 5 },
          _count: { rating: 1 },
        },
      ],
    });

    await expect(
      service.getMyReview('user-1', ESTABLISHMENT_ID),
    ).resolves.toMatchObject({
      review: { id: REVIEW_ID, rating: 5 },
      canReview: true,
      ratingAverage: 5,
      ratingCount: 1,
    });
    expect(prisma.establishmentReview.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          establishmentId_authorId: {
            establishmentId: ESTABLISHMENT_ID,
            authorId: 'user-1',
          },
        },
      }),
    );
    expect(prisma.booking.findFirst).toHaveBeenCalledWith({
      where: {
        playerId: 'user-1',
        establishmentId: ESTABLISHMENT_ID,
        status: 'completed',
      },
      select: { id: true },
    });
  });

  it('sin reserva completada ni reseña previa responde con valores vacíos', async () => {
    const { service } = build({ completedBooking: null });

    await expect(
      service.getMyReview('user-1', ESTABLISHMENT_ID),
    ).resolves.toEqual({
      review: null,
      canReview: false,
      ratingAverage: null,
      ratingCount: 0,
    });
  });

  it('responde 404 si la sede no está activa', async () => {
    const { service } = build({
      establishment: {
        id: ESTABLISHMENT_ID,
        status: EstablishmentStatus.pending,
      },
    });

    await expect(
      service.getMyReview('user-1', ESTABLISHMENT_ID),
    ).rejects.toMatchObject({
      status: 404,
      code: 'ESTABLISHMENT_NOT_FOUND',
    });
  });
});

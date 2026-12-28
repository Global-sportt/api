import type { PrismaService } from '@/prisma/prisma.service';
import {
  loadVenueRatings,
  loadVenueRatingsOrEmpty,
  NO_VENUE_RATING,
  roundRatingAverage,
  venueRating,
  venueRatingOrEmpty,
} from '@/modules/reviews/venue-rating-summary';
import {
  ABSENT_AVERAGES,
  FIRST_VENUE_ID,
  NO_REVIEWS_AGGREGATE,
  RATING_SUMMARY_EXPECTED,
  RATING_SUMMARY_ROWS,
  ROUNDING_CASES,
  SECOND_VENUE_ID,
  SINGLE_VENUE_AGGREGATE,
  SINGLE_VENUE_RATING,
} from './mocks/venue-review-fixtures';

function prismaWith(rows: unknown[]) {
  const groupBy = jest.fn().mockResolvedValue(rows);
  return {
    groupBy,
    prisma: { establishmentReview: { groupBy } } as unknown as PrismaService,
  };
}

describe('roundRatingAverage', () => {
  it.each(ROUNDING_CASES)('redondea %s a una décima', (average, expected) => {
    expect(roundRatingAverage(average)).toBe(expected);
  });

  it('sin promedio devuelve null', () => {
    for (const average of ABSENT_AVERAGES) {
      expect(roundRatingAverage(average)).toBeNull();
    }
  });
});

describe('loadVenueRatings', () => {
  it('agrupa promedio y conteo por sede', async () => {
    const { prisma, groupBy } = prismaWith(RATING_SUMMARY_ROWS);

    const ratings = await loadVenueRatings(prisma, [
      FIRST_VENUE_ID,
      SECOND_VENUE_ID,
      FIRST_VENUE_ID,
    ]);

    expect(ratings.get(FIRST_VENUE_ID)).toEqual(RATING_SUMMARY_EXPECTED.first);
    expect(ratings.get(SECOND_VENUE_ID)).toEqual(
      RATING_SUMMARY_EXPECTED.second,
    );
    expect(groupBy).toHaveBeenCalledWith({
      by: ['establishmentId'],
      where: { establishmentId: { in: [FIRST_VENUE_ID, SECOND_VENUE_ID] } },
      _avg: { rating: true },
      _count: { rating: true },
    });
  });

  it('no consulta sin sedes y no inventa promedios sin reseñas', async () => {
    const { prisma, groupBy } = prismaWith(NO_REVIEWS_AGGREGATE);

    await expect(loadVenueRatings(prisma, [])).resolves.toEqual(new Map());
    expect(groupBy).not.toHaveBeenCalled();

    const ratings = await loadVenueRatings(prisma, [FIRST_VENUE_ID]);
    expect(ratings.has(FIRST_VENUE_ID)).toBe(false);
  });
});

describe('venueRating', () => {
  it('devuelve el agregado de la sede o el vacío', async () => {
    const { prisma } = prismaWith(SINGLE_VENUE_AGGREGATE);

    await expect(venueRating(prisma, FIRST_VENUE_ID)).resolves.toEqual(
      SINGLE_VENUE_RATING,
    );
    await expect(venueRating(prisma, SECOND_VENUE_ID)).resolves.toBe(
      NO_VENUE_RATING,
    );
  });
});

describe('loadVenueRatingsOrEmpty', () => {
  it('si el agregado falla devuelve el mapa vacío en vez de propagar', async () => {
    const { prisma, groupBy } = prismaWith([]);
    groupBy.mockRejectedValue(new Error('agregado caído'));

    await expect(
      loadVenueRatingsOrEmpty(prisma, [FIRST_VENUE_ID]),
    ).resolves.toEqual(new Map());
  });
});

describe('venueRatingOrEmpty', () => {
  it('si el agregado falla devuelve la sede sin calificación', async () => {
    const { prisma, groupBy } = prismaWith([]);
    groupBy.mockRejectedValue(new Error('agregado caído'));

    await expect(venueRatingOrEmpty(prisma, FIRST_VENUE_ID)).resolves.toBe(
      NO_VENUE_RATING,
    );
  });
});

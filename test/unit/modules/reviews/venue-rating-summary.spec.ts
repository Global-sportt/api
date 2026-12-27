import type { PrismaService } from '@/prisma/prisma.service';
import {
  loadVenueRatings,
  NO_VENUE_RATING,
  roundRatingAverage,
  venueRating,
} from '@/modules/reviews/venue-rating-summary';

function prismaWith(rows: unknown[]) {
  const groupBy = jest.fn().mockResolvedValue(rows);
  return {
    groupBy,
    prisma: { establishmentReview: { groupBy } } as unknown as PrismaService,
  };
}

describe('roundRatingAverage', () => {
  it('redondea a una décima', () => {
    expect(roundRatingAverage(4.25)).toBe(4.3);
    expect(roundRatingAverage(4.24)).toBe(4.2);
    expect(roundRatingAverage(5)).toBe(5);
  });

  it('sin promedio devuelve null', () => {
    expect(roundRatingAverage(null)).toBeNull();
    expect(roundRatingAverage(undefined)).toBeNull();
    expect(roundRatingAverage(Number.NaN)).toBeNull();
  });
});

describe('loadVenueRatings', () => {
  it('agrupa promedio y conteo por sede', async () => {
    const { prisma, groupBy } = prismaWith([
      { establishmentId: 'e1', _avg: { rating: 4.25 }, _count: { rating: 4 } },
      { establishmentId: 'e2', _avg: { rating: 5 }, _count: { rating: 1 } },
    ]);

    const ratings = await loadVenueRatings(prisma, ['e1', 'e2', 'e1']);

    expect(ratings.get('e1')).toEqual({ average: 4.3, count: 4 });
    expect(ratings.get('e2')).toEqual({ average: 5, count: 1 });
    expect(groupBy).toHaveBeenCalledWith({
      by: ['establishmentId'],
      where: { establishmentId: { in: ['e1', 'e2'] } },
      _avg: { rating: true },
      _count: { rating: true },
    });
  });

  it('no consulta sin sedes y no inventa promedios sin reseñas', async () => {
    const { prisma, groupBy } = prismaWith([
      { establishmentId: 'e1', _avg: { rating: null }, _count: { rating: 0 } },
    ]);

    await expect(loadVenueRatings(prisma, [])).resolves.toEqual(new Map());
    expect(groupBy).not.toHaveBeenCalled();

    const ratings = await loadVenueRatings(prisma, ['e1']);
    expect(ratings.has('e1')).toBe(false);
  });
});

describe('venueRating', () => {
  it('devuelve el agregado de la sede o el vacío', async () => {
    const { prisma } = prismaWith([
      { establishmentId: 'e1', _avg: { rating: 3.5 }, _count: { rating: 2 } },
    ]);

    await expect(venueRating(prisma, 'e1')).resolves.toEqual({
      average: 3.5,
      count: 2,
    });
    await expect(venueRating(prisma, 'e2')).resolves.toBe(NO_VENUE_RATING);
  });
});

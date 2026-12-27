import { EstablishmentStatus } from '@prisma/client';
import type { PrismaService } from '@/prisma/prisma.service';
import { VenueReviewsWriteService } from '@/modules/reviews/venue-reviews-write.service';

const ESTABLISHMENT_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = 'user-1';
const CREATED = new Date('2026-12-20T14:00:00.000Z');
const UPDATED = new Date('2026-12-27T10:00:00.000Z');

function savedRow(overrides: Record<string, unknown> = {}) {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    rating: 4,
    comment: 'Muy bien',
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
    completedBooking?: { id: string } | null;
    aggregate?: unknown[];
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
    booking: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          options.completedBooking === undefined
            ? { id: 'booking-1' }
            : options.completedBooking,
        ),
    },
    establishmentReview: {
      upsert: jest.fn().mockResolvedValue(savedRow()),
      groupBy: jest.fn().mockResolvedValue(
        options.aggregate ?? [
          {
            establishmentId: ESTABLISHMENT_ID,
            _avg: { rating: 4.25 },
            _count: { rating: 4 },
          },
        ],
      ),
    },
  };

  return {
    service: new VenueReviewsWriteService(prisma as unknown as PrismaService),
    prisma,
  };
}

describe('VenueReviewsWriteService.save', () => {
  it('guarda la reseña propia y devuelve el promedio actualizado', async () => {
    const { service, prisma } = build();

    await expect(
      service.save(USER_ID, ESTABLISHMENT_ID, {
        rating: 4,
        comment: '  Muy bien  ',
      }),
    ).resolves.toEqual({
      review: {
        id: '22222222-2222-4222-8222-222222222222',
        rating: 4,
        comment: 'Muy bien',
        authorName: 'Ana R.',
        createdAt: CREATED.toISOString(),
        updatedAt: UPDATED.toISOString(),
      },
      canReview: true,
      ratingAverage: 4.3,
      ratingCount: 4,
    });
    expect(prisma.establishmentReview.upsert).toHaveBeenCalledWith({
      where: {
        establishmentId_authorId: {
          establishmentId: ESTABLISHMENT_ID,
          authorId: USER_ID,
        },
      },
      create: {
        establishmentId: ESTABLISHMENT_ID,
        authorId: USER_ID,
        rating: 4,
        comment: 'Muy bien',
      },
      update: { rating: 4, comment: 'Muy bien' },
      select: expect.any(Object),
    });
  });

  it('un comentario vacío se guarda como sin comentario', async () => {
    const { service, prisma } = build();
    prisma.establishmentReview.upsert.mockResolvedValue(
      savedRow({ comment: null, rating: 5 }),
    );

    await service.save(USER_ID, ESTABLISHMENT_ID, { rating: 5, comment: '   ' });

    expect(prisma.establishmentReview.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: { rating: 5, comment: null } }),
    );
  });

  it('sin reserva completada responde 403 y no escribe', async () => {
    const { service, prisma } = build({ completedBooking: null });

    await expect(
      service.save(USER_ID, ESTABLISHMENT_ID, { rating: 5 }),
    ).rejects.toMatchObject({ status: 403, code: 'REVIEW_NOT_ELIGIBLE' });
    expect(prisma.booking.findFirst).toHaveBeenCalledWith({
      where: {
        playerId: USER_ID,
        establishmentId: ESTABLISHMENT_ID,
        status: 'completed',
      },
      select: { id: true },
    });
    expect(prisma.establishmentReview.upsert).not.toHaveBeenCalled();
  });

  it('una sede inexistente o inactiva responde 404', async () => {
    const { service } = build({ establishment: null });

    await expect(
      service.save(USER_ID, ESTABLISHMENT_ID, { rating: 5 }),
    ).rejects.toMatchObject({
      status: 404,
      code: 'ESTABLISHMENT_NOT_FOUND',
    });
  });

  it('rechaza estrellas fuera de rango antes de consultar la base', async () => {
    const { service, prisma } = build();

    for (const rating of [0, 6, 4.5]) {
      await expect(
        service.save(USER_ID, ESTABLISHMENT_ID, { rating }),
      ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    }
    expect(prisma.establishment.findUnique).not.toHaveBeenCalled();
  });

  it('rechaza un comentario más largo que el máximo', async () => {
    const { service } = build();

    await expect(
      service.save(USER_ID, ESTABLISHMENT_ID, {
        rating: 5,
        comment: 'x'.repeat(1001),
      }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
  });
});

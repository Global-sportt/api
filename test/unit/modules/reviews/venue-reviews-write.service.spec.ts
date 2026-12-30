import { EstablishmentStatus } from '@prisma/client';
import type { PrismaService } from '@/prisma/prisma.service';
import { VenueReviewsWriteService } from '@/modules/reviews/venue-reviews-write.service';
import {
  ACTIVE_ESTABLISHMENT,
  AUTHOR_ID,
  BLANK_COMMENT_INPUT,
  COMMENT_AT_LIMIT,
  COMMENT_OVER_LIMIT,
  COMMENT_OVER_LIMIT_EMOJI,
  COMPLETED_BOOKING,
  COMPLETED_BOOKING_STATUS,
  ESTABLISHMENT_ID,
  ESTABLISHMENT_NOT_FOUND_ERROR,
  INVALID_RATINGS,
  MAX_STARS,
  NOT_ELIGIBLE_ERROR,
  PUBLISHED_REVIEW,
  RATING_ONLY_INPUT,
  REVIEWER_PUBLIC_NAME,
  REVIEW_VALIDATION_ERROR,
  SAVED_AGGREGATE,
  SAVED_COMMENT,
  SAVED_RATING,
  SAVED_RATING_AVERAGE,
  SAVED_RATING_COUNT,
  SAVE_REVIEW_INPUT,
  recordNotFoundError,
  reviewRow,
  uniqueConstraintError,
} from './mocks/venue-review-fixtures';

const OFF_TRANSACTION = 'operación de reseñas fuera de la transacción';

function build(
  options: {
    establishment?: { id: string; status: EstablishmentStatus } | null;
    completedBooking?: { id: string } | null;
    aggregate?: unknown[];
  } = {},
) {
  const prisma = {
    $transaction: jest.fn(),
    establishment: {
      findUnique: jest
        .fn()
        .mockResolvedValue(
          options.establishment === undefined
            ? ACTIVE_ESTABLISHMENT
            : options.establishment,
        ),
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
    // El cliente raíz rechaza las operaciones de reseñas: si el servicio las
    // ejecutara con `this.prisma` en vez del cliente de la transacción, la
    // prueba falla en lugar de dar por buena una escritura sin atomicidad.
    establishmentReview: {
      upsert: jest.fn().mockRejectedValue(new Error(OFF_TRANSACTION)),
      update: jest.fn().mockRejectedValue(new Error(OFF_TRANSACTION)),
      groupBy: jest.fn().mockRejectedValue(new Error(OFF_TRANSACTION)),
    },
  };
  // Transacción interactiva: la devolución de llamada recibe un cliente PROPIO,
  // distinto del raíz, como en la base real; un fallo dentro de ella rechaza la
  // promesa igual que en la base real.
  const tx = {
    establishmentReview: {
      upsert: jest.fn().mockResolvedValue(reviewRow()),
      update: jest.fn().mockResolvedValue(reviewRow()),
      groupBy: jest
        .fn()
        .mockResolvedValue(options.aggregate ?? [SAVED_AGGREGATE]),
    },
  };
  prisma.$transaction.mockImplementation(
    async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
  );

  return {
    service: new VenueReviewsWriteService(prisma as unknown as PrismaService),
    prisma,
    tx,
  };
}

describe('VenueReviewsWriteService.save', () => {
  it('guarda la reseña propia y devuelve el promedio actualizado', async () => {
    const { service, tx } = build();

    await expect(
      service.save(AUTHOR_ID, ESTABLISHMENT_ID, SAVE_REVIEW_INPUT),
    ).resolves.toEqual({
      review: PUBLISHED_REVIEW,
      canReview: true,
      ratingAverage: SAVED_RATING_AVERAGE,
      ratingCount: SAVED_RATING_COUNT,
    });
    expect(tx.establishmentReview.upsert).toHaveBeenCalledWith({
      where: {
        establishmentId_authorId: {
          establishmentId: ESTABLISHMENT_ID,
          authorId: AUTHOR_ID,
        },
      },
      create: {
        establishmentId: ESTABLISHMENT_ID,
        authorId: AUTHOR_ID,
        rating: SAVED_RATING,
        comment: SAVED_COMMENT,
      },
      update: { rating: SAVED_RATING, comment: SAVED_COMMENT },
      select: expect.any(Object),
    });
  });

  it('un comentario vacío se guarda como sin comentario', async () => {
    const { service, tx } = build();
    tx.establishmentReview.upsert.mockResolvedValue(
      reviewRow({ comment: null, rating: MAX_STARS }),
    );

    await service.save(AUTHOR_ID, ESTABLISHMENT_ID, BLANK_COMMENT_INPUT);

    expect(tx.establishmentReview.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: { rating: MAX_STARS, comment: null },
      }),
    );
  });

  it('sin reserva completada responde 403 y no escribe', async () => {
    const { service, prisma, tx } = build({ completedBooking: null });

    await expect(
      service.save(AUTHOR_ID, ESTABLISHMENT_ID, RATING_ONLY_INPUT),
    ).rejects.toMatchObject(NOT_ELIGIBLE_ERROR);
    expect(prisma.booking.findFirst).toHaveBeenCalledWith({
      where: {
        playerId: AUTHOR_ID,
        establishmentId: ESTABLISHMENT_ID,
        status: COMPLETED_BOOKING_STATUS,
        matchSchedule: { is: null },
      },
      select: { id: true },
    });
    expect(prisma.establishmentReview.upsert).not.toHaveBeenCalled();
    expect(tx.establishmentReview.upsert).not.toHaveBeenCalled();
  });

  it('una sede inexistente o inactiva responde 404', async () => {
    const { service } = build({ establishment: null });

    await expect(
      service.save(AUTHOR_ID, ESTABLISHMENT_ID, RATING_ONLY_INPUT),
    ).rejects.toMatchObject(ESTABLISHMENT_NOT_FOUND_ERROR);
  });

  it('rechaza estrellas fuera de rango antes de consultar la base', async () => {
    const { service, prisma } = build();

    for (const rating of INVALID_RATINGS) {
      await expect(
        service.save(AUTHOR_ID, ESTABLISHMENT_ID, { rating }),
      ).rejects.toMatchObject(REVIEW_VALIDATION_ERROR);
    }
    expect(prisma.establishment.findUnique).not.toHaveBeenCalled();
  });

  it('rechaza un comentario más largo que el máximo', async () => {
    const { service } = build();

    await expect(
      service.save(AUTHOR_ID, ESTABLISHMENT_ID, {
        rating: MAX_STARS,
        comment: COMMENT_OVER_LIMIT,
      }),
    ).rejects.toMatchObject(REVIEW_VALIDATION_ERROR);
  });

  it('cuenta puntos de código: un emoji ocupa un carácter, no dos', async () => {
    const { service: accepted, tx: acceptedTx } = build();

    await accepted.save(AUTHOR_ID, ESTABLISHMENT_ID, {
      rating: MAX_STARS,
      comment: COMMENT_AT_LIMIT,
    });

    expect(acceptedTx.establishmentReview.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: { rating: MAX_STARS, comment: COMMENT_AT_LIMIT },
      }),
    );

    const { service: rejected } = build();
    await expect(
      rejected.save(AUTHOR_ID, ESTABLISHMENT_ID, {
        rating: MAX_STARS,
        comment: COMMENT_OVER_LIMIT_EMOJI,
      }),
    ).rejects.toMatchObject(REVIEW_VALIDATION_ERROR);
  });

  it('si dos primeros guardados chocan en la clave única, reintenta como actualización', async () => {
    const { service, prisma, tx } = build();
    tx.establishmentReview.upsert.mockRejectedValueOnce(
      uniqueConstraintError(),
    );
    tx.establishmentReview.update.mockResolvedValueOnce(
      reviewRow({ comment: null }),
    );

    const saved = await service.save(
      AUTHOR_ID,
      ESTABLISHMENT_ID,
      RATING_ONLY_INPUT,
    );

    expect(tx.establishmentReview.update).toHaveBeenCalledWith({
      where: {
        establishmentId_authorId: {
          establishmentId: ESTABLISHMENT_ID,
          authorId: AUTHOR_ID,
        },
      },
      data: { rating: SAVED_RATING, comment: null },
      select: expect.any(Object),
    });
    // La colisión descarta la primera transacción y el reintento abre otra.
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(saved).toMatchObject({
      review: {
        rating: SAVED_RATING,
        comment: null,
        authorName: REVIEWER_PUBLIC_NAME,
      },
      canReview: true,
    });
  });

  it('propaga los errores que no son la colisión de la clave (sede, autor)', async () => {
    const { service, prisma, tx } = build();
    const failure = recordNotFoundError();
    tx.establishmentReview.upsert.mockRejectedValueOnce(failure);

    await expect(
      service.save(AUTHOR_ID, ESTABLISHMENT_ID, RATING_ONLY_INPUT),
    ).rejects.toBe(failure);
    expect(tx.establishmentReview.update).not.toHaveBeenCalled();
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('guarda la reseña y lee el promedio en la misma transacción', async () => {
    const { service, prisma, tx } = build();

    await service.save(AUTHOR_ID, ESTABLISHMENT_ID, RATING_ONLY_INPUT);

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.establishmentReview.upsert).toHaveBeenCalledTimes(1);
    expect(tx.establishmentReview.groupBy).toHaveBeenCalledTimes(1);
    // Las operaciones de reseñas usan solo el cliente de la transacción: el
    // cliente raíz las rechazaría y ninguna se ejecuta contra él.
    expect(prisma.establishmentReview.upsert).not.toHaveBeenCalled();
    expect(prisma.establishmentReview.groupBy).not.toHaveBeenCalled();
  });

  it('si el promedio no se puede leer el guardado falla y no reintenta', async () => {
    const { service, prisma, tx } = build();
    const failure = new Error('agregado caído');
    tx.establishmentReview.groupBy.mockRejectedValueOnce(failure);

    await expect(
      service.save(AUTHOR_ID, ESTABLISHMENT_ID, RATING_ONLY_INPUT),
    ).rejects.toBe(failure);
    // La transacción entera se descarta: nada queda guardado y el reintento
    // como actualización solo existe para la colisión de la clave.
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.establishmentReview.upsert).toHaveBeenCalledTimes(1);
    expect(tx.establishmentReview.update).not.toHaveBeenCalled();
  });
});

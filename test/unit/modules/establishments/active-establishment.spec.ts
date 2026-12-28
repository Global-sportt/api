import { EstablishmentStatus } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import type { PrismaService } from '@/prisma/prisma.service';
import {
  establishmentNotFound,
  requireActiveEstablishment,
} from '@/modules/establishments/active-establishment';
import { ESTABLISHMENT_ID, NORTH_SLUG } from './mocks/establishment-fixtures';

const ACTIVE_ROW = {
  id: ESTABLISHMENT_ID,
  status: EstablishmentStatus.active,
};
const SUSPENDED_ROW = {
  id: ESTABLISHMENT_ID,
  status: EstablishmentStatus.suspended,
};

function build(row: { id: string; status: EstablishmentStatus } | null) {
  const prisma = {
    establishment: { findUnique: jest.fn().mockResolvedValue(row) },
  };

  return {
    prisma,
    require: (where: { id: string } | { slug: string }) =>
      requireActiveEstablishment(prisma as unknown as PrismaService, where),
  };
}

/** Rechazo esperado de una consulta de sede. */
async function rejection(query: Promise<unknown>): Promise<AppError> {
  try {
    await query;
  } catch (error) {
    return error as AppError;
  }
  throw new Error('requireActiveEstablishment debió rechazar la consulta');
}

describe('requireActiveEstablishment', () => {
  it('una sede activa devuelve solo su id y consulta por el where recibido', async () => {
    const { prisma, require } = build(ACTIVE_ROW);

    await expect(require({ slug: NORTH_SLUG })).resolves.toEqual({
      id: ESTABLISHMENT_ID,
    });
    expect(prisma.establishment.findUnique).toHaveBeenCalledWith({
      where: { slug: NORTH_SLUG },
      select: { id: true, status: true },
    });
  });

  it('una sede suspendida responde el mismo 404 que una inexistente', async () => {
    const suspended = build(SUSPENDED_ROW);
    const missing = build(null);

    const suspendedError = await rejection(
      suspended.require({ id: ESTABLISHMENT_ID }),
    );
    const missingError = await rejection(
      missing.require({ id: ESTABLISHMENT_ID }),
    );

    expect(suspendedError.getStatus()).toBe(404);
    expect(suspendedError.code).toBe('ESTABLISHMENT_NOT_FOUND');
    expect(suspendedError.getResponse()).toEqual(missingError.getResponse());
  });

  it('el error compartido no revela el motivo', async () => {
    const suspended = build(SUSPENDED_ROW);

    const error = await rejection(suspended.require({ id: ESTABLISHMENT_ID }));

    expect(error.getResponse()).toEqual(establishmentNotFound().getResponse());
  });
});

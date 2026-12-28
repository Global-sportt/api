import { EstablishmentStatus, type Prisma } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import type { PrismaService } from '@/prisma/prisma.service';

type EstablishmentPrisma = Pick<PrismaService, 'establishment'>;

/**
 * Sede activa por id o slug.
 *
 * Es la comprobación que comparten el catálogo público, las reseñas y el
 * guardado de la reseña propia: una sede inexistente y una suspendida responden
 * el mismo 404, sin revelar el motivo. Solo se devuelve el id para que nadie
 * publique el estado ni el resto de la fila.
 */
export async function requireActiveEstablishment(
  prisma: EstablishmentPrisma,
  where: Prisma.EstablishmentWhereUniqueInput,
): Promise<{ id: string }> {
  const row = await prisma.establishment.findUnique({
    where,
    select: { id: true, status: true },
  });

  if (!row || row.status !== EstablishmentStatus.active) {
    throw establishmentNotFound();
  }

  return { id: row.id };
}

/** Un slug o id inexistente y una sede inactiva responden el mismo 404. */
export function establishmentNotFound(): AppError {
  return new AppError(
    404,
    'ESTABLISHMENT_NOT_FOUND',
    'El establecimiento no existe o no está disponible.',
  );
}

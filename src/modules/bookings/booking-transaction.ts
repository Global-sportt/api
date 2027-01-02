import type { Prisma } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import type { PrismaService } from '@/prisma/prisma.service';
import { pgSqlState } from './booking-errors';

/** PostgreSQL `lock_not_available`: otra transacción retiene la fila pedida. */
const LOCK_NOT_AVAILABLE = '55P03';

/**
 * Transacción de reservas con esperas de bloqueo acotadas.
 *
 * El alta de la reserva y el checkout con tarjeta comparten filas: el checkout
 * bloquea la reserva (`FOR UPDATE`) mientras llama a la pasarela (hasta dos
 * peticiones HTTP de 10 s). Sin límite, la espera de la otra petición agota el
 * timeout por defecto de Prisma (5 s) y responde un 500 genérico. Aquí la
 * espera se corta a 2 s, el presupuesto de 30 s cubre esa espera más las dos
 * llamadas del proveedor y el conflicto restante se traduce en un 409
 * controlado en lugar de un error interno.
 */
export async function bookingTransaction<T>(
  prisma: PrismaService,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  try {
    return await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT set_config('lock_timeout', '2s', true)`;
        return work(tx);
      },
      { timeout: 30_000 },
    );
  } catch (error) {
    if (pgSqlState(error) === LOCK_NOT_AVAILABLE) {
      throw new AppError(
        409,
        'BOOKING_BUSY',
        'La reserva está siendo procesada. Intenta nuevamente.',
      );
    }
    throw error;
  }
}

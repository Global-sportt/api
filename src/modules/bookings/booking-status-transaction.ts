import type { BookingStatus, Prisma } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import type { BookingNoticesService } from './booking-notices.service';
import { bookingSelect, type BookingRow } from './booking-row';

export interface StatusTransitionInput {
  bookingId: string;
  /** Filtro optimista: el estado leído y el tenant (o el jugador) dueño. */
  where: Prisma.BookingWhereInput;
  status: BookingStatus;
  /** Mensaje del 409 cuando la fila cambió entre la lectura y el UPDATE. */
  conflictMessage: string;
  notices: BookingNoticesService;
}

/**
 * Cambio de estado y aviso interno en la **misma** transacción.
 *
 * Vive fuera de `BookingsService` porque el bloque es idéntico para la
 * cancelación del jugador y para la cancelación/denegación del tenant: en los
 * tres casos el `UPDATE` optimista es la autoridad de concurrencia y el aviso
 * (`kind = cancelled`) se escribe aquí, así que una parada del proceso no puede
 * dejar el nuevo estado sin su aviso. Si el aviso no se puede escribir, la
 * transacción se revierte completa y el llamador puede reintentar la acción.
 */
export async function applyStatusTransition(
  tx: Prisma.TransactionClient,
  input: StatusTransitionInput,
): Promise<BookingRow> {
  const changed = await tx.booking.updateMany({
    where: input.where,
    data: { status: input.status },
  });

  if (changed.count === 0) {
    throw new AppError(409, 'INVALID_STATE', input.conflictMessage);
  }

  await input.notices.createForStatusChange(tx, input.bookingId, input.status);

  return tx.booking.findUniqueOrThrow({
    where: { id: input.bookingId },
    select: bookingSelect,
  });
}

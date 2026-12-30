import { BookingStatus } from '@prisma/client';
import type { PrismaService } from '@/prisma/prisma.service';

type BookingPrisma = Pick<PrismaService, 'booking'>;

/**
 * ¿La persona ya jugó en la sede?
 *
 * Calificar exige al menos una reserva **completada** (`status = completed`) en
 * esa sede como jugador. Las canceladas, vencidas o pendientes de pago no
 * habilitan la reseña: se califica lo que se jugó.
 *
 * Un **bloqueo de calendario** de competencia tampoco cuenta: es una reserva
 * que crea el gestor para ocupar la cancha con él como `playerId`, no una
 * reserva jugada. Se distingue por su fila en `MatchSchedule` (relación 1:1 con
 * la reserva), así que se excluye explícitamente: sin esto, un gestor con
 * atribuciones para mover ese bloqueo hasta `completed` podría calificar una
 * sede en la que no jugó y mover su promedio y su orden públicos.
 */
export async function hasCompletedBooking(
  prisma: BookingPrisma,
  userId: string,
  establishmentId: string,
): Promise<boolean> {
  const booking = await prisma.booking.findFirst({
    where: {
      playerId: userId,
      establishmentId,
      status: BookingStatus.completed,
      matchSchedule: { is: null },
    },
    select: { id: true },
  });

  return booking !== null;
}

import { BookingStatus } from '@prisma/client';
import type { PrismaService } from '@/prisma/prisma.service';

type BookingPrisma = Pick<PrismaService, 'booking'>;

/**
 * ¿La persona ya jugó en la sede?
 *
 * Calificar exige al menos una reserva **completada** (`status = completed`) en
 * esa sede como jugador. Las canceladas, vencidas o pendientes de pago no
 * habilitan la reseña: se califica lo que se jugó.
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
    },
    select: { id: true },
  });

  return booking !== null;
}

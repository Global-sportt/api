import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/prisma/prisma.service';

/**
 * Who is responsible for a booking.
 *
 * `bookings.responsible_admin_id` lo escribe el trigger de turnos y lo congela
 * el cierre del turno (`api-cu-turnos`, ya en esta rama). La consulta es
 * tipada contra el esquema: una columna ausente falla en vez de degradarse en
 * silencio a "sin responsable", que dejaba los hilos de reserva respondibles
 * solo por el dueño sin ninguna señal.
 */
@Injectable()
export class BookingResponsibilityReader {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Returns `bookingId -> responsibleAdminId` for the bookings that have one.
   * Bookings without a responsible admin are absent from the map.
   */
  async findResponsibleAdminIds(
    establishmentId: string,
    bookingIds: readonly string[],
  ): Promise<Map<string, string>> {
    if (bookingIds.length === 0) return new Map();

    const rows = await this.prisma.booking.findMany({
      where: { establishmentId, id: { in: [...bookingIds] } },
      select: { id: true, responsibleAdminId: true },
    });

    const responsible = new Map<string, string>();
    for (const row of rows) {
      if (row.responsibleAdminId) {
        responsible.set(row.id, row.responsibleAdminId);
      }
    }
    return responsible;
  }
}

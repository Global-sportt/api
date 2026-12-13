import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AppLogger } from '@/common/logging/app-logger.service';
import { PrismaService } from '@/prisma/prisma.service';
import { pgSqlState } from '../bookings/booking-errors';

/**
 * Who is responsible for a booking.
 *
 * The column `bookings.responsible_admin_id` belongs to the `api-cu-turnos`
 * workstream (see `/tmp/cu-turnos.md`); this module must not add it again, and
 * its migration may land after this one. Until it does, the read fails with
 * PostgreSQL `undefined_column` (SQLSTATE 42703) and the reader degrades to
 * "no responsible admin", which leaves the booking thread replyable by the
 * venue owner only — the same rule as a booking without an assigned admin.
 *
 * When the turnos branch is in `develop`, replace the raw query with the typed
 * `prisma.booking.findMany({ select: { responsibleAdminId: true } })`; the
 * service contract does not change.
 */
@Injectable()
export class BookingResponsibilityReader {
  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: AppLogger,
  ) {}

  private warnedMissingColumn = false;

  /**
   * Returns `bookingId -> responsibleAdminId` for the bookings that have one.
   * Bookings without a responsible admin (or an unreleased column) are absent.
   */
  async findResponsibleAdminIds(
    establishmentId: string,
    bookingIds: readonly string[],
  ): Promise<Map<string, string>> {
    if (bookingIds.length === 0) return new Map();

    let rows: Array<{ id: string; responsible_admin_id: string | null }>;

    try {
      rows = await this.prisma.$queryRaw<
        Array<{ id: string; responsible_admin_id: string | null }>
      >(Prisma.sql`
        SELECT id, responsible_admin_id
          FROM bookings
         WHERE establishment_id = ${establishmentId}::uuid
           AND id IN (${Prisma.join([...bookingIds])})
      `);
    } catch (error) {
      if (pgSqlState(error) === '42703') {
        this.logMissingColumn();
        return new Map();
      }
      throw error;
    }

    const responsible = new Map<string, string>();
    for (const row of rows) {
      if (row.responsible_admin_id) {
        responsible.set(row.id, row.responsible_admin_id);
      }
    }
    return responsible;
  }

  private logMissingColumn(): void {
    if (this.warnedMissingColumn) return;
    this.warnedMissingColumn = true;

    // Once per process: this is a coordination state, not an error per request.
    this.logger.raw.info(
      {
        event: 'chat.responsible_admin_column_missing',
        column: 'bookings.responsible_admin_id',
        owner: 'api-cu-turnos',
        effect: 'booking_threads_reply_owner_only',
      },
      'chat_responsible_admin_column_missing',
    );
  }
}

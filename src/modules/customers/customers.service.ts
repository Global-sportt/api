import { Injectable } from '@nestjs/common';
import { BookingStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  CUSTOMERS_DEFAULT_LIMIT,
  CUSTOMERS_MAX_LIMIT,
} from './customers.constants';
import type { EstablishmentCustomerDto } from './dto/customer-response.dto';
import type { ListCustomersQueryDto } from './dto/list-customers-query.dto';

/**
 * Customer summary of one establishment (owner dashboard, "Clientes fieles").
 *
 * The list is computed from `bookings` — there is no customers table and no
 * migration. Every distinct `playerId` with at least one non-cancelled booking
 * in the establishment is a customer:
 *
 * - `bookingsCount`: non-cancelled bookings of that player in the
 *   establishment. A cancelled booking never counts, so a player whose only
 *   bookings there were cancelled is not listed at all (CU-17tj301jmkk).
 * - `lastBookingAt`: the maximum `startsAt` of those non-cancelled bookings.
 *   Cancelled bookings are ignored here too: otherwise an activity that never
 *   happened could decide the ranking tie-break and make the timestamp
 *   inconsistent with the count.
 * - Order: `bookingsCount` descending, then `lastBookingAt` descending, then
 *   `playerId` ascending. The sort runs in the aggregate query, before `take`,
 *   so `limit` always returns the top of the ranking (CU-17tj301jmkj).
 * - `rank`: 1-based position in that order; with `limit` it ranks the returned
 *   page (1..n) as a top-N leaderboard, not the whole customer base.
 * - `limit`: bounded page size (default 50, max 100).
 *
 * Isolation is the `establishmentId` filter on the aggregate query: a booking
 * of another establishment can never contribute to this list.
 */
@Injectable()
export class CustomersService {
  constructor(private readonly prisma: PrismaService) {}

  async listForEstablishment(
    establishmentId: string,
    query: ListCustomersQueryDto,
  ): Promise<EstablishmentCustomerDto[]> {
    // The DTO already validates `limit`; clamping here keeps the cap even if
    // the service is called from another module without the HTTP pipe.
    const requestedLimit = query.limit ?? CUSTOMERS_DEFAULT_LIMIT;
    const limit = Math.min(Math.max(requestedLimit, 1), CUSTOMERS_MAX_LIMIT);

    const groups = await this.prisma.booking.groupBy({
      by: ['playerId'],
      // Cancelled bookings never count nor set `lastBookingAt` (CU-17tj301jmkk).
      where: { establishmentId, status: { not: BookingStatus.cancelled } },
      _count: { _all: true },
      _max: { startsAt: true },
      // Ranking: most bookings first, most recent booking as tie-breaker and
      // the player id as the final stable tie-breaker. Prisma translates this
      // to ORDER BY COUNT(...) DESC, MAX(starts_at) DESC, player_id ASC, so the
      // `take` below keeps the highest-ranked customers, not an arbitrary page.
      orderBy: [
        { _count: { playerId: 'desc' } },
        { _max: { startsAt: 'desc' } },
        { playerId: 'asc' },
      ],
      take: limit,
    });

    if (groups.length === 0) return [];

    const users = await this.prisma.user.findMany({
      where: { id: { in: groups.map((group) => group.playerId) } },
      select: {
        id: true,
        email: true,
        profile: { select: { displayName: true } },
      },
    });
    const userById = new Map(users.map((user) => [user.id, user]));

    // Preserve the aggregate order (ranking) instead of the users query order,
    // which Prisma does not guarantee. `rank` is the position in the final
    // list, so a defensively dropped row never leaves a hole in the sequence.
    const customers: EstablishmentCustomerDto[] = [];
    for (const group of groups) {
      const user = userById.get(group.playerId);
      const lastBookingAt = group._max.startsAt;
      if (!user || !lastBookingAt) continue;

      customers.push({
        rank: customers.length + 1,
        id: user.id,
        displayName: user.profile?.displayName ?? null,
        email: user.email,
        bookingsCount: group._count._all,
        lastBookingAt: lastBookingAt.toISOString(),
      });
    }
    return customers;
  }
}

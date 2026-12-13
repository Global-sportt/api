import { Injectable } from '@nestjs/common';
import { maskPhoneForReport } from '@/common/privacy/mask-phone';
import { PrismaService } from '@/prisma/prisma.service';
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
 * migration. Every distinct `playerId` with at least one booking in the
 * establishment is a customer:
 *
 * - `bookingsCount`: all bookings of that player in the establishment,
 *   regardless of status.
 * - `lastBookingAt`: the maximum `startsAt` of those bookings.
 * - Order: `playerId` ascending, so the response is stable while the
 *   booking-count ranking (CU-17tj301jmkj) is not implemented yet.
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
      where: { establishmentId },
      _count: { _all: true },
      _max: { startsAt: true },
      orderBy: { playerId: 'asc' },
      take: limit,
    });

    if (groups.length === 0) return [];

    const users = await this.prisma.user.findMany({
      where: { id: { in: groups.map((group) => group.playerId) } },
      select: {
        id: true,
        email: true,
        profile: {
          select: {
            displayName: true,
            phone: true,
            avatarUrl: true,
            birthDate: true,
          },
        },
      },
    });
    const userById = new Map(users.map((user) => [user.id, user]));

    // Preserve the aggregate order (playerId asc) instead of the users query
    // order, which Prisma does not guarantee.
    return groups.flatMap((group) => {
      const user = userById.get(group.playerId);
      const lastBookingAt = group._max.startsAt;
      if (!user || !lastBookingAt) return [];

      return [
        {
          id: user.id,
          displayName: user.profile?.displayName ?? null,
          email: user.email,
          phone: maskPhoneForReport(user.profile?.phone),
          avatarUrl: user.profile?.avatarUrl ?? null,
          birthDate: user.profile?.birthDate
            ? user.profile.birthDate.toISOString().slice(0, 10)
            : null,
          bookingsCount: group._count._all,
          lastBookingAt: lastBookingAt.toISOString(),
        },
      ];
    });
  }
}

import { Injectable } from '@nestjs/common';
import { BookingStatus } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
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
 * migration. Every distinct `playerId` with at least one non-cancelled booking
 * in the establishment is a customer:
 *
 * - `bookingsCount`: non-cancelled bookings of that player in the
 *   establishment.
 * - `totalSpentMinor`: sum of `totalMinor` of those non-cancelled bookings,
 *   i.e. the accumulated final value stored on the booking.
 * - `lastBookingAt`: the maximum `startsAt` of those bookings.
 * - Order: booking count desc, accumulated amount desc, last booking desc and
 *   finally `playerId` asc; the database does the ordering so the bounded
 *   `take` returns the real ranking instead of a page sorted afterwards.
 * - `limit`: bounded page size (default 50, max 100).
 *
 * Moneda: la reserva guarda la moneda con la que se cobró. Sumar importes de
 * monedas distintas en un único acumulado produce un número que no significa
 * nada, así que el agregado (conteo, acumulado y ranking) se restringe a la
 * moneda de la sede, que es la que informa `currency` en cada cliente. Una
 * reserva histórica en otra moneda no se mezcla en el acumulado.
 *
 * Isolation is the `establishmentId` filter on the aggregate query: a booking
 * of another establishment can never contribute to this list or its totals.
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

    const establishment = await this.prisma.establishment.findUnique({
      where: { id: establishmentId },
      select: { currency: true },
    });

    if (!establishment) {
      throw new AppError(
        404,
        'ESTABLISHMENT_NOT_FOUND',
        'El establecimiento no existe.',
      );
    }

    const groups = await this.prisma.booking.groupBy({
      by: ['playerId'],
      where: {
        establishmentId,
        status: { not: BookingStatus.cancelled },
        // El acumulado es dinero de una sola moneda: la de la sede.
        currency: establishment.currency,
      },
      _count: { _all: true },
      _sum: { totalMinor: true },
      _max: { startsAt: true },
      orderBy: [
        { _count: { playerId: 'desc' } },
        { _sum: { totalMinor: 'desc' } },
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

    return toCustomerDtos(groups, userById, establishment.currency);
  }
}

type CustomerAggregate = {
  playerId: string;
  _count: { _all: number };
  _sum: { totalMinor: bigint | null };
  _max: { startsAt: Date | null };
};

type CustomerUser = {
  id: string;
  email: string;
  profile: {
    displayName: string | null;
    phone: string | null;
    avatarUrl: string | null;
    birthDate: Date | null;
  } | null;
};

/**
 * Preserva el ranking del agregado en lugar del orden de la consulta de
 * usuarios, que Prisma no garantiza. Una fila sin usuario o sin fecha de
 * reserva no puede representar a un cliente y se descarta.
 */
function toCustomerDtos(
  groups: CustomerAggregate[],
  userById: Map<string, CustomerUser>,
  currency: string,
): EstablishmentCustomerDto[] {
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
        totalSpentMinor: (group._sum.totalMinor ?? 0n).toString(),
        currency,
        lastBookingAt: lastBookingAt.toISOString(),
      },
    ];
  });
}

import { Injectable } from '@nestjs/common';
import {
  BookingStatus,
  ChatThreadKind,
  EstablishmentStatus,
  MembershipStatus,
} from '@prisma/client';
import {
  SYSTEM_KEY_OWNER,
  SYSTEM_KEY_PLATFORM_ADMIN,
} from '@/common/authz/permissions';
import { PrismaService } from '@/prisma/prisma.service';
import { isUniqueViolation } from '../bookings/booking-errors';
import {
  chatBookingNotFound,
  chatClientNotFound,
  chatEstablishmentNotFound,
  chatThreadNotFound,
} from './chat-errors';
import { toContext } from './chat.mapper';
import { BookingResponsibilityReader } from './booking-responsibility.reader';
import {
  chatBookingSelect,
  chatThreadSelect,
  type ChatActorRoles,
  type ChatBookingContext,
  type ChatBookingRow,
  type ChatThreadRow,
} from './chat.types';

const ACTIVE_BOOKING_STATUSES: readonly BookingStatus[] = [
  BookingStatus.pending_payment,
  BookingStatus.confirmed,
  BookingStatus.checked_in,
];

export interface EstablishmentRecord {
  id: string;
  name: string;
  timezone: string;
  status: EstablishmentStatus;
}

export interface ClientRecord {
  id: string;
  profile: { displayName: string | null; avatarUrl: string | null } | null;
}

/**
 * Acceso a datos del chat, siempre con el alcance que exige el aislamiento:
 * las consultas de sede filtran por `establishmentId` y las del cliente por
 * `playerId`. Ninguna lectura devuelve un hilo ajeno: se traduce a 404.
 */
@Injectable()
export class ChatStore {
  constructor(
    private readonly prisma: PrismaService,
    private readonly responsibilities: BookingResponsibilityReader,
  ) {}

  async loadEstablishment(establishmentId: string): Promise<EstablishmentRecord> {
    const establishment = await this.prisma.establishment.findUnique({
      where: { id: establishmentId },
      select: { id: true, name: true, timezone: true, status: true },
    });

    if (!establishment) throw chatEstablishmentNotFound();
    return establishment;
  }

  async loadClient(userId: string): Promise<ClientRecord> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        profile: { select: { displayName: true, avatarUrl: true } },
      },
    });

    if (!user) throw chatClientNotFound();
    return user;
  }

  async loadClientBooking(
    actorId: string,
    bookingId: string,
  ): Promise<ChatBookingRow> {
    const booking = await this.prisma.booking.findFirst({
      where: { id: bookingId, playerId: actorId },
      select: chatBookingSelect,
    });

    if (!booking) throw chatBookingNotFound();
    return booking;
  }

  async loadEstablishmentBooking(
    establishmentId: string,
    bookingId: string,
  ): Promise<ChatBookingRow> {
    const booking = await this.prisma.booking.findFirst({
      where: { id: bookingId, establishmentId },
      select: chatBookingSelect,
    });

    if (!booking) throw chatBookingNotFound();
    return booking;
  }

  async loadActorRoles(
    actorId: string,
    establishmentId: string,
  ): Promise<ChatActorRoles> {
    const [membership, user] = await Promise.all([
      this.prisma.membership.findUnique({
        where: {
          userId_establishmentId: { userId: actorId, establishmentId },
        },
        select: {
          status: true,
          groups: { select: { group: { select: { systemKey: true } } } },
        },
      }),
      this.prisma.user.findUnique({
        where: { id: actorId },
        select: {
          globalGroups: {
            select: { group: { select: { systemKey: true } } },
          },
        },
      }),
    ]);

    const active = membership?.status === MembershipStatus.active;

    return {
      isOwner:
        active &&
        (membership?.groups ?? []).some(
          (assignment) => assignment.group.systemKey === SYSTEM_KEY_OWNER,
        ),
      isPlatformAdmin: (user?.globalGroups ?? []).some(
        (assignment) =>
          assignment.group.systemKey === SYSTEM_KEY_PLATFORM_ADMIN,
      ),
    };
  }

  async findGeneralThread(
    establishmentId: string,
    playerId: string,
  ): Promise<ChatThreadRow | null> {
    return this.prisma.chatThread.findFirst({
      where: { establishmentId, playerId, kind: ChatThreadKind.general },
      select: chatThreadSelect,
    });
  }

  async findThreadByBookingId(bookingId: string): Promise<ChatThreadRow | null> {
    return this.prisma.chatThread.findUnique({
      where: { bookingId },
      select: chatThreadSelect,
    });
  }

  async findEstablishmentThread(
    establishmentId: string,
    threadId: string,
  ): Promise<ChatThreadRow> {
    const row = await this.prisma.chatThread.findFirst({
      where: { id: threadId, establishmentId },
      select: chatThreadSelect,
    });

    if (!row) throw chatThreadNotFound();
    return row;
  }

  async listGeneralThreads(establishmentId: string): Promise<ChatThreadRow[]> {
    return this.prisma.chatThread.findMany({
      where: { establishmentId, kind: ChatThreadKind.general },
      orderBy: [{ lastMessageAt: 'desc' }, { updatedAt: 'desc' }],
      select: chatThreadSelect,
    });
  }

  async responsibleFor(row: ChatThreadRow): Promise<string | null> {
    if (row.kind !== ChatThreadKind.booking || !row.bookingId) return null;

    const map = await this.responsibilities.findResponsibleAdminIds(
      row.establishmentId,
      [row.bookingId],
    );

    return map.get(row.bookingId) ?? null;
  }

  async ensureGeneralThread(
    establishmentId: string,
    playerId: string,
  ): Promise<ChatThreadRow> {
    const existing = await this.findGeneralThread(establishmentId, playerId);
    if (existing) return existing;

    try {
      return await this.prisma.chatThread.create({
        data: {
          establishmentId,
          playerId,
          kind: ChatThreadKind.general,
        },
        select: chatThreadSelect,
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;

      // Otra petición creó el hilo entre el SELECT y el INSERT: el índice
      // parcial `chat_threads_general_key` decide el ganador.
      const retry = await this.findGeneralThread(establishmentId, playerId);
      if (!retry) throw error;
      return retry;
    }
  }

  ensureBookingThread(booking: ChatBookingRow): Promise<ChatThreadRow> {
    return this.prisma.chatThread.upsert({
      where: { bookingId: booking.id },
      create: {
        establishmentId: booking.establishmentId,
        playerId: booking.playerId,
        kind: ChatThreadKind.booking,
        bookingId: booking.id,
      },
      update: {},
      select: chatThreadSelect,
    });
  }

  async contextFor(row: ChatThreadRow): Promise<ChatBookingContext | null> {
    if (row.booking) return toContext(row.booking);

    const booking = await this.findContextBooking(
      row.establishmentId,
      row.playerId,
    );

    return booking ? toContext(booking) : null;
  }

  findContextBooking(
    establishmentId: string,
    playerId: string,
  ): Promise<ChatBookingRow | null> {
    return this.prisma.booking
      .findFirst({
        where: {
          establishmentId,
          playerId,
          status: { in: [...ACTIVE_BOOKING_STATUSES] },
        },
        orderBy: { startsAt: 'desc' },
        select: chatBookingSelect,
      })
      .then(
        (active) =>
          active ??
          this.prisma.booking.findFirst({
            where: { establishmentId, playerId },
            orderBy: { startsAt: 'desc' },
            select: chatBookingSelect,
          }),
      );
  }
}

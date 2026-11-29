import { Injectable } from '@nestjs/common';
import {
  BookingNoticeDeliveryStatus,
  BookingNoticeRecipientRole,
  BookingNoticeStatus,
  MembershipStatus,
  PaymentMethod,
  Prisma,
} from '@prisma/client';
import {
  SYSTEM_KEY_OWNER,
  SYSTEM_KEY_STAFF,
} from '../../common/authz/permissions';
import { AppLogger } from '../../common/logging/app-logger.service';
import { PrismaService } from '../../prisma/prisma.service';
import { isUniqueViolation } from './booking-errors';
import type { ListBookingNoticesQueryDto } from './dto/list-booking-notices-query.dto';

/**
 * Internal establishment inbox notice created after a booking commits.
 *
 * This is NOT the transactional customer email handled by
 * `BookingNotificationsService`; both are independent and neither replaces
 * the other. A notice is addressed to the people who operate the venue:
 * `staff` (the establishment administrator) always, and `owner` only when the
 * establishment has `notifyOwnerOnBooking` enabled. The booking player is
 * never a recipient.
 */
@Injectable()
export class BookingNoticesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: AppLogger,
  ) {}

  /**
   * Resolves recipients and persists the notice. It runs after the booking
   * transaction has committed and never throws: a failure is recorded (or, at
   * worst, logged) so a booking that already exists cannot be reported as
   * failed because of its notice.
   */
  async createForBooking(bookingId: string): Promise<void> {
    try {
      const booking = await this.loadBooking(bookingId);

      if (!booking) {
        this.logFailure(bookingId, 'BookingNotFound');
        return;
      }

      const recipients = await this.resolveRecipients(
        booking.establishmentId,
        booking.playerId,
        booking.establishment.notifyOwnerOnBooking,
      );

      if (recipients.length === 0) {
        // A venue without an administrator and with owner notifications off
        // still leaves an auditable failed notice for the retry job. Nothing
        // is sent to another establishment.
        await this.persistFailedNotice(booking, NO_RECIPIENTS);
        this.logFailure(bookingId, NO_RECIPIENTS, booking.establishmentId);
        return;
      }

      const noticeId = await this.prisma.$transaction(async (tx) => {
        const notice = await tx.bookingNotice.create({
          data: {
            ...noticeContent(booking),
            status: BookingNoticeStatus.delivered,
            attempts: 1,
          },
          select: { id: true },
        });

        await tx.bookingNoticeDelivery.createMany({
          data: recipients.map((recipient) => ({
            noticeId: notice.id,
            establishmentId: booking.establishmentId,
            recipientUserId: recipient.userId,
            recipientRole: recipient.role,
            status: BookingNoticeDeliveryStatus.delivered,
            attempts: 1,
          })),
        });

        return notice.id;
      });

      this.logger.raw.info(
        {
          event: 'booking_notice.created',
          noticeId,
          bookingId,
          establishmentId: booking.establishmentId,
          recipients: recipients.length,
          status: BookingNoticeStatus.delivered,
        },
        'booking_notice_created',
      );
    } catch (error) {
      // A replayed creation or a retry may have stored the notice already.
      if (isUniqueViolation(error)) return;

      const errorName = error instanceof Error ? error.name : 'UnknownError';
      this.logFailure(bookingId, errorName);
      await this.recordUnexpectedFailure(bookingId, errorName);
    }
  }

  /**
   * Inbox of the authenticated recipient. The establishment comes from the
   * path and the delivery filter is the authorization boundary: a member can
   * only read notices addressed to them, and nothing crosses establishments.
   */
  async listForRecipient(
    actorId: string,
    establishmentId: string,
    query: ListBookingNoticesQueryDto,
  ): Promise<BookingNoticeResponse[]> {
    const rows = await this.prisma.bookingNotice.findMany({
      where: {
        establishmentId,
        deliveries: { some: { recipientUserId: actorId, establishmentId } },
        ...(query.status ? { status: query.status } : {}),
      },
      select: {
        ...noticeResponseSelect,
        deliveries: {
          where: { recipientUserId: actorId },
          select: { recipientRole: true, status: true },
          take: 1,
        },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit ?? DEFAULT_LIST_LIMIT,
    });

    return rows.map(toBookingNoticeResponse);
  }

  private async loadBooking(
    bookingId: string,
  ): Promise<NoticeBooking | null> {
    return this.prisma.booking.findUnique({
      where: { id: bookingId },
      select: {
        id: true,
        establishmentId: true,
        spaceId: true,
        playerId: true,
        startsAt: true,
        endsAt: true,
        totalMinor: true,
        currency: true,
        paymentMethod: true,
        establishment: { select: { notifyOwnerOnBooking: true } },
      },
    });
  }

  /**
   * Active memberships of this establishment only. The system keys are the
   * stable identifiers (the slug is editable). A member holding both groups is
   * an administrator, so they receive the notice even with the owner flag off.
   */
  private async resolveRecipients(
    establishmentId: string,
    playerId: string,
    notifyOwner: boolean,
  ): Promise<NoticeRecipient[]> {
    const memberships = await this.prisma.membership.findMany({
      where: {
        establishmentId,
        status: MembershipStatus.active,
        groups: {
          some: {
            group: {
              establishmentId,
              systemKey: { in: [SYSTEM_KEY_STAFF, SYSTEM_KEY_OWNER] },
            },
          },
        },
      },
      select: {
        userId: true,
        groups: { select: { group: { select: { systemKey: true } } } },
      },
      orderBy: { userId: 'asc' },
    });

    const recipients = new Map<string, BookingNoticeRecipientRole>();

    for (const membership of memberships) {
      // The booking client is never a recipient, even if they also hold a
      // tenant role: this notice is establishment-internal.
      if (membership.userId === playerId) continue;

      const keys = new Set(
        membership.groups.map((assignment) => assignment.group.systemKey),
      );

      if (keys.has(SYSTEM_KEY_STAFF)) {
        recipients.set(membership.userId, BookingNoticeRecipientRole.staff);
        continue;
      }

      if (keys.has(SYSTEM_KEY_OWNER) && notifyOwner) {
        recipients.set(membership.userId, BookingNoticeRecipientRole.owner);
      }
    }

    return [...recipients.entries()]
      .map(([userId, role]) => ({ userId, role }))
      .sort((left, right) => {
        if (left.role !== right.role) {
          return left.role === BookingNoticeRecipientRole.staff ? -1 : 1;
        }
        return left.userId.localeCompare(right.userId);
      });
  }

  /** Persists the `failed` notice used by the retry job. */
  private async persistFailedNotice(
    booking: NoticeBooking,
    reason: string,
  ): Promise<void> {
    try {
      await this.prisma.bookingNotice.create({
        data: {
          ...noticeContent(booking),
          status: BookingNoticeStatus.failed,
          attempts: 1,
          failureReason: reason,
          nextAttemptAt: new Date(Date.now() + RETRY_DELAY_MS),
        },
      });
    } catch (error) {
      // A concurrent create already stored the notice for this booking.
      if (!isUniqueViolation(error)) throw error;
    }
  }

  /**
   * Best effort after an unexpected error: an already persisted booking must
   * keep its 201 even if the failure cannot be stored.
   */
  private async recordUnexpectedFailure(
    bookingId: string,
    reason: string,
  ): Promise<void> {
    try {
      const booking = await this.loadBooking(bookingId);
      if (!booking) return;
      await this.persistFailedNotice(booking, reason);
    } catch {
      // The error was already logged; nothing else can be done here.
    }
  }

  private logFailure(
    bookingId: string,
    reason: string,
    establishmentId?: string,
  ): void {
    this.logger.raw.error(
      {
        event: 'booking_notice.failed',
        bookingId,
        ...(establishmentId ? { establishmentId } : {}),
        reason,
        ...(reason === NO_RECIPIENTS ? { retry: true } : {}),
      },
      'booking_notice_failed',
    );
  }
}

const DEFAULT_LIST_LIMIT = 50;
const RETRY_DELAY_MS = 5 * 60_000;
const NO_RECIPIENTS = 'NO_RECIPIENTS';

interface NoticeRecipient {
  userId: string;
  role: BookingNoticeRecipientRole;
}

interface NoticeBooking {
  id: string;
  establishmentId: string;
  spaceId: string;
  playerId: string;
  startsAt: Date;
  endsAt: Date;
  totalMinor: bigint;
  currency: string;
  paymentMethod: PaymentMethod;
  establishment: { notifyOwnerOnBooking: boolean };
}

export interface BookingNoticeRecipientView {
  role: BookingNoticeRecipientRole;
  status: BookingNoticeDeliveryStatus;
}

export interface BookingNoticeResponse {
  id: string;
  status: BookingNoticeStatus;
  attempts: number;
  failureReason: string | null;
  nextAttemptAt: string | null;
  establishmentId: string;
  bookingId: string;
  bookingPublicCode: string;
  space: { id: string; name: string };
  client: { id: string; displayName: string | null };
  startsAt: string;
  endsAt: string;
  totalMinor: string;
  currency: string;
  paymentMethod: PaymentMethod;
  recipient: BookingNoticeRecipientView;
  createdAt: string;
}

const noticeResponseSelect = {
  id: true,
  status: true,
  attempts: true,
  failureReason: true,
  nextAttemptAt: true,
  establishmentId: true,
  bookingId: true,
  spaceId: true,
  playerId: true,
  startsAt: true,
  endsAt: true,
  totalMinor: true,
  currency: true,
  paymentMethod: true,
  createdAt: true,
  booking: {
    select: {
      publicCode: true,
      space: { select: { name: true } },
      player: {
        select: { profile: { select: { displayName: true } } },
      },
    },
  },
} satisfies Prisma.BookingNoticeSelect;

type BookingNoticeRow = Prisma.BookingNoticeGetPayload<{
  select: typeof noticeResponseSelect;
}> & {
  deliveries: Array<{
    recipientRole: BookingNoticeRecipientRole;
    status: BookingNoticeDeliveryStatus;
  }>;
};

function noticeContent(
  booking: NoticeBooking,
): Prisma.BookingNoticeUncheckedCreateInput {
  return {
    establishmentId: booking.establishmentId,
    bookingId: booking.id,
    spaceId: booking.spaceId,
    playerId: booking.playerId,
    startsAt: booking.startsAt,
    endsAt: booking.endsAt,
    totalMinor: booking.totalMinor,
    currency: booking.currency,
    paymentMethod: booking.paymentMethod,
  };
}

function toBookingNoticeResponse(row: BookingNoticeRow): BookingNoticeResponse {
  const delivery = row.deliveries[0];

  if (!delivery) {
    // The query filters by delivery, so this is an internal invariant.
    throw new Error('Booking notice returned without a recipient delivery.');
  }

  return {
    id: row.id,
    status: row.status,
    attempts: row.attempts,
    failureReason: row.failureReason,
    nextAttemptAt: row.nextAttemptAt ? row.nextAttemptAt.toISOString() : null,
    establishmentId: row.establishmentId,
    bookingId: row.bookingId,
    bookingPublicCode: row.booking.publicCode,
    space: { id: row.spaceId, name: row.booking.space.name },
    client: {
      id: row.playerId,
      displayName: row.booking.player.profile?.displayName ?? null,
    },
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    totalMinor: row.totalMinor.toString(),
    currency: row.currency,
    paymentMethod: row.paymentMethod,
    recipient: { role: delivery.recipientRole, status: delivery.status },
    createdAt: row.createdAt.toISOString(),
  };
}

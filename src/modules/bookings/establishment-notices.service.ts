import { Injectable } from '@nestjs/common';
import {
  BookingNoticeRecipientRole,
  EstablishmentNoticeKind,
  MembershipStatus,
  Prisma,
} from '@prisma/client';
import { SYSTEM_KEY_OWNER } from '../../common/authz/permissions';
import { AppLogger } from '../../common/logging/app-logger.service';
import { PrismaService } from '../../prisma/prisma.service';
import { formatBookingAmount } from './booking-notifications.service';
import { NotificationOutboxService } from './notification-outbox.service';

/** Evento de cierre diario consumido por el cliente. */
export const DAY_CLOSED_EVENT = 'cierre.dia_cerrado';

export interface DayClosedNoticeInput {
  dayCloseId: string;
  establishmentId: string;
  establishmentName: string;
  /** Fecha local de la sede, YYYY-MM-DD. */
  date: string;
  bookingsCount: number;
  noShowCount: number;
  cancelledCount: number;
  totalMinor: bigint;
  currency: string;
  spaceTotals: ReadonlyArray<{
    spaceId: string;
    bookingsCount: number;
    noShowCount: number;
    totalMinor: bigint;
  }>;
}

/** Enlace al cierre que comparten aviso persistente y push. */
export function dayCloseUrl(establishmentId: string, date: string): string {
  return `/establecimientos/${establishmentId}/cierres/${date}`;
}

/**
 * Avisos de sede que no pertenecen a una reserva. Hoy solo
 * `cierre.dia_cerrado`, dirigido **únicamente al Dueño** (nunca al
 * Administrador ni al cliente) con un snapshot inmutable del cierre.
 *
 * La idempotencia es por cierre: `dedupe_key = day_close:{dayCloseId}` y la
 * unicidad `(dedupe_key, recipient_user_id)` impiden que recalcular un día
 * reabierto vuelva a emitir el evento.
 */
@Injectable()
export class EstablishmentNoticesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: AppLogger,
    private readonly outbox: NotificationOutboxService,
  ) {}

  async notifyDayClosed(input: DayClosedNoticeInput): Promise<number> {
    const owners = await this.prisma.membership.findMany({
      where: {
        establishmentId: input.establishmentId,
        status: MembershipStatus.active,
        groups: {
          some: {
            group: {
              establishmentId: input.establishmentId,
              systemKey: SYSTEM_KEY_OWNER,
            },
          },
        },
      },
      select: { userId: true },
      orderBy: { userId: 'asc' },
    });

    if (owners.length === 0) {
      // Sin Dueño activo no hay destinatario: el cierre sigue siendo válido.
      this.logger.raw.info(
        {
          event: 'establishment_notice.skipped',
          noticeKind: EstablishmentNoticeKind.day_closed,
          dayCloseId: input.dayCloseId,
          reason: 'NO_OWNER',
        },
        'establishment_notice_skipped',
      );
      return 0;
    }

    const dedupeKey = `day_close:${input.dayCloseId}`;
    const url = dayCloseUrl(input.establishmentId, input.date);
    const payload = dayClosedPayload(input, url);
    const message = {
      title: `Cierre del ${input.date}`,
      body: dayClosedBody(input),
      data: payload,
    };

    await this.prisma.$transaction(async (tx) => {
      await tx.establishmentNotice.createMany({
        data: owners.map((owner) => ({
          establishmentId: input.establishmentId,
          kind: EstablishmentNoticeKind.day_closed,
          dedupeKey,
          recipientUserId: owner.userId,
          recipientRole: BookingNoticeRecipientRole.owner,
          title: message.title,
          body: message.body,
          url,
          payload: payload as unknown as Prisma.InputJsonValue,
        })),
        skipDuplicates: true,
      });

      for (const owner of owners) {
        await this.outbox.enqueue(tx, {
          establishmentId: input.establishmentId,
          kind: 'day_closed',
          dedupeKey: `day_close:${input.dayCloseId}:${owner.userId}`,
          recipientUserId: owner.userId,
          message,
        });
      }
    });

    this.logger.raw.info(
      {
        event: 'establishment_notice.created',
        noticeKind: EstablishmentNoticeKind.day_closed,
        dayCloseId: input.dayCloseId,
        establishmentId: input.establishmentId,
        recipients: owners.length,
      },
      'establishment_notice_created',
    );

    return owners.length;
  }
}

function dayClosedPayload(
  input: DayClosedNoticeInput,
  url: string,
): Record<string, unknown> {
  return {
    event: DAY_CLOSED_EVENT,
    dayCloseId: input.dayCloseId,
    establishmentId: input.establishmentId,
    establishmentName: input.establishmentName,
    date: input.date,
    bookingsCount: input.bookingsCount,
    noShowCount: input.noShowCount,
    cancelledCount: input.cancelledCount,
    totalMinor: input.totalMinor.toString(),
    currency: input.currency,
    spaceTotals: input.spaceTotals.map((space) => ({
      spaceId: space.spaceId,
      bookingsCount: space.bookingsCount,
      noShowCount: space.noShowCount,
      totalMinor: space.totalMinor.toString(),
    })),
    url,
  };
}

function dayClosedBody(input: DayClosedNoticeInput): string {
  const parts = [
    `${input.bookingsCount} reservas`,
    `${input.noShowCount} no-show`,
    `${input.cancelledCount} canceladas`,
    formatBookingAmount(input.totalMinor, input.currency),
  ];

  return parts.join(' · ');
}

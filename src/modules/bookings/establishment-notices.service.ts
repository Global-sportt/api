import { Injectable } from '@nestjs/common';
import {
  BookingNoticeRecipientRole,
  EstablishmentNoticeKind,
  MembershipStatus,
  Prisma,
} from '@prisma/client';
import { SYSTEM_KEY_OWNER } from '../../common/authz/permissions';
import { AppLogger } from '../../common/logging/app-logger.service';
import { isValidDateOnly } from '../../common/time/zoned-time';
import { PrismaService } from '../../prisma/prisma.service';
import { formatBookingAmount } from './booking-notifications.service';
import { NotificationOutboxService } from './notification-outbox.service';

/** Evento de cierre diario consumido por el cliente. */
export const DAY_CLOSED_EVENT = 'cierre.dia_cerrado';

/** Límite por defecto del buzón de avisos de cierre. */
export const DAY_CLOSE_NOTICES_DEFAULT_LIMIT = 50;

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

/** Aviso de cierre tal como lo consume la bandeja del portal. */
export interface DayCloseNoticeResponse {
  id: string;
  /** Fecha local del cierre, YYYY-MM-DD. */
  date: string;
  establishmentId: string;
  title: string;
  /** Resumen persistido del cierre (reservas, no-show y total). */
  body: string;
  /** Enlace exacto al cierre: `/establecimientos/{id}/cierres/{fecha}`. */
  url: string;
  createdAt: string;
}

export interface DayCloseNoticeListResponse {
  items: DayCloseNoticeResponse[];
}

/** Enlace al cierre que comparten aviso persistente y push. */
export function dayCloseUrl(establishmentId: string, date: string): string {
  return `/establecimientos/${establishmentId}/cierres/${date}`;
}

/**
 * Cliente mínimo para escribir el aviso: el servicio Prisma o la transacción
 * del cierre diario. Escribir aviso y push con el mismo cliente es lo que los
 * hace atómicos con el hecho que los origina.
 */
export type NoticeClient = Pick<
  Prisma.TransactionClient,
  'membership' | 'establishmentNotice' | 'notificationDevice' | 'notificationPush'
>;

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

  /**
   * Persiste el aviso y su push. El cierre diario pasa la transacción en la que
   * ya escribió el cierre, así aviso y hecho comparten commit.
   */
  async notifyDayClosed(
    input: DayClosedNoticeInput,
    client: NoticeClient = this.prisma,
  ): Promise<number> {
    const owners = await client.membership.findMany({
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

    const url = dayCloseUrl(input.establishmentId, input.date);
    const payload = dayClosedPayload(input, url);
    const message = {
      title: `Cierre del ${input.date}`,
      body: dayClosedBody(input),
      data: payload,
    };

    await this.persistDayClosedNotices(client, input, owners, message, url, payload);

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

  /**
   * Persiste un aviso por Dueño y congela su push con el mismo cliente (la
   * transacción del cierre, cuando la hay). `skipDuplicates` sobre
   * `(dedupe_key, recipient_user_id)` hace idempotente el recálculo de un día
   * reabierto.
   */
  private async persistDayClosedNotices(
    client: NoticeClient,
    input: DayClosedNoticeInput,
    owners: ReadonlyArray<{ userId: string }>,
    message: { title: string; body: string; data: Record<string, unknown> },
    url: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    await client.establishmentNotice.createMany({
      data: owners.map((owner) => ({
        establishmentId: input.establishmentId,
        kind: EstablishmentNoticeKind.day_closed,
        dedupeKey: `day_close:${input.dayCloseId}`,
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
      await this.outbox.enqueue(client, {
        establishmentId: input.establishmentId,
        kind: 'day_closed',
        dedupeKey: `day_close:${input.dayCloseId}:${owner.userId}`,
        recipientUserId: owner.userId,
        message,
      });
    }
  }

  /**
   * Bandeja de avisos de cierre del usuario autenticado en una sede.
   *
   * La frontera de autorización es el destinatario persistido: se filtra por
   * `recipientUserId` **y** `establishmentId` en la misma consulta, así que un
   * miembro del staff (que nunca es destinatario de este aviso) recibe una
   * lista vacía y ningún aviso de otra sede puede colarse aunque el actor
   * pertenezca a ambas. El enlace se reconstruye con `dayCloseUrl` a partir de
   * la sede y la fecha del snapshot, de modo que el contrato no depende de un
   * `url` almacenado que pudiera estar desalineado.
   */
  async listDayClosedForRecipient(
    recipientUserId: string,
    establishmentId: string,
    limit: number = DAY_CLOSE_NOTICES_DEFAULT_LIMIT,
  ): Promise<DayCloseNoticeListResponse> {
    const rows = await this.prisma.establishmentNotice.findMany({
      where: {
        recipientUserId,
        establishmentId,
        kind: EstablishmentNoticeKind.day_closed,
      },
      select: {
        id: true,
        establishmentId: true,
        title: true,
        body: true,
        payload: true,
        createdAt: true,
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
    });

    return { items: rows.flatMap(toDayCloseNoticeResponse) };
  }
}

type EstablishmentNoticeRow = Prisma.EstablishmentNoticeGetPayload<{
  select: {
    id: true;
    establishmentId: true;
    title: true;
    body: true;
    payload: true;
    createdAt: true;
  };
}>;

/**
 * El aviso de cierre guarda la fecha local en su snapshot. Una fila sin fecha
 * válida no se publica: el contrato exige `YYYY-MM-DD` y es preferible omitir
 * un registro corrupto antes que inventar el día a partir de `createdAt`.
 */
function toDayCloseNoticeResponse(
  row: EstablishmentNoticeRow,
): DayCloseNoticeResponse[] {
  const date = dayClosedDate(row.payload);
  if (!date) return [];

  return [
    {
      id: row.id,
      date,
      establishmentId: row.establishmentId,
      title: row.title,
      body: row.body,
      url: dayCloseUrl(row.establishmentId, date),
      createdAt: row.createdAt.toISOString(),
    },
  ];
}

function dayClosedDate(payload: Prisma.JsonValue): string | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return null;
  }

  const date = (payload as Record<string, Prisma.JsonValue>).date;
  return typeof date === 'string' && isValidDateOnly(date) ? date : null;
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

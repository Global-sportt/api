import { Injectable } from '@nestjs/common';
import { CardPaymentStatus, Prisma } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/prisma/prisma.service';
import {
  CREDITS_DEFAULT_LIMIT,
  CREDIT_ELIGIBLE_BOOKING_STATUSES,
} from './credits.constants';
import {
  decodeCreditCursor,
  encodeCreditCursor,
} from './credits-cursor';
import {
  localDateOf,
  resolveCreditsCreatedRange,
} from './credits-range';
import type { CreateCreditDto } from './dto/create-credit.dto';
import type { ListCreditsQueryDto } from './dto/list-credits-query.dto';
import type { RecordCreditPaymentDto } from './dto/record-credit-payment.dto';
import {
  buildCreditExportRows,
  creditExportColumns,
} from './credits-export';
import type {
  CreditCursor,
  CreditDetailDto,
  CreditExportResult,
  CreditListItemDto,
  CreditPaymentDto,
  PaginatedCreditsDto,
} from './credits.types';
import { buildXlsx } from '@/common/export/xlsx';

const creditSelect = {
  id: true,
  establishmentId: true,
  bookingId: true,
  debtorUserId: true,
  debtorName: true,
  debtorNationalId: true,
  spaceId: true,
  spaceName: true,
  bookingPublicCode: true,
  startsAt: true,
  endsAt: true,
  totalMinor: true,
  paidMinor: true,
  currency: true,
  status: true,
  closedAt: true,
  createdAt: true,
} satisfies Prisma.BookingCreditSelect;

const paymentSelect = {
  id: true,
  amountMinor: true,
  paymentMethod: true,
  paidAt: true,
  note: true,
  createdByUserId: true,
  createdAt: true,
} satisfies Prisma.CreditPaymentSelect;

const creditDetailSelect = {
  ...creditSelect,
  payments: {
    select: paymentSelect,
    orderBy: [{ paidAt: 'desc' }, { id: 'desc' }],
  },
} satisfies Prisma.BookingCreditSelect;

const bookingSelect = {
  id: true,
  publicCode: true,
  status: true,
  totalMinor: true,
  currency: true,
  startsAt: true,
  endsAt: true,
  spaceId: true,
  space: { select: { name: true } },
  playerId: true,
  player: {
    select: {
      email: true,
      profile: {
        select: {
          displayName: true,
          firstName: true,
          lastName: true,
          nationalId: true,
        },
      },
    },
  },
} satisfies Prisma.BookingSelect;

type CreditRow = Prisma.BookingCreditGetPayload<{ select: typeof creditSelect }>;
type PaymentRow = Prisma.CreditPaymentGetPayload<{ select: typeof paymentSelect }>;
type BookingRow = Prisma.BookingGetPayload<{ select: typeof bookingSelect }>;

interface LockedCreditRow {
  id: string;
  total_minor: bigint | string;
  paid_minor: bigint | string;
  status: 'open' | 'paid';
}

/**
 * Cuentas por cobrar por reserva y sede.
 *
 * El importe del crédito siempre sale de `booking.totalMinor`; el cliente no
 * puede enviarlo. Los abonos se registran en una transacción que bloquea la
 * fila del crédito con `SELECT ... FOR UPDATE`, de modo que dos abonos
 * concurrentes se serializan y ninguno puede superar el saldo. El estado y la
 * fecha de cierre se derivan del saldo en la misma transacción; el cierre con
 * saldo pendiente es imposible por contrato y por las restricciones de la base.
 *
 * Aislamiento: toda consulta filtra por el `establishmentId` de la ruta. Un
 * crédito de otra sede responde 404 sin revelar su existencia.
 */
@Injectable()
export class CreditsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    establishmentId: string,
    dto: CreateCreditDto,
  ): Promise<CreditDetailDto> {
    const booking = await this.prisma.booking.findFirst({
      where: { id: dto.bookingId, establishmentId },
      select: bookingSelect,
    });

    if (!booking) {
      throw new AppError(
        404,
        'BOOKING_NOT_FOUND',
        'La reserva no existe en esta sede.',
      );
    }

    await this.assertCreditableBooking(booking, establishmentId);

    const existing = await this.prisma.bookingCredit.findUnique({
      where: { bookingId: booking.id },
      select: { id: true },
    });
    if (existing) throw creditAlreadyExists();

    try {
      const created = await this.prisma.bookingCredit.create({
        data: {
          establishmentId,
          bookingId: booking.id,
          debtorUserId: booking.playerId,
          debtorName: debtorNameOf(booking),
          debtorNationalId: booking.player.profile?.nationalId ?? null,
          spaceId: booking.spaceId,
          spaceName: booking.space.name,
          bookingPublicCode: booking.publicCode,
          startsAt: booking.startsAt,
          endsAt: booking.endsAt,
          totalMinor: booking.totalMinor,
          currency: booking.currency,
        },
        select: creditSelect,
      });

      return { ...toCreditDto(created), payments: [] };
    } catch (error) {
      if (isUniqueViolation(error)) throw creditAlreadyExists();
      throw error;
    }
  }

  async list(
    establishmentId: string,
    query: ListCreditsQueryDto,
  ): Promise<PaginatedCreditsDto> {
    const { timezone } = await this.resolveEstablishment(establishmentId);
    const limit = query.limit ?? CREDITS_DEFAULT_LIMIT;
    const cursor = query.cursor
      ? decodeCreditCursor(query.cursor)
      : undefined;

    const rows = await this.prisma.bookingCredit.findMany({
      where: buildCreditWhere(establishmentId, query, timezone, cursor),
      select: creditSelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page.at(-1);

    return {
      items: page.map(toCreditDto),
      nextCursor:
        hasMore && last
          ? encodeCreditCursor({ createdAt: last.createdAt.toISOString(), id: last.id })
          : null,
      hasMore,
    };
  }

  async getDetail(
    establishmentId: string,
    creditId: string,
  ): Promise<CreditDetailDto> {
    return this.loadDetail(this.prisma, establishmentId, creditId);
  }

  /**
   * Abono parcial o total. La fila del crédito se bloquea antes de calcular el
   * saldo, el límite se aplica también en el `UPDATE` y el detalle que se
   * devuelve se lee dentro de la misma transacción: la respuesta es el estado
   * exacto que el abono dejó, no una lectura posterior que otra petición pudo
   * cambiar.
   */
  async recordPayment(
    establishmentId: string,
    creditId: string,
    actorId: string,
    dto: RecordCreditPaymentDto,
    now: Date = new Date(),
  ): Promise<CreditDetailDto> {
    const amountMinor = BigInt(dto.amountMinor);
    const paidAt = dto.paidAt ? new Date(dto.paidAt) : now;

    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<LockedCreditRow[]>`
        SELECT id, total_minor, paid_minor, status
        FROM booking_credits
        WHERE id = ${creditId}::uuid
          AND establishment_id = ${establishmentId}::uuid
        FOR UPDATE`;

      const credit = locked[0];
      if (!credit) throw creditNotFound();

      const total = BigInt(credit.total_minor);
      const paid = BigInt(credit.paid_minor);

      if (credit.status === 'paid' || paid >= total) throw creditAlreadyPaid();

      const balance = total - paid;
      if (amountMinor > balance) {
        throw creditPaymentExceedsBalance(balance, amountMinor);
      }

      await tx.creditPayment.create({
        data: {
          creditId,
          establishmentId,
          amountMinor,
          paymentMethod: dto.paymentMethod,
          paidAt,
          note: dto.note ?? null,
          createdByUserId: actorId,
        },
        select: { id: true },
      });

      // El límite de saldo viaja en el UPDATE: la fila se escribe solo si el
      // importe cabe en el saldo, así que la invariante no depende del cálculo
      // hecho antes. Cerrar el crédito también es parte de la misma sentencia:
      // `paid` y los campos de cierre se derivan del saldo resultante.
      const updated = await tx.$queryRaw<Array<{ id: string }>>`
        UPDATE "booking_credits"
           SET "paid_minor" = "paid_minor" + ${amountMinor}::bigint,
               "status" = CASE
                 WHEN "paid_minor" + ${amountMinor}::bigint = "total_minor"
                   THEN 'paid'::"CreditStatus"
                 ELSE 'open'::"CreditStatus"
               END,
               "closed_at" = CASE
                 WHEN "paid_minor" + ${amountMinor}::bigint = "total_minor"
                   THEN ${now}::timestamptz
                 ELSE NULL
               END,
               "closed_by_user_id" = CASE
                 WHEN "paid_minor" + ${amountMinor}::bigint = "total_minor"
                   THEN ${actorId}::uuid
                 ELSE NULL
               END,
               "updated_at" = NOW()
         WHERE "id" = ${creditId}::uuid
           AND "establishment_id" = ${establishmentId}::uuid
           AND "status" = 'open'
           AND "paid_minor" + ${amountMinor}::bigint <= "total_minor"
        RETURNING "id"`;

      if (updated.length !== 1) {
        throw creditPaymentExceedsBalance(balance, amountMinor);
      }

      return this.loadDetail(tx, establishmentId, creditId);
    });
  }

  private async loadDetail(
    client: Prisma.TransactionClient | PrismaService,
    establishmentId: string,
    creditId: string,
  ): Promise<CreditDetailDto> {
    const row = await client.bookingCredit.findFirst({
      where: { id: creditId, establishmentId },
      select: creditDetailSelect,
    });

    if (!row) throw creditNotFound();

    return {
      ...toCreditDto(row),
      payments: row.payments.map(toPaymentDto),
    };
  }

  /**
   * Reglas para que una reserva se convierta en cuenta por cobrar: estado
   * elegible, valor cobrable y que el dinero no esté ya cobrado con tarjeta.
   * Una reserva pagada en la pasarela no deja saldo pendiente, así que abrirle
   * un crédito por el total la cobraría dos veces. Se rechaza antes de crear la
   * fila y con el mismo código que el resto de reservas no acreditables.
   */
  private async assertCreditableBooking(
    booking: BookingRow,
    establishmentId: string,
  ): Promise<void> {
    if (!CREDIT_ELIGIBLE_BOOKING_STATUSES.includes(booking.status)) {
      throw new AppError(
        409,
        'BOOKING_NOT_CREDITABLE',
        'Solo una reserva confirmada, con check-in, completada o no-show puede convertirse en crédito.',
        { bookingStatus: booking.status },
      );
    }

    if (booking.totalMinor <= 0n) {
      throw new AppError(
        409,
        'BOOKING_NOT_CREDITABLE',
        'La reserva no tiene un valor cobrable.',
      );
    }

    const collectedByCard = await this.prisma.bookingPayment.findFirst({
      where: {
        bookingId: booking.id,
        establishmentId,
        status: CardPaymentStatus.paid,
      },
      select: { id: true },
    });
    if (collectedByCard) {
      throw new AppError(
        409,
        'BOOKING_NOT_CREDITABLE',
        'La reserva ya está cobrada con tarjeta; no deja saldo pendiente.',
        { reason: 'CARD_PAYMENT_ALREADY_PAID' },
      );
    }
  }

  /**
   * Exporta todos los resultados del filtro (sin `limit`/`cursor`) a un XLSX
   * real. Los textos se neutralizan contra fórmulas y los importes se escriben
   * como números con formato, no como cadenas.
   */
  async export(
    establishmentId: string,
    query: ListCreditsQueryDto,
    now: Date = new Date(),
  ): Promise<CreditExportResult> {
    const { timezone } = await this.resolveEstablishment(establishmentId);
    const rows = await this.prisma.bookingCredit.findMany({
      where: buildCreditWhere(establishmentId, query, timezone, undefined),
      select: creditSelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });

    const content = buildXlsx({
      sheetName: 'Créditos',
      columns: creditExportColumns,
      rows: buildCreditExportRows(rows.map(toCreditDto), timezone),
    });

    return {
      filename: `creditos-${localDateOf(now, timezone)}.xlsx`,
      content,
    };
  }

  private async resolveEstablishment(
    establishmentId: string,
  ): Promise<{ timezone: string }> {
    const establishment = await this.prisma.establishment.findUnique({
      where: { id: establishmentId },
      select: { timezone: true },
    });

    if (!establishment) {
      throw new AppError(
        404,
        'ESTABLISHMENT_NOT_FOUND',
        'La sede no existe.',
      );
    }

    return establishment;
  }
}

function buildCreditWhere(
  establishmentId: string,
  query: ListCreditsQueryDto,
  timezone: string,
  cursor: CreditCursor | undefined,
): Prisma.BookingCreditWhereInput {
  const range = resolveCreditsCreatedRange(query.from, query.to, timezone);
  const filters: Prisma.BookingCreditWhereInput[] = [{ establishmentId }];

  if (query.nationalId) {
    filters.push({ debtorNationalId: query.nationalId.trim() });
  }
  if (query.status) filters.push({ status: query.status });

  if (range.fromInstant || range.toInstant) {
    filters.push({
      createdAt: {
        ...(range.fromInstant ? { gte: range.fromInstant } : {}),
        ...(range.toInstant ? { lt: range.toInstant } : {}),
      },
    });
  }

  if (cursor) {
    filters.push({
      OR: [
        { createdAt: { lt: new Date(cursor.createdAt) } },
        {
          createdAt: new Date(cursor.createdAt),
          id: { lt: cursor.id },
        },
      ],
    });
  }

  return { AND: filters };
}

function toCreditDto(row: CreditRow): CreditListItemDto {
  return {
    id: row.id,
    establishmentId: row.establishmentId,
    bookingId: row.bookingId,
    bookingPublicCode: row.bookingPublicCode,
    debtor: {
      userId: row.debtorUserId,
      name: row.debtorName,
      nationalId: row.debtorNationalId,
    },
    space: { id: row.spaceId, name: row.spaceName },
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    totalMinor: row.totalMinor.toString(),
    paidMinor: row.paidMinor.toString(),
    balanceMinor: (row.totalMinor - row.paidMinor).toString(),
    currency: row.currency,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    closedAt: row.closedAt ? row.closedAt.toISOString() : null,
  };
}

function toPaymentDto(row: PaymentRow): CreditPaymentDto {
  return {
    id: row.id,
    amountMinor: row.amountMinor.toString(),
    paymentMethod: row.paymentMethod,
    paidAt: row.paidAt.toISOString(),
    note: row.note,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt.toISOString(),
  };
}

export function debtorNameOf(booking: BookingRow): string | null {
  const profile = booking.player.profile;
  const fullName = [profile?.firstName, profile?.lastName]
    .filter((part): part is string => Boolean(part && part.trim()))
    .join(' ')
    .trim();

  return profile?.displayName ?? (fullName || booking.player.email);
}

function creditNotFound(): AppError {
  return new AppError(
    404,
    'CREDIT_NOT_FOUND',
    'El crédito no existe en esta sede.',
  );
}

function creditAlreadyExists(): AppError {
  return new AppError(
    409,
    'CREDIT_ALREADY_EXISTS',
    'La reserva ya tiene un crédito asociado.',
  );
}

function creditAlreadyPaid(): AppError {
  return new AppError(
    409,
    'CREDIT_ALREADY_PAID',
    'El crédito ya está cerrado y no admite abonos.',
  );
}

function creditPaymentExceedsBalance(
  balance: bigint,
  amountMinor: bigint,
): AppError {
  return new AppError(
    409,
    'CREDIT_PAYMENT_EXCEEDS_BALANCE',
    'El abono supera el saldo pendiente.',
    { balanceMinor: balance.toString(), amountMinor: amountMinor.toString() },
  );
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

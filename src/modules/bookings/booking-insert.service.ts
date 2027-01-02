import { Injectable } from '@nestjs/common';
import { BookingStatus, PaymentMethod } from '@prisma/client';
import type { Prisma } from '@prisma/client';
import { randomBytes, randomUUID } from 'node:crypto';
import { AppError } from '@/common/errors/app-error';
import { AppLogger } from '@/common/logging/app-logger.service';
import { wallClockToUtc } from '@/common/time/zoned-time';
import { AppConfigService } from '@/config/app-config.service';
import { PrismaService } from '@/prisma/prisma.service';
import { applyDiscount } from '@/modules/discounts/discount-code';
import { DiscountCodesService } from '@/modules/discounts/discount-codes.service';
import { logBookingAudit } from './booking-audit';
import {
  establishmentNotFound,
  isDiscountClaimConflict,
  isExclusionViolation,
  isForeignKeyViolation,
  isUniqueViolation,
  pgSqlState,
  slotTakenError,
  spaceNotFound,
} from './booking-errors';
import type { BookingActionResult } from './bookings.service';
import {
  bookingSelect,
  toBookingResponse,
  type BookingRow,
} from './booking-row';
import {
  findAlternativeSlots,
  type BookingAlternative,
  type BookingRange,
} from './booking-slot';
import type {
  BookingDiscountClaim,
  InsertBookingInput,
  ResolvedSlot,
} from './booking-creation.types';
import { replayErrorForBooking } from './booking-state';
import { bookingTransaction } from './booking-transaction';

const MAX_IDEMPOTENCY_INSERT_ATTEMPTS = 3;

/** Hold vencido que la transacción del alta retiró para liberar la franja. */
interface RetiredHold {
  id: string;
  establishmentId: string;
  spaceId: string;
}

/**
 * Valores que distinguen un intento de otro: el código público es nuevo en
 * cada reintento y el resto sale de la franja ya resuelta.
 */
interface BookingDraft {
  id: string;
  publicCode: string;
  status: BookingStatus;
  expiresAt: Date | null;
  totalMinor: bigint;
  discountMinor: bigint;
}

/**
 * Alta de reservas contra PostgreSQL.
 *
 * Vive fuera de `BookingsService` porque el alta completa (reintentos de
 * código público, clasificación de SQLSTATE y alternativas) es un bloque con
 * su propia autoridad de concurrencia. El servicio de reservas decide *qué* se
 * reserva; esta clase decide *cómo* se persiste.
 */
@Injectable()
export class BookingInsertService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly discountCodes: DiscountCodesService,
    private readonly logger: AppLogger,
  ) {}

  /**
   * Inserta dentro de una transacción. PostgreSQL es la autoridad de
   * concurrencia: violación de exclusión 23P01 -> SLOT_TAKEN, unique 23505
   * sobre la clave de idempotencia -> replay/reuso. Un choque de código
   * público se reintenta con un código nuevo.
   *
   * El código de descuento se resuelve aquí, justo antes de la transacción,
   * porque también en esa lectura se puede perder la carrera contra la
   * petición idéntica del mismo actor.
   */
  async insert(input: InsertBookingInput): Promise<BookingActionResult> {
    const resolution = await this.resolveDiscount(input);
    if (resolution.replay) return resolution.replay;

    for (
      let attempt = 0;
      attempt < MAX_IDEMPOTENCY_INSERT_ATTEMPTS;
      attempt += 1
    ) {
      const draft = this.buildDraft(input, resolution.discount);

      try {
        const written = await this.writeRow(input, draft, resolution.discount);
        this.auditRetiredHolds(written.retiredHolds);
        const row = written.row;
        logBookingAudit(this.logger, 'booking.created', {
          actorId: input.actorId,
          bookingId: row.id,
          establishmentId: row.establishmentId,
          spaceId: row.spaceId,
          playerId: row.playerId,
          status: row.status,
        });

        return { booking: toBookingResponse(row), replay: false };
      } catch (error) {
        const recovered = await this.recover(error, input, attempt);
        if (recovered) return recovered;
      }
    }

    throw new AppError(
      500,
      'INTERNAL_ERROR',
      'No se pudo generar un código público único para la reserva.',
    );
  }

  /**
   * Lectura previa del código de descuento con recuperación idempotente.
   *
   * Otra petición con la misma clave puede terminar justo después del `replayOf`
   * inicial y reclamar el código antes de esta lectura. Si el código ya no
   * aplica y la clave es de este mismo actor con el mismo hash, la respuesta
   * correcta es su reserva. Un código consumido por un tercero, un conflicto de
   * hash (`IDEMPOTENCY_KEY_REUSED`) o cualquier otro fallo se propagan intactos.
   */
  private async resolveDiscount(
    input: InsertBookingInput,
  ): Promise<{
    discount: BookingDiscountClaim | null;
    replay: BookingActionResult | null;
  }> {
    if (!input.discountCode) return { discount: null, replay: null };

    try {
      const discount = await this.discountCodes.resolveForBooking(
        input.resolved.establishmentId,
        input.discountCode,
        input.resolved.totalMinor,
      );
      return {
        discount: {
          id: discount.id,
          code: discount.code,
          percentage: discount.percentage,
        },
        replay: null,
      };
    } catch (error) {
      if (!isDiscountClaimConflict(error)) throw error;

      const replay = await this.replayOf(
        input.actorId,
        input.idempotencyKey,
        input.requestHash,
      );
      if (!replay) throw error;

      return { discount: null, replay };
    }
  }

  /**
   * Una reserva con tarjeta nace como hold: la franja queda bloqueada mientras
   * el cliente paga en la pasarela. Efectivo y transferencia se confirman al
   * crearse, igual que antes. El descuento se resta aquí y el total persistido
   * ya es el final.
   *
   * Un total cero no se puede cobrar con tarjeta: se rechaza aquí, antes de
   * tocar la base, porque reclamar el código de descuento para una reserva que
   * la pasarela no puede cobrar lo dejaría consumido sin reserva que lo
   * justifique.
   */
  private buildDraft(
    input: InsertBookingInput,
    discount: BookingDiscountClaim | null,
  ): BookingDraft {
    const isCardHold = input.paymentMethod === PaymentMethod.card;
    const amounts = discount
      ? applyDiscount(input.resolved.totalMinor, discount.percentage)
      : null;
    const totalMinor = amounts ? amounts.totalMinor : input.resolved.totalMinor;

    if (isCardHold && totalMinor <= 0n) {
      throw new AppError(
        422,
        'CARD_PAYMENT_TOTAL_REQUIRED',
        'El total a cobrar con tarjeta debe ser mayor que cero.',
      );
    }

    return {
      id: randomUUID(),
      publicCode: generatePublicCode(),
      status: isCardHold
        ? BookingStatus.pending_payment
        : BookingStatus.confirmed,
      expiresAt: isCardHold
        ? new Date(Date.now() + this.config.cardHoldTtlMs)
        : null,
      totalMinor,
      discountMinor: amounts ? amounts.discountMinor : 0n,
    };
  }

  private writeRow(
    input: InsertBookingInput,
    draft: BookingDraft,
    discount: BookingDiscountClaim | null,
  ): Promise<{ row: BookingRow; retiredHolds: RetiredHold[] }> {
    return bookingTransaction(this.prisma, async (tx) => {
      // La instantánea y el insert comparten la transacción. `FOR SHARE` fija
      // la fila de la sede para que una rotación concurrente de la llave no se
      // cuele entre la lectura y la escritura.
      const transferKeySnapshot =
        input.paymentMethod === PaymentMethod.transfer
          ? await lockTransferKeyForBooking(tx, input.resolved.establishmentId)
          : null;

      // The exclusion constraint still sees expired pending rows until the
      // timer runs. Retire overlapping holds atomically before insertion;
      // confirmed rows and live holds remain protected by PostgreSQL.
      const retiredHolds = await tx.booking.updateManyAndReturn({
        where: {
          spaceId: input.resolved.spaceId,
          status: BookingStatus.pending_payment,
          expiresAt: { lte: new Date() },
          startsAt: { lt: input.resolved.endsAt },
          endsAt: { gt: input.resolved.startsAt },
        },
        data: { status: BookingStatus.expired },
        select: { id: true, establishmentId: true, spaceId: true },
      });

      await insertBookingRow(tx, input, draft, transferKeySnapshot, discount);

      if (discount) {
        // Reclamo atómico del código dentro de la misma transacción: si otra
        // petición lo consumió primero, esto lanza y la reserva que acaba de
        // insertarse se revierte con el resto de la tx.
        await this.discountCodes.claimForBooking(tx, {
          discountCodeId: discount.id,
          establishmentId: input.resolved.establishmentId,
          bookingId: draft.id,
          percentage: discount.percentage,
        });
      }

      const row = await tx.booking.findUniqueOrThrow({
        where: { id: draft.id },
        select: bookingSelect,
      });
      return { row, retiredHolds };
    });
  }

  /**
   * Auditoría de los holds retirados por el alta. Se registra después de
   * confirmar el commit: si la transacción se revierte no hubo expiración y no
   * puede quedar un evento que la afirme.
   */
  private auditRetiredHolds(retiredHolds: RetiredHold[]): void {
    for (const hold of retiredHolds) {
      logBookingAudit(this.logger, 'booking.expired', {
        actorId: 'system',
        bookingId: hold.id,
        establishmentId: hold.establishmentId,
        spaceId: hold.spaceId,
      });
    }
  }

  /**
   * Traduce el fallo del insert. Devuelve el replay idempotente cuando la clave
   * ya es de este actor, `null` cuando toca reintentar con otro código público
   * y propaga cualquier otro error.
   */
  private async recover(
    error: unknown,
    input: InsertBookingInput,
    attempt: number,
  ): Promise<BookingActionResult | null> {
    if (pgSqlState(error) === '23S01') {
      const replay = await this.replayOf(input.actorId, input.idempotencyKey, input.requestHash);
      if (replay) return replay;
      throw new AppError(409, 'SHIFT_ALREADY_CLOSED', 'El turno ya cerró. No se puede registrar la venta en efectivo.');
    }

    if (isForeignKeyViolation(error)) {
      // La pareja cancha/sede desapareció o nunca fue válida. El FK compuesto
      // es la red de seguridad, pero la API conserva el contrato 404.
      throw spaceNotFound();
    }

    if (isExclusionViolation(error)) {
      // Dos restricciones pueden saltar en la misma petición concurrente: la
      // exclusión (misma franja) y la clave única de idempotencia. Si el actor
      // ya es dueño de la clave, gana la idempotencia.
      const replayed = await this.replayOf(
        input.actorId,
        input.idempotencyKey,
        input.requestHash,
      );
      if (replayed) return replayed;

      const alternatives = await this.loadAlternatives(input.resolved);
      throw slotTakenError(input.resolved.spaceId, alternatives);
    }

    if (isUniqueViolation(error)) {
      const replayed = await this.replayOf(
        input.actorId,
        input.idempotencyKey,
        input.requestHash,
      );
      if (replayed) return replayed;

      // public_code collision: regenerate the code and retry.
      if (attempt < MAX_IDEMPOTENCY_INSERT_ATTEMPTS - 1) return null;
    }

    // Otra petición reclamó el código de descuento y ya creó su reserva. Si esa
    // petición es un reintento del mismo actor con la misma clave, la respuesta
    // idempotente es su reserva; el conflicto solo se propaga cuando el código
    // lo consumió un tercero.
    if (isDiscountClaimConflict(error)) {
      const replayed = await this.replayOf(
        input.actorId,
        input.idempotencyKey,
        input.requestHash,
      );
      if (replayed) return replayed;
    }

    throw error;
  }

  /**
   * Resultado idempotente de una petición anterior del mismo actor, ya
   * validado contra el hash de la solicitud. Lo usan tanto la comprobación
   * previa al alta como la recuperación de una violación de exclusión.
   */
  async replayOf(
    actorId: string,
    idempotencyKey: string | null,
    requestHash: string | null,
  ): Promise<BookingActionResult | null> {
    if (!idempotencyKey) return null;

    const existing = await this.findIdempotentBooking(
      actorId,
      idempotencyKey,
    );
    return existing ? this.replayOrThrow(existing, requestHash) : null;
  }

  private async findIdempotentBooking(
    actorId: string,
    idempotencyKey: string,
  ): Promise<BookingRow | null> {
    return this.prisma.booking.findFirst({
      where: {
        createdByUserId: actorId,
        idempotencyKey,
      },
      select: bookingSelect,
    });
  }

  private replayOrThrow(
    row: BookingRow,
    requestHash: string | null,
  ): BookingActionResult {
    if (!requestHash || row.requestHash !== requestHash) {
      throw new AppError(
        409,
        'IDEMPOTENCY_KEY_REUSED',
        'La clave de idempotencia ya se usó con otra solicitud.',
      );
    }

    const terminalError = replayErrorForBooking(row.status, row.expiresAt);
    if (terminalError) throw terminalError;

    return { booking: toBookingResponse(row), replay: true };
  }

  private async loadAlternatives(
    resolved: ResolvedSlot,
  ): Promise<BookingAlternative[]> {
    const occupied = await this.loadOccupiedRanges(
      resolved.spaceId,
      resolved.localDate,
      resolved.timezone,
    );

    return findAlternativeSlots(
      resolved.allSlots,
      occupied,
      { startsAt: resolved.startsAtIso, endsAt: resolved.endsAtIso },
      3,
    );
  }

  /**
   * Reservas activas del día local. Un hold `pending_payment` solo bloquea
   * mientras `expires_at > now()`, igual que el contrato de disponibilidad
   * aunque el job de expiración todavía no haya corrido.
   */
  private async loadOccupiedRanges(
    spaceId: string,
    localDate: string,
    timezone: string,
  ): Promise<BookingRange[]> {
    const dayStart = wallClockToUtc(localDate, 0, timezone).instant;
    const dayEnd = wallClockToUtc(localDate, 1440, timezone).instant;
    const now = new Date();

    return this.prisma.booking.findMany({
      where: {
        spaceId,
        startsAt: { lt: dayEnd },
        endsAt: { gt: dayStart },
        OR: [
          {
            status: {
              in: [BookingStatus.confirmed, BookingStatus.checked_in],
            },
          },
          {
            status: BookingStatus.pending_payment,
            expiresAt: { gt: now },
          },
        ],
      },
      select: { startsAt: true, endsAt: true },
    });
  }
}

function generatePublicCode(): string {
  return `BK${randomBytes(10).toString('hex').toUpperCase()}`;
}

async function insertBookingRow(
  tx: Prisma.TransactionClient,
  input: InsertBookingInput,
  draft: BookingDraft,
  transferKeySnapshot: string | null,
  discount: BookingDiscountClaim | null,
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO "bookings" (
      "id",
      "public_code",
      "establishment_id",
      "space_id",
      "player_id",
      "created_by_user_id",
      "starts_at",
      "ends_at",
      "status",
      "payment_method",
      "transfer_key_snapshot",
      "total_minor",
      "discount_code",
      "discount_percent",
      "discount_minor",
      "currency",
      "idempotency_key",
      "request_hash",
      "expires_at",
      "created_at",
      "updated_at"
    )
    VALUES (
      ${draft.id}::uuid,
      ${draft.publicCode},
      ${input.resolved.establishmentId}::uuid,
      ${input.resolved.spaceId}::uuid,
      ${input.playerId}::uuid,
      ${input.actorId}::uuid,
      CAST(${input.resolved.startsAt} AS timestamptz),
      CAST(${input.resolved.endsAt} AS timestamptz),
      CAST(${draft.status} AS "BookingStatus"),
      CAST(${input.paymentMethod} AS "PaymentMethod"),
      CAST(${transferKeySnapshot} AS text),
      ${draft.totalMinor},
      CAST(${discount?.code ?? null} AS text),
      CAST(${discount?.percentage ?? null} AS integer),
      ${draft.discountMinor},
      ${input.resolved.currency},
      CAST(${input.idempotencyKey} AS text),
      CAST(${input.requestHash} AS text),
      CAST(${draft.expiresAt} AS timestamptz),
      NOW(),
      NOW()
    )
  `;
}

/**
 * Lee la llave de transferencias dentro de la transacción de la reserva y
 * falla con el mismo 422 que la asignación de dueño cuando la sede no tiene
 * ninguna. Efectivo y tarjeta nunca pasan por aquí.
 */
async function lockTransferKeyForBooking(
  tx: Prisma.TransactionClient,
  establishmentId: string,
): Promise<string> {
  const rows = await tx.$queryRaw<Array<{ transfer_key: string | null }>>`
    SELECT transfer_key
    FROM establishments
    WHERE id = ${establishmentId}::uuid
    FOR SHARE
  `;

  if (rows.length === 0) throw establishmentNotFound();

  const transferKey = rows[0].transfer_key;
  if (!transferKey) {
    throw new AppError(
      422,
      'TRANSFER_KEY_REQUIRED',
      'La sede no tiene configurada una llave de transferencias; no se puede cobrar por transferencia.',
    );
  }

  return transferKey;
}

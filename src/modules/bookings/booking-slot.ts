import type { GeneratedSlot } from '@/modules/spaces/slot-generator.types';
import { AppError } from '@/common/errors/app-error';

/**
 * Máximo de un `BIGINT` con signo de PostgreSQL, que es el tipo de
 * `bookings.total_minor`. Un total por encima no es un importe: PostgreSQL lo
 * rechaza al insertar y la petición terminaría en un 500.
 */
export const BOOKING_TOTAL_MAX_MINOR = 9_223_372_036_854_775_807n;

/**
 * El total de una reserva de varias franjas se persiste en `BIGINT`. Comprobarlo
 * antes del INSERT convierte el desbordamiento en una validación de la petición
 * en lugar de un error interno de la base.
 */
export function assertBookableTotal(priceMinor: string): void {
  if (BigInt(priceMinor) > BOOKING_TOTAL_MAX_MINOR) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'La reserva supera el importe máximo admitido; reduce el número de franjas.',
      [{ field: 'endsAt', constraints: ['maxTotalMinor'] }],
    );
  }
}

export interface BookingRange {
  startsAt: Date | string;
  endsAt: Date | string;
}

export interface BookingAlternative {
  startsAt: string;
  endsAt: string;
  priceMinor: string;
  currency: string;
}

/**
 * A request is bookable only when it lies on the generated grid: the start is
 * the start of a generated slot and the end is the end of a generated slot,
 * with every slot in between consecutive (separated by at most the space
 * buffer). The price is the sum of the covered slots, so a client-supplied
 * price stays impossible and a range spanning several slots keeps its exact
 * duration instead of being truncated to one slot. This is what makes an
 * "inicio y fin elegidos" reservation (e.g. 15:00–17:00) possible.
 */
export interface RequestedRange {
  /** Covered slots, in chronological order. */
  slots: GeneratedSlot[];
  startsAt: string;
  endsAt: string;
  /** Sum of the covered slots, in minor units and decimal string. */
  priceMinor: string;
  currency: string;
  durationMinutes: number;
}

export function findRequestedRange(
  slots: readonly GeneratedSlot[],
  startsAtIso: string,
  endsAtIso: string,
  bufferMinutes = 0,
): RequestedRange | null {
  const startMs = Date.parse(startsAtIso);
  const endMs = Date.parse(endsAtIso);

  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return null;
  }

  const first = slots.find((slot) => slot.startsAt === startsAtIso);
  if (!first) return null;

  const bufferMs = bufferMinutes * 60_000;
  const covered: GeneratedSlot[] = [first];
  let cursor = first;

  while (Date.parse(cursor.endsAt) < endMs) {
    const nextStartMs = Date.parse(cursor.endsAt) + bufferMs;
    const next = slots.find(
      (slot) => Date.parse(slot.startsAt) === nextStartMs,
    );

    // A larger gap (closed window, day exception, wider buffer) means the
    // requested range is not covered by consecutive slots.
    if (!next) return null;
    if (Date.parse(next.endsAt) > endMs) return null;

    covered.push(next);
    cursor = next;
  }

  // The end must land exactly on the end of the last covered slot: a partial
  // slot has no defined price and would lose duration.
  if (Date.parse(cursor.endsAt) !== endMs) return null;

  const currency = covered[0].currency;
  let totalMinor = 0n;

  for (const slot of covered) {
    // One establishment, one currency: a mixed range is a data defect, not a
    // valid amount the server could add up.
    if (slot.currency !== currency) return null;
    totalMinor += BigInt(slot.priceMinor);
  }

  // El total de varias franjas se persiste en `BIGINT`: si no cabe, la petición
  // es inválida y nunca llega al INSERT (donde sería un error interno).
  assertBookableTotal(totalMinor.toString());

  return {
    slots: covered,
    startsAt: first.startsAt,
    endsAt: cursor.endsAt,
    priceMinor: totalMinor.toString(),
    currency,
    durationMinutes: (endMs - startMs) / 60_000,
  };
}

/** Half-open interval overlap: [aStart, aEnd) ∩ [bStart, bEnd) != ∅. */
export function rangesOverlap(
  aStart: Date | string,
  aEnd: Date | string,
  bStart: Date | string,
  bEnd: Date | string,
): boolean {
  const aStartMs = toMillis(aStart);
  const aEndMs = toMillis(aEnd);
  const bStartMs = toMillis(bStart);
  const bEndMs = toMillis(bEnd);

  return aStartMs < bEndMs && bStartMs < aEndMs;
}

export function slotOverlapsBookings(
  slot: Pick<GeneratedSlot, 'startsAt' | 'endsAt'>,
  bookings: readonly BookingRange[],
): boolean {
  return bookings.some((booking) =>
    rangesOverlap(slot.startsAt, slot.endsAt, booking.startsAt, booking.endsAt),
  );
}

/**
 * Up to `limit` generated slots that do not overlap the requested range and is
 * not covered by an active booking. Closest to the requested start first, then
 * chronological order for ties. Excluding the whole requested range keeps the
 * suggestion a usable replacement for a multi-slot booking.
 */
export function findAlternativeSlots(
  slots: readonly GeneratedSlot[],
  occupied: readonly BookingRange[],
  requested: BookingRange,
  limit = 3,
): BookingAlternative[] {
  const requestedMs = toMillis(requested.startsAt);

  return slots
    .filter(
      (slot) =>
        !rangesOverlap(
          slot.startsAt,
          slot.endsAt,
          requested.startsAt,
          requested.endsAt,
        ) && !slotOverlapsBookings(slot, occupied),
    )
    .sort((left, right) => {
      const leftDistance = Math.abs(Date.parse(left.startsAt) - requestedMs);
      const rightDistance = Math.abs(Date.parse(right.startsAt) - requestedMs);
      if (leftDistance !== rightDistance) return leftDistance - rightDistance;
      return left.startsAt.localeCompare(right.startsAt);
    })
    .slice(0, limit)
    .map((slot) => ({
      startsAt: slot.startsAt,
      endsAt: slot.endsAt,
      priceMinor: slot.priceMinor,
      currency: slot.currency,
    }));
}

function toMillis(value: Date | string): number {
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

import { AppError } from '@/common/errors/app-error';
import {
  getZonedDateTimeParts,
  parseDateOnly,
  wallClockToUtc,
} from '@/common/time/zoned-time';
import { CREDITS_MAX_RANGE_DAYS } from './credits.constants';

export interface ResolvedCreditsCreatedRange {
  /** Inclusive local day, when the caller sent `from`. */
  from?: string;
  /** Inclusive local day, when the caller sent `to`. */
  to?: string;
  /** Inclusive instant of `from` 00:00 local. */
  fromInstant?: Date;
  /** Exclusive instant of the day after `to`, 00:00 local. */
  toInstant?: Date;
  timezone: string;
}

/**
 * Rango de creación de créditos.
 *
 * `from` y `to` son días locales de la sede e inclusivos. Ambos extremos son
 * opcionales: sin filtros el listado y el export cubren todo el historial. Si
 * se envían ambos, el rango no puede superar 366 días.
 */
export function resolveCreditsCreatedRange(
  from: string | undefined,
  to: string | undefined,
  timezone: string,
): ResolvedCreditsCreatedRange {
  if (from && !parseDateOnly(from)) throw invalidRangeField('from');
  if (to && !parseDateOnly(to)) throw invalidRangeField('to');

  if (from && to) {
    const fromDay = dayNumber(from);
    const toDay = dayNumber(to);
    if (fromDay > toDay) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'from no puede ser posterior a to.',
        [{ field: 'from', constraints: ['fromBeforeTo'] }],
      );
    }
    if (toDay - fromDay + 1 > CREDITS_MAX_RANGE_DAYS) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `El rango de creación no puede superar ${CREDITS_MAX_RANGE_DAYS} días.`,
        [{ field: 'to', constraints: ['maxPeriodDays'] }],
      );
    }
  }

  return {
    from,
    to,
    fromInstant: from ? wallClockToUtc(from, 0, timezone).instant : undefined,
    toInstant: to ? wallClockToUtc(to, 1440, timezone).instant : undefined,
    timezone,
  };
}

export function localDateOf(instant: Date, timezone: string): string {
  const parts = getZonedDateTimeParts(instant, timezone);
  return [
    String(parts.year).padStart(4, '0'),
    String(parts.month).padStart(2, '0'),
    String(parts.day).padStart(2, '0'),
  ].join('-');
}

export function localTimeOf(instant: Date, timezone: string): string {
  const parts = getZonedDateTimeParts(instant, timezone);
  return `${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`;
}

function invalidRangeField(field: 'from' | 'to'): AppError {
  return new AppError(
    400,
    'VALIDATION_ERROR',
    `${field} debe ser una fecha válida en formato YYYY-MM-DD.`,
    [{ field, constraints: ['isDateOnly'] }],
  );
}

function dayNumber(date: string): number {
  const parts = parseDateOnly(date);
  if (!parts) throw invalidRangeField('from');

  const probe = new Date(0);
  probe.setUTCHours(0, 0, 0, 0);
  probe.setUTCFullYear(parts.year, parts.month - 1, parts.day);
  return Math.floor(probe.getTime() / 86_400_000);
}
